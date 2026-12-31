# Development rules

For people and AI assistants working in this repo.

## Before changing code

- Read [MEMORY.md](MEMORY.md), [TASKS.md](TASKS.md) and the spec for the area in [superpowers/specs](superpowers/specs).
- Follow [ARCHITECTURE.md](ARCHITECTURE.md) and [DESIGN.md](DESIGN.md).
- Follow the rules for your area: [casting and IPTV](../.claude/rules/casting-iptv.md), [gateway and networking](../.claude/rules/gateway-networking.md), [security](../.claude/rules/security-platform.md).
- One function for one job. Search for a helper before you write one, and move a second copy into a shared file, such as `backend/src/params.ts`, `backend/src/sha256.ts`, `backend/src/care-writer.ts` or `cms/app/lib/local-time.ts`. Services are built on their own, so `kept.ts`, `runner.ts` and `firewall.ts` are copied between them on purpose, and a test keeps the copies the same.
- Reuse existing helpers and components. Keep changes small and leave unrelated files alone.

## Code

- TypeScript throughout. Validate every outside input with zod.
- Each service folder has its own `package.json`. Avoid new dependencies.
- Schema changes need a Prisma migration. Never edit one that has been applied.
- Files ending in ` 2` (`app 2.ts`) are stray copies. Never edit, import or commit them.

## Security and privacy

- Every staff route checks a permission on the backend. Hiding a button is not access control.
- Guest routes must stay limited to the guest's own room and stay.
- Never log or commit secrets, guest names or tokens. `.env.example` holds placeholders only.
- Never put a stream's multicast address or guest data in alerts or staff reports.
- Never publish Postgres or host service sockets to a network.

## Reliability

- Unknown is not healthy. Show unverified checks as unverified.
- Monitoring must never retune a TV or change network settings.
- Recovery actions need a limit and a cooldown.

## Checks before finishing

Run in each folder you changed:

| Folder | Command |
|---|---|
| `backend` | `npx prisma generate && npx tsc --noEmit -p . && npm test` |
| `cms` | `npx tsc --noEmit -p .` |
| `tv-landing` | `npm test && npm run build` |
| `casting-proxy` | `npm test` |
| Other services | `npx tsc --noEmit -p . && npm test` |

CI also runs the backend with disposable PostgreSQL databases, Linux IPTV playback with FFmpeg, the Prometheus rule tests and the appliance script tests. For `os-image` changes, follow [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md).

State what was not tested, especially on real TVs, iPads and appliance hardware.

## Git

- Work on a branch and open a pull request. Do not commit to `main`.
- Update TASKS.md and MEMORY.md when work finishes or a decision changes.
