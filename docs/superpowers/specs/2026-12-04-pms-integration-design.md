# PMS integration — design

Date: 2026-12-04. Status: awaiting approval.

## Why

TVs should greet the guest by name ("Welcome Mr Subin BASNET"), room Wi-Fi sign-in should know who is staying, and checkout should end the stay everywhere, without staff typing names by hand. Hotels run different PMSs, so the platform must support several and let the hotel pick and set up its own in the console. Robustness comes first: a PMS outage or a lost connection must never blank a TV or check a guest out by mistake.

## What exists today

- `Room.guestDisplayName` is set by staff (`PUT /api/rooms/:roomNumber/guest`); the TV shows "Welcome to {hotel} {name}"; room Wi-Fi sign-in matches the surname against it; a name change or checkout calls `endRoomStay` (revokes the room's Wi-Fi code).
- The console has an empty "PMS and integrations" screen and an Overview badge "PMS interface" that is always offline.
- Gateway services (portal-service, network-config-service, device-manager) run beside the backend and are called over a Unix socket (TCP in development).

## Goals

- In the console, the hotel picks one PMS interface and configures it: **Oracle Opera via IFC (FIAS)**, **Oracle OHIP**, **Webhook** (any PMS or middleware that can send HTTP), or **Manual** (today's behaviour). GuestCentric is listed as "coming" until we have its API documentation and test access.
- Check-in, checkout, guest-detail changes and room moves from the PMS update the room's guest within seconds.
- The TV welcome is configurable in two parts: the **name format** (default `{TITLE} {First} {LAST}` → "MR Subin BASNET") and the **welcome sentence** (default `Welcome {Name}` → "Welcome MR Subin BASNET"; `{Hotel}` is also available). The sentence applies to manual guests too.
- The console shows live link status, last event, last full resync, a **Test connection** button, a **Resync now** button, and an event log.
- Manual entry keeps working: with Manual selected, or as a staff override when the PMS is connected.

## Non-goals (v1)

- Posting charges, bill view or express checkout on the TV.
- Wake-up calls, guest messages, minibar, housekeeping room status.
- More than one property per gateway; more than one PMS at a time.
- Sharers beyond the primary guest (the first guest checked in to the room is shown; others are ignored).
- GuestCentric adapter (until its API is available to us).
- OHIP streaming (Business Events); v1 polls.

## Anti-goals

- A PMS outage, a dropped link or a pms-service crash must not clear any guest. Guests are only cleared by a checkout event or by a **complete** resync that doesn't contain them.
- The same event received twice must not change anything the second time.
- Guest names must not outlive the stay: cleared at checkout, never written to logs or the event log in full.
- Secrets (OHIP client secret, webhook token) are never sent back to the console after saving.

## Approaches considered

1. **Separate pms-service** beside the backend, owning PMS connections and passing normalized events on. **Chosen** (by the hotel): a PMS problem can't take down TVs or the console, the FIAS link survives backend updates, and it matches the other gateway services.
2. Inside the backend: less to set up, but every backend restart drops the FIAS link.
3. A third-party integration hub: more PMSs at once, but a per-hotel licence and an outside dependency.

## Design

### pms-service

A new Node/TypeScript service in `pms-service/`, built like portal-service: Fastify app on a Unix socket (`PMS_SERVICE_SOCKET_PATH`), TCP in development (`PMS_SERVICE_TCP_PORT`), vitest tests, Dockerfile, compose entry.

- **Adapters** implement one interface: `start(config)`, `stop()`, `status()`, `resync()`, and emit normalized events:
  - `checkIn { room, reservationId, guest: { title, firstName, lastName, language, vip }, arrival, departure }`
  - `checkOut { room, reservationId }`
  - `guestChange { room, reservationId, guest }`
  - `roomMove { fromRoom, toRoom, reservationId }`
  - `resyncStart`, `resyncEnd { complete: boolean }` (everything between is a full snapshot)
- **Outbox**: each event gets a sequence number and is appended to a file in `PMS_STATE_DIR` before being acknowledged to the PMS, so events survive restarts of either service. Kept until the backend has acknowledged it, then trimmed; capped at 10,000 events.
- **API (backend → pms-service)**: `PUT /config` (adapter type + settings), `GET /status` (state: `off | connecting | connected | error`, message, lastEventAt, lastResyncAt), `GET /events?after=<seq>` (up to 500), `POST /ack { seq }`, `POST /test` (try the connection with the given settings without saving), `POST /resync`.
- No database; the backend owns all data and pushes config on save and on every backend start (like the Wi-Fi allowlist).

### Oracle Opera via IFC (FIAS)

- TCP link to IFC8. Settings: mode (**connect** to IFC host:port, or **listen** on a port for IFC to connect; default connect), host, port, keep-alive interval (default 60 s), character set (UTF-8 default, or Windows-1252 for older IFC setups, so names like "Müller" arrive intact).
- Messages framed `STX … ETX`, fields separated by `|`, two-letter record and field IDs.
- On link start: send `LD` (link description), `LR` records for `GI`, `GO`, `GC` with fields `RN G# GN GF GT GL GV GA GD` (and `RO`, the old room, on `GC`), then `LA`. Answer `LS`/`LA` from IFC; send `LA` every keep-alive interval; no `LA` from IFC for 3 intervals → reconnect.
- After every (re)connect: send `DR` (database resync). `DS` → `resyncStart`, each `GI` inside → `checkIn`, `DE` → `resyncEnd { complete: true }`. A link drop before `DE` → `resyncEnd { complete: false }`.
- `GI` → checkIn, `GO` → checkOut, `GC` with `RO` (old room) different from `RN` → roomMove, otherwise → guestChange.
- **Test connection** in connect mode: open the link and complete the handshake (10 s limit). In listen mode: wait up to 30 s for IFC to connect and say so on screen while waiting.
- Reconnect with backoff 2 s → 60 s. Unknown records are logged and ignored.
- Many non-Oracle PMSs offer FIAS too, so this adapter is labelled "Oracle Opera (IFC/FIAS) and other FIAS PMSs".

### Oracle OHIP

- Settings: gateway URL, client ID, client secret, application key, hotel ID, poll interval (default 2 min).
- OAuth client-credentials token, refreshed before expiry.
- Every poll: fetch in-house reservations for the hotel, wrap as `resyncStart` … `checkIn` per room … `resyncEnd { complete }` (complete only if every page loaded). The backend's resync logic turns this into check-ins, changes and checkouts.
- Errors (401, 5xx, timeouts) set status `error` with the message; the next poll retries; nothing is cleared.

### Webhook

- The backend (not pms-service) exposes `POST /api/pms/webhook` with a bearer token generated in the console (shown once, can be rotated).
- Body: one normalized event (`checkIn`, `checkOut`, `guestChange`, `roomMove`) as JSON; validated with zod; same event handling as the others.

### Backend

- **Room numbers**: PMS room numbers are trimmed and, if the hotel turns on "ignore leading zeros" (on by default), matched with leading zeros removed on both sides ("0101" = "101").
- **Room guest fields** (migration): `guestTitle`, `guestFirstName`, `guestLastName`, `guestLanguage`, `guestVip`, `reservationId`, `guestDeparture`, `guestSource` (`PMS | MANUAL`). `guestDisplayName` stays and is filled from the name format for PMS guests, so the TV, guest-experience API and room Wi-Fi sign-in keep working unchanged; room Wi-Fi matches `guestLastName` when present.
- **PmsSync** loop: every 2 s, `GET /events?after=<lastSeq>`, apply in order, store `lastSeq` in the database, then `POST /ack`. Pushes config on start and on save.
- **Applying events** (one pure function, fully unit-tested):
  - checkIn: unknown room → log `UNKNOWN_ROOM`, skip. Same reservation already in the room → treat as guestChange. Different reservation → `endRoomStay` for the old one, then set the guest.
  - checkOut: only if the room's `reservationId` matches (or the room has none from the PMS); clears guest fields, calls `endRoomStay`, rotates the pairing code (like end-session).
  - guestChange: update fields; if the surname changed, `endRoomStay` (same rule as staff edits today).
  - roomMove: move the guest fields to the new room, check out the old room.
  - Resync: collect the snapshot; on `resyncEnd { complete: true }` apply check-ins and clear PMS guests in rooms not in the snapshot. On `complete: false` apply only the check-ins.
  - Manual guests (`guestSource = MANUAL`) are never cleared by a resync, only by an explicit checkout for that room.
- **Event log** table `PmsEvent`: time, type, room, reservationId, result (`APPLIED | IGNORED | UNKNOWN_ROOM | ERROR`), note. No guest names are stored. Kept 30 days. When the console shows the log, events for a reservation still in its room show that guest's current name (looked up live), so front desk can see who checked in; after checkout the name is gone.
- **Settings** stored in `SiteConfig` (key `pms`): adapter type, settings, name format, welcome sentence, ignore-leading-zeros. Secrets kept server-side; the console API returns `clientSecretSet: true` instead of the value.
- **Routes**: `GET/PUT /api/pms/config` (`config.manage`), `GET /api/pms/status` and `GET /api/pms/events` (`system.view`), `POST /api/pms/test` and `POST /api/pms/resync` (`config.manage`), `POST /api/pms/webhook/token` (`config.manage`).

### Console

- **Configuration → PMS and integrations**: interface picker; the chosen interface's settings form; name format and welcome sentence with a live example ("Welcome MR Subin BASNET"); Save; Test connection (shows the result inline); status card with Resync now; event log (last 200, filter by room).
- **Overview** "PMS interface" badge shows the real status; "Manual" counts as not connected but not as an error.
- **Guests and rooms**: shows the guest's source (PMS or manual); staff edits on a PMS guest are allowed and marked manual until the next PMS event for that room.

### TV

- `personalizedWelcome` in the guest-experience API is built from the welcome sentence (today it is hard-coded "Welcome to {hotel} {name}"); the TV already shows that field, so no TV change is needed. The TV's existing retry and keep-last-data behaviour covers backend blips.

## Testing

- pms-service: FIAS framing and parsing; a fake IFC server in tests (handshake, keep-alive, resync, drop mid-resync, reconnect); OHIP adapter against a fake HTTP server (paging, token refresh, errors); outbox survives restart.
- Backend: event application (every rule above, including duplicates and incomplete resyncs), webhook validation and token, config secrets never returned, route permissions.
- Before go-live: a test against a real IFC8 and an OHIP sandbox (needs hotel/Oracle access).

## Left to the builder

- Exact OHIP endpoint paths and paging from Oracle's documentation.
- FIAS `LD` interface type/version values IFC8 expects for a TV system, and whether a given site's IFC prefers connect or listen (both are supported).
- Outbox file format.
