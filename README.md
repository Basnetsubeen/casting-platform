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
- `headend-service`: host service that turns tuner and network signals into channels, with backup sources. See [`docs/HEADEND.md`](docs/HEADEND.md).
- `security-service`: host service for app control, threat blocking and SSL inspection. See [`docs/SECURITY_GATEWAY.md`](docs/SECURITY_GATEWAY.md).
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
- For HLS TV and radio, two distinct feeds that need no video conversion can run together. FFmpeg builds separate two-second segment windows. The worker publishes complete segments, keeps the previous tail available and signals one discontinuity when switching. A stalled primary normally gets 3.2 seconds or 1.6 times its last segment length, whichever is longer. A switch needs a fresh, advancing alternate feed. Picture or sound can still skip when the sources differ or the player buffer runs out.
- The host setting `IPTV_HLS_MAX_STANDBYS` defaults to 4 extra FFmpeg processes. Set it to 0 to disable parallel feeds or an integer up to 16 after checking CPU, memory and multicast bandwidth. Each pair joins another group and reserves extra segment space (24 MiB for TV, 4 MiB for radio). These estimates do not cover FFmpeg process memory. The first eligible channels get the available slots. Conversion, low space or a full standby budget keeps sequential switching. A stalled standby that cannot take over gets a conventional retry if the primary fails.
- The player allows 32 seconds for two playable feeds. Single-feed limits stay at 10 seconds or 20 seconds for conversion. Sequential startup allows 10 seconds on the primary (12 for conversion) and 15 seconds on a backup. When a browser reports tentative native HLS support and can use MediaSource, the player uses hls.js and waits for the playlist to advance past the last buffered segment before resuming a stalled stream. Exhausting the feeds ends the stream. The staff monitor reports counts of failed streams and streams using alternate feeds without showing multicast addresses.
- To exercise generated multicast on loopback, install FFmpeg and ffprobe, then run `IPTV_LOOPBACK_TEST=1 npm test` in `iptv-hls`. CPU and memory measurement requires Linux and procps. With dependencies installed in both `backend` and `iptv-hls`, run `node --import tsx --test test/iptv-loopback.integration.ts` from `backend` to test ticket isolation, playlist retries and the media returned by the guest API. This uses a synthetic channel with a silent primary and generated backup.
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

## Hotel service monitoring

Open **System → Service monitor** at `/system/monitor`. The property API checks every 30 seconds even when the console is closed. On a development machine without the host watchdog the page says **Monitoring only**. Unconnected integrations are unverified. A published channel with no recent signal reading creates a coverage warning. It does not prove that the channel is off air.

- Alerts appear across the property console for accounts with `system.view`. Opt in to **Browser alerts** per workstation for desktop notifications while signed in. Background tab suspension and browser permission settings can delay or block them. No guest data is included in notification text.
- Staff with `devices.control` or `config.manage` can acknowledge an incident. The API records the signed-in username and time, with a separate audit event. Acknowledgement removes the prompt and leaves the fault open. A return within ten minutes reopens the same incident and requires a new acknowledgement. The console shows the last 40 resolutions. Cleared incidents expire after 90 days.
- Opening and clearing normally require two readings. Re-reading the same primary probe timestamp cannot confirm signal loss or restoration. A probe outage holds unresolved signal incidents. Primary failure with a healthy backup is a warning. Confirmed loss of all feeds is critical. Alert checks never retune a TV. See the guide behaviour above.
- The API checks discovery, gateway status and WAN links, overdue rollback, the device manager, guest Wi-Fi readiness, PMS adapter errors, streaming, encoder fallback, paired tablet check-ins, room TVs that stop together and backup health. Health endpoints measure service availability. They cannot prove physical receiver playback, guest internet access or picture and audio quality.

- Guests switch TVs off, so one quiet TV never raises an alert. **Room TVs** turns critical when at least five TVs, and at least half of those that were on, go silent within the same few minutes. It clears once most of them are back. The check waits three minutes after the backend starts.

### Email alerts

An Administrator sets these up under **System → Alert email**: hotel name, mail server, From address and up to ten recipients. Use **Send test email** after saving. Emails stay off until all four are filled in.

