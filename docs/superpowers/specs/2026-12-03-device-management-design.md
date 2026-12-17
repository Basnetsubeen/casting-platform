# Device management and enterprise console — design

## Intent

The product is a dedicated box per hotel site (our OS plus our app stack) that becomes the
site's IPTV and guest-casting system. Admins and our support engineers need to see and control
every TV and cast device on the property from one place: what it is, where it is, whether it
works, and what to do when it doesn't. The admin console must feel like an enterprise tool
(reference: Nonius management), not a demo.

## Goals

- A device inventory: every TV, dongle and set-top box with vendor, model, MAC, IP, room,
  firmware, live status and last-seen time.
- Vendor adapters behind one interface (probe + actions), so brands plug in without touching the
  rest:
  - `cast` — any Google Cast receiver: Chromecast dongles (gen 3, Google TV 4th gen) and TVs
    with Chromecast built in. Discovery over mDNS, status over the Cast v2 protocol (TLS :8009)
    and the device's local HTTP info endpoint (:8008).
  - `adb` — Android TV / Google TV over network ADB (:5555): reboot, keys/inputs, launch app,
    logs, screenshot, device properties.
  - `samsung`, `lg`, `philips` — registered, inventory and reachability only, until vendor
    hospitality SDKs (LYNK, Pro:Centric, CMND) are available.
- Troubleshooting: a per-device diagnostic that runs each check in order and says what failed
  and what to do; a per-device and site-wide event log (status changes, actions, errors).
- A CLI (`hotelctl`) on the box for support engineers, using the same API as the console.
- Console redesign: one shell (header, workspace switcher, grouped side navigation) shared by
  every workspace; no text-link navigation; a Devices workspace built around a dense,
  searchable, filterable table with bulk actions.

## Non-goals (this round)

- Vendor hospitality SDK integrations (need partner programmes and hardware).
- Multi-site fleet management from one cloud console.
- APK upload/install through the console (needs file transfer and signing policy).
- Testing on real hardware — the user will test with a Chromecast gen 3 and a CHiQ DVB93
  (Android TV 11) later.

## Anti-goals

- Claiming support we don't have: unsupported vendor actions are shown as unavailable, never
  faked.
- Guest-facing services gaining admin control paths (casting-proxy stays guest-only).

## Constraints

- TVs sit on TV VLANs that only the host sees; mDNS discovery can't run inside Docker's bridge
  network. The appliance ships Debian 12 `nodejs` (18.x) and no compiler, so runtime
  dependencies must be pure JS.
- Admin API access goes through the backend (JWT), like `network-config-service`.

## Approaches considered

- A. Inside the backend container — simplest, but no access to TV VLAN multicast; manual IPs
  only.
- **B. A new host-native `device-manager` service (chosen)** — mirrors `network-config-service`:
  systemd unit, Fastify on a unix socket, backend proxies admin routes, CLI talks to the socket.
  Only option where discovery and the CLI both work, and it keeps running when the app stack is
  down.
- C. Grow `casting-proxy` — has mDNS already, but mixes guest-facing casting with admin control.

## Design

- `device-manager/` (TypeScript, Fastify, zod), state in a JSON file written atomically
  (`/var/lib/device-manager/devices.json`), event log capped per device.
- A poller probes every device on an interval with bounded concurrency; status is derived from
  check results (`online` / `degraded` / `offline` / `unknown`); transitions are logged.
- Cast v2 is implemented directly (length-prefixed protobuf `CastMessage`, ~100 lines) instead of
  a library, to stay dependency-light. ADB shells out to the `adb` binary (Debian package `adb`);
  ADB keys live in the service's state dir so authorisation survives restarts. First connection
  needs the "Allow debugging" prompt accepted on the TV — the diagnostic says so.
- API (socket): `GET/POST /devices`, `GET/PATCH/DELETE /devices/:id`,
  `POST /devices/:id/refresh`, `POST /devices/:id/actions/:action`,
  `POST /devices/:id/diagnostics`, `GET /devices/:id/events`, `GET /events`, `POST /discover`,
  `GET /summary`, `GET /adapters`.
- Backend: `/api/devices/*`, `/api/device-events`, `/api/device-summary`, `/api/device-discovery`
  proxied with `verifyAdmin`.
- CLI: `hotelctl devices|show|add|remove|discover|diag|action|events|summary`.
- Console: shared `ConsoleShell` (top bar with workspace tabs Overview · Devices · Operations ·
  Content · Configuration, clock, property, sign out) and `SideNav` (grouped, icons, active
  state). Overview home shows device health and casting KPIs. Devices workspace: table (status,
  name, room, vendor/type, model, IP, MAC, firmware, last seen), search, status/vendor filters,
  bulk refresh/reboot, detail drawer with info, actions, diagnostics and events.

## Left to the builder

Poll interval, table page size, icon set details, exact diagnostic wording.
