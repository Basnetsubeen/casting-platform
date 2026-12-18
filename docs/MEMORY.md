# Project memory

Current state and lessons for the next session. Keep it short and replace stale lines.

Last updated: 2026-12-18

## Current state

- [Security](SECURITY_REVIEW.md) adds property security signals and optional local advisory triage. [Hot DB](SITE_CONTINUITY.md#live-database-standby-experiment) is a separate disposable database drill. Whole-appliance recovery remains cold.

- [Site directory](FLEET.md#site-directory-and-access) uses region, group, brand and site limits. Migrate hub and site databases before enabling the new console. New reporters share bounded staff metadata unless FLEET_SHARE_DIRECTORY=0.

- Active branch `staff-alerts` has local changes beyond the previously checked PR #7 revision.
- [Site continuity](SITE_CONTINUITY.md) adds cold VM takeover with an external owner, signed management licenses and per-hotel WireGuard support grants. My VPN lists personal grants. Resend preserves the term. The optional --mirror drill checks recovery on a second disk on one host. Apply both database migrations before upgrades. No relay or production credentials are provisioned by default.
- [Service quality](SERVICE_QUALITY.md) compares guest outcomes and reported OS releases. Metrics are per-process, rolling and anonymous. Updated appliance readings need a new image.
- [Fleet automation](FLEET.md#automated-incident-response) defaults to dashboard alerts. SMTP delivery and four bounded repair actions are opt-in. Upgrade the hub and migrate databases first.
- [Fleet health](FLEET.md) scores each reporting property and highlights deteriorating service checks. Upgrade the hub before hotel reporters. Repeated readings do not extend the forecast history.
- [Service monitor](MONITORING.md) now tracks standby feed loss and minute history. Deploy the CMS and backend together for incident acknowledgments. External scrapes are opt-in.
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

- 2026-12-17 Added casting, IPTV, temporary database and monitoring rule checks to CI.
- 2026-12-17: Added PRD, ARCHITECTURE, RULES, DESIGN, TASKS and MEMORY.
