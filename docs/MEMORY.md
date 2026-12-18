# Project memory

Current state and lessons for the next session. Keep it short and replace stale lines.

Last updated: 2026-12-18

## Current state

- PRs #1 to #16 are merged, including all four stages of [hub site access](superpowers/specs/2026-12-18-hub-site-access-design.md). The last one added the guest Wi-Fi allowed-device list (printers, VoIP phones and scanners). Migrate hotel databases first. Branch `hub-image-uploads` lets site staff upload images from the hub. The upgraded TV app is needed to show uploaded casting and TV images.
- [Fleet health](FLEET.md) scores each reporting property and highlights deteriorating service checks. Upgrade the hub before hotel reporters. Repeated readings do not extend the forecast history.
- [Service monitor](MONITORING.md) now tracks standby feed loss and minute history. Deploy the CMS and backend together for incident acknowledgments. External scrapes are opt-in.
- The appliance image passed all 41 emulator boot checks at `6792339` (main with allowed devices).
- Next steps are in [TASKS.md](TASKS.md).

## Decisions

| Decision | Reason |
|---|---|
| HTTP discovery instead of multicast | The multicast responder exposed guest session IDs |
| One quiet TV never raises an alert | Guests switch TVs off |
| Hotel staff sign in centrally on the hub, with an authenticator code every time | One place to manage access; hotels stay outbound-only |
| zod 4 in every service | zod 3 used too much memory on oversized lists |
| Next.js 16 console | Security updates. Needs Safari 16.4+ and Node 20.9+ |
| Monitoring runs outside the API | It must still work when the API is down |

Longer reasoning is in [superpowers/specs](superpowers/specs).

## Gotchas

- Hub actions for site staff run through the hotel's own routes using single-use in-process relay tokens (`relayTokens` in `auth.ts`). Add a new action in `fleet/site-actions.ts` and `fleet/delegate.ts`.
- Hub sessions must carry `mfa: true`. Tests that sign a hub token directly also set `mfaSecret` on the user, or get 401.
- Build the appliance from a clean `git archive HEAD` export. Stray ` 2` files get compiled and break the build.
- Compose frontends copy source at build time. Rebuild with `docker compose up -d --no-deps --build cms tv-landing`.
- Run Prisma inside the backend container, because Postgres is not published.
- macOS cannot bind-mount host service sockets. Use the `*_URL` settings.
- The `os-image/tests` scripts need Python 3.11+. On a Mac with 3.9, two of them fail, so run them in a Linux container.
- zod 4 times need seconds, and offsets need a colon (`+11:00`).

## Change log

- 2026-12-17 Added casting, IPTV, temporary database, monitoring rule and appliance script checks to CI.
- 2026-12-17: Added PRD, ARCHITECTURE, RULES, DESIGN, TASKS and MEMORY.
