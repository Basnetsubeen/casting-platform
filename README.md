# Hospitality Casting Platform (Phase 1 Scaffold)

Multi-tenant hospitality TV management system for guest casting, IPTV, and in-room content.

> For the full local dev setup, `network-config-service`, and building/testing the bootable
> appliance OS image, see [`docs/RUNNING_AND_TESTING.md`](docs/RUNNING_AND_TESTING.md).

## Services

- `backend`: Fastify + Prisma + PostgreSQL API for room/menu/pairing/session lifecycle.
- `cms`: Next.js + shadcn/ui-ready admin shell for operations and room reset actions.
- `tv-landing`: React TV web app (1080p-focused) with rotating pairing code + QR.
- `casting-proxy`: HTTP discovery for authenticated room sessions, with an optional isolated demo responder.
- `device-manager`: host service that monitors and controls in-room TVs and Cast dongles
  (Chromecast, Android/Google TV; Samsung, LG and Philips monitored), with the `hotelctl` CLI.
- `portal-service`: host service for guest Wi-Fi on the hotspot port: captive portal blocking,
  DHCP, per-device speed limits and usage counters; plans, access codes and portal design live in the console.

## Quick Start

1. Copy `.env.example` to `.env` and adjust values.
2. Start stack:

```bash
docker compose up --build
```

3. Apply the Prisma migrations inside the backend container (Postgres is not published on the
   host, so it cannot be reached from a host-side `npx prisma ...`):

```bash
docker compose exec backend npx prisma migrate deploy
```

   (To create a *new* migration during development, run `npx prisma migrate dev --name <name>`
   the same way, inside the container.)

### Production-ish compose profile

Use base + prod override:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

## Pairing Flow

1. TV landing page requests `/api/rooms/:roomNumber/pairing-code`.
2. Backend rotates and stores a 4-digit code with short expiration.
3. TV shows code + QR payload (`roomNumber`, `pairingCode`).
4. Guest scans the QR to open `/?pair=1`. The app sends `roomNumber`, `pairingCode` and `guestDeviceId` to `POST /api/pair`. All three are required. The code alone cannot select a room.
5. Backend binds guest session to room + Chromecast IP and returns a scoped `proxyToken`.
6. Casting proxy validates `guestSessionId` + `guestDeviceId` + `proxyToken` against backend before discovery response.
7. A database trigger terminates active sessions and expires the code when a stay, room number, active flag or receiver changes. The next TV code request generates a fresh code. A staff reset rotates the code and terminates sessions in one transaction.

Deploy migration `20261215090000_cast_stay_reset`, backend, proxy and TV app together. Tokens from older builds lack the receiver binding and require a new scan. The session and discovery endpoints require a bearer token and a matching device ID. A proxy restart needs no re-registration. A visible pairing page rechecks about once a minute and on return or reconnect. A revoked pairing or receiver mismatch requires a new scan.

HTTP discovery is the default. The previous multicast responder exposed guest session IDs and could answer after checkout. Only on a single-room isolated test segment, set `CAST_ISOLATED_MDNS_ROOM` in the proxy container to that room number for optional IPv4 hostname replies. This responder keeps only the last discovery proof for up to two minutes, rechecks authorization for each reply and sends no session records. It cannot enforce network isolation or advertise full Cast or AirPlay services. Production needs a room-aware receiver broker and network controls.

Deploy the updated web client with the backend. Refresh existing pairing pages. The proxy must accept registration within five seconds. Failed registrations terminate their pending session. The phone checks that the discovery result matches its room and receiver, retrying transient discovery errors twice without repeating the pairing request. Explicitly skipping discovery displays an unverified state. A successful lookup confirms the mapping only. Physical playback, network segregation and receiver cleanup still require separate tests. Pairing code requests use the existing guest network policy, so the TV must be on the hotel TV network.

## Automated guest screens

- Highlight Live TV to preview the first scheduled TV station in the room’s published lineup. The preview uses programme times from the guide and opens no stream. Without current listings, the tile keeps its usual description.
- The TV hides personalised greetings and pairing data on connection loss or when hidden, and refreshes them on return. A failed poster or film is retried after a minute or on reconnection.
- The native guide follows published channel changes. It stops a removed channel and retunes changed stream addresses. The phone guide at `/?view=live` refreshes every 30 seconds, supports TV and radio search and shows elapsed programme time. It requires channels eligible for HLS playback.
- A stalled hotel film returns to navigation. The HLS player checks the media clock and, where available, video frame progress every second. Ten consecutive stalled samples trigger one ticket refresh. A minute of continuous progress restores that retry. Hidden pages, seeking and guest pauses do not spend the retry. Frame progress cannot classify black pixels, static content or silent soundtracks.
- On the native guide, a new signal to switch a playing channel requires an unhealthy source and healthy alternative, both sampled in the last seven minutes. Switching follows the headend probe sweep and lineup refresh. A preference change alone leaves a working feed playing. Diagnostics count a source error and fallback when switching.
- To include the two-room casting and scoped viewer database tests, set `FLEET_SCOPE_TEST_URL` to a migrated disposable PostgreSQL database named `fleet_scope_test` on `127.0.0.1`. The unit suite simulates proxy responses. With dependencies installed in both `backend` and `casting-proxy`, run `node --import tsx --test test/cast-http.integration.ts` from `backend` with the same disposable database variable to exercise both services over loopback, including a proxy restart and checkout. Run `npm test` in `casting-proxy` for its isolated tests.

## Admin/Auth Notes

- Admin endpoints require JWT role `admin`:
  - `POST /api/rooms`
  - `GET /api/rooms`
  - `POST /api/rooms/:roomNumber/end-session`
  - `GET /api/ops/active-sessions`
- Fetch token via `POST /api/auth/login` using `ADMIN_USERNAME` / `ADMIN_PASSWORD`.
- The CMS shows a sign-in screen; credentials are never baked into the browser bundle.

## Proxmox Notes

- Use VM when VLAN segmentation/mDNS reflection is required.
- Verify that each guest can only discover and control their assigned receiver. Avoid property-wide multicast reflection.
- Full runbook: `deployment/proxmox-runbook.md`