- An alert is emailed once it has lasted the chosen time (five minutes by default) and nobody has acknowledged it. Alerts due within a minute of each other share one email.
- One "Resolved" email follows about ten minutes after the fault clears. A fault that returns inside that window is the same alert and sends nothing new.
- Unacknowledged critical alerts are repeated every four hours. Warnings are sent once, or never if **Email warnings too** is off.
- After 20 emails in an hour, one "More alerts" email goes out and sending pauses for an hour. Waiting alerts are sent afterwards if they are still open.
- If the mail server fails, sending retries after 1, 2, 4, 8 and then every 16 minutes, and the settings page shows the reason. Checks carry on meanwhile.
- The password is stored in the property database and its backups, and is never shown again. Changing the mail server or user name asks for it again.

Emails come from the property backend. They stop if the appliance or its internet link is down, so keep the host webhook below or the fleet console for that case.

### Appliance recovery

The image build enables `casting-monitor.timer`. The timer probes host services independently of the property API. Its state and last 100 events live in `/var/lib/casting-monitor/status.json`, mounted read-only in the backend. No Docker or systemd control socket is passed to the API. A missing or stale report on an appliance raises an alert. Inspect `journalctl -u casting-monitor.service` when the console is offline.

The watchdog waits for three consecutive failed checks before attempting one eligible action per cycle. It limits attempts to two per service in a rolling hour with a five-minute cooldown, records each attempt before dispatch and requires two healthy readings to mark restoration. Recovery is suppressed for three or more simultaneous failed host checks and during an unconfirmed A/B boot. Create `/run/casting-monitor.pause` for temporary maintenance or `/etc/casting-monitor.pause` for a persistent hold. Removing the file allows recovery to resume. On A/B systems use the [shared commissioning paths](os-image/ab/README.md#watchdog-state-and-boot-confirmation) for persistent holds and webhook settings. Monitoring, incident notification and existing systemd or container crash policies continue during a hold.

The watchdog may restart unresponsive running web containers and active device manager, IPTV probe, IPTV streaming, PMS and portal processes. It may start failed managed units, including a crashed gateway controller. It never interrupts an active gateway controller or rewrites routes, DHCP, firewall or VLAN settings. It observes networkd, dnsmasq and nftables without restarting them. It leaves stopped containers, inactive units, database, devices and OS power alone. The appliance Compose file separately enables up to two Docker crash retries for the console, TV home and discovery proxy.

### Optional duty desk webhook

For host outages even when the console is closed, provision a root-only file at `/etc/casting-monitor-webhook.json` with a hotel-approved HTTPS receiver. Leave the file absent to disable outbound notification. Example configuration with an inert placeholder follows.

```json
{"property":"Example Hotel","url":"https://alerts.example.invalid/hotel-events"}
```

The appliance sends an HTTPS POST with the property label, Unix time in seconds (`at`), current service outages (`open`) and newly restored service IDs (`restored`). The receiver must return a 2xx response. Redirects are refused. Treat the payload as a snapshot and handle repeated requests safely in case the acknowledgement is lost. Host checks cover service availability. Individual channel faults appear in the console and browser alerts.

After a successful delivery the appliance groups changes for at least one minute. After a failure it retries on the first monitoring cycle at least two minutes later. If a service recovers before the receiver gets its outage, the next message lists that service in `restored` and includes the first unseen incident time in `recoveredBeforeDelivery`. This field is absent for ordinary deliveries. Multiple short incidents for the same service in one retry window are grouped. For example, an IPTV outage that ended while the receiver was unavailable can produce this message.

```json
{"property":"Example Hotel","at":1800000120,"open":[],"restored":["iptv-probe"],"recoveredBeforeDelivery":{"iptv-probe":1800000000}}
```

On a configured appliance, **Staff alert delivery** in the service monitor shows when settings are invalid, no delivery has been confirmed, a retry is pending or the last delivery was accepted. Acceptance does not confirm a person read the message. Removing the configuration disables delivery and clears pending notifications at the next confirmed monitoring cycle. Keep the receiver URL outside the report directory.

Run `python3 os-image/tests/test_monitor_https.py` with OpenSSL installed for the loopback TLS tests. These use a disposable certificate and a local receiver that simulates a failed first delivery.

For local tests run `python3 os-image/tests/test_monitor.py`, then `npm test` in `backend` with the disposable test database described above. These tests use simulated failures and loopback endpoints. Follow the [disposable VM recovery tests](os-image/tests/FULL-VM.md#verify-automatic-recovery-in-a-disposable-vm) before enabling recovery on site.
