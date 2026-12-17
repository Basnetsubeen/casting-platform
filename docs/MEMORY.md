# Project memory

Current state and lessons for the next session. Keep it short and replace stale lines.

Last updated: 2026-12-17

## Current state

- Active branch: `staff-alerts` at `7e0e2e5`, open as PR #7. Its CI checks pass.
- Latest work: staff alerts and emails, IPTV failover, A/B boot recovery, Next.js 16, zod 4.
- The appliance image passed all 40 emulator boot checks at `7e0e2e5`.
- Next steps are in [TASKS.md](TASKS.md).

## Decisions

| Decision | Reason |
|---|---|
| HTTP discovery instead of multicast | The multicast responder exposed guest session IDs |
| One quiet TV never raises an alert | Guests switch TVs off |
| zod 4 in every service | zod 3 used too much memory on oversized lists |
| Next.js 16 console | Security updates. Needs Safari 16.4+ and Node 20.9+ |
| Monitoring runs outside the API | It must still work when the API is down |

Longer reasoning is in [superpowers/specs](superpowers/specs).

## Gotchas

- Build the appliance from a clean `git archive HEAD` export. Stray ` 2` files get compiled and break the build.
- Compose frontends copy source at build time. Rebuild with `docker compose up -d --no-deps --build cms tv-landing`.
- Run Prisma inside the backend container, because Postgres is not published.
- macOS cannot bind-mount host service sockets. Use the `*_URL` settings.
- zod 4 times need seconds, and offsets need a colon (`+11:00`).

## Change log

- 2026-12-17: Added PRD, ARCHITECTURE, RULES, DESIGN, TASKS and MEMORY.
