# Hospitality Casting Platform (Phase 1 Scaffold)

Multi-tenant hospitality TV management system for guest casting, IPTV, and in-room content.

> For the full local dev setup, `network-config-service`, and building/testing the bootable
> appliance OS image, see [`docs/RUNNING_AND_TESTING.md`](docs/RUNNING_AND_TESTING.md).

## Services

- `backend`: Fastify + Prisma + PostgreSQL API for room/menu/pairing/session lifecycle.
- `cms`: Next.js + shadcn/ui-ready admin shell for operations and room reset actions.
- `tv-landing`: React TV web app (1080p-focused) with rotating pairing code + QR.
- `casting-proxy`: Node.js multicast DNS discovery proxy for room-scoped Chromecast ads.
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
7. On checkout/end-session, backend revokes active sessions and rotates pairing code.

Deploy the updated web client with the backend. Refresh existing pairing pages. The proxy must accept registration within five seconds. Failed registrations terminate their pending session. The phone checks that the discovery result matches its room and receiver, retrying transient discovery errors twice without repeating the pairing request. Explicitly skipping discovery displays an unverified state. A successful lookup confirms the mapping only. Physical playback, network segregation and receiver cleanup still require separate tests. Pairing code requests use the existing guest network policy, so the TV must be on the hotel TV network.

## Automated guest screens

- Highlight Live TV to preview the first scheduled TV station in the room’s published lineup. The preview uses programme times from the guide and opens no stream. Without current listings, the tile keeps its usual description.
- The TV hides personalised greetings and pairing data on connection loss or when hidden, and refreshes them on return. A failed poster or film is retried after a minute or on reconnection.
- The native guide follows published channel changes. It stops a removed channel and retunes changed stream addresses. The phone guide at `/?view=live` refreshes every 30 seconds, supports TV and radio search and shows elapsed programme time. It requires channels eligible for HLS playback.
- To include the two-room casting and scoped viewer database tests, set `FLEET_SCOPE_TEST_URL` to a migrated disposable PostgreSQL database named `fleet_scope_test` on `127.0.0.1`. The proxy responses in the test are simulated.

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
- Use Avahi/mDNS reflector on gateway to bridge discovery where needed.
- Keep one Chromecast target mapped per room to prevent cross-room casting.
- Full runbook: `deployment/proxmox-runbook.md`
