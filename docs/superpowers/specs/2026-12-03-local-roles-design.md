# Local accounts and roles on the gateway

## Intent

Each hotel's gateway is used by several kinds of staff: IT, front desk, content editors, and the
operator's own engineers. Today there is one admin account (from `ADMIN_USERNAME` /
`ADMIN_PASSWORD`) and every signed-in user can do everything. This adds real accounts with fixed
roles, enforced by the backend, reflected in the console, and recorded in an audit log.

It comes before the captive portal so the portal (access codes, bandwidth plans, usage) is built
with permissions from day one.

## Where this sits in the larger plan

Each hotel runs its own gateway, which must keep working when its internet link is down. Later, a
central platform (AWS) will manage every gateway through an outbound agent, and will own single
sign-on and the operator's staff accounts. The gateway's local accounts are the on-site and offline
path; the central platform will later push users and roles down to them. Nothing here depends on
the central platform, and nothing here should need rewriting when it arrives.

## Goals

- Named user accounts, each with exactly one role.
- Five fixed roles, defined as lists of named permissions.
- Every protected backend route checks a permission instead of "is admin".
- The console shows only what the signed-in role can use, and names the user and role in the top bar.
- Administrators manage users: create, change role, disable, reset password.
- Every user changes their own password.
- An audit log of who changed what.
- Existing installs keep working: the `ADMIN_USERNAME` / `ADMIN_PASSWORD` account becomes the first
  Administrator on first start.

## Non-goals

- Custom roles or a permission editor (approach B, later, most likely defined centrally).
- Single sign-on, MFA, the central platform and the agent.
- Per-site scoping (one gateway is one site).

## Anti-goals

- Hiding a section in the console without the backend refusing the request too.
- Locking every administrator out with no recovery path.

## Approaches

- **A. Fixed roles with built-in permissions (chosen).** Small, easy to test, and maps one-to-one
  onto what a central platform would push later.
- B. Custom roles with a permission editor. More flexible, needs an editor UI and more testing;
  deferred. A's named permissions keep B an addition, not a rewrite.
- C. SSO only. Fails offline and needs the central platform; ruled out for now.

## Permissions and roles

| Permission | Covers |
|---|---|
| `system.view` | `GET /api/ops/system-info`, `GET /api/ops/active-sessions` |
| `guests.manage` | `POST /api/rooms`, `GET /api/rooms`, `PUT /api/rooms/:roomNumber/guest`, `POST /api/rooms/:roomNumber/end-session` |
| `content.manage` | landing page and instructions, menus and items, announcements, services, pages, schedules, media (all mutating routes) |
| `config.manage` | `GET`/`PUT /api/admin/site-config` |
| `network.manage` | `GET`/`PUT /api/network/ports*` |
| `devices.view` | `GET /api/dm/*` |
| `devices.control` | `POST /api/dm/devices/:ref/actions/*`, `/refresh`, `/diagnostics`, `/devices/bulk` |
| `devices.manage` | `POST /api/dm/devices`, `PATCH`/`DELETE /api/dm/devices/:ref`, `POST /api/dm/discover` |
| `users.manage` | the new `/api/users*` routes and `GET /api/audit` |

| Role | Permissions |
|---|---|
| Administrator | all |
| IT technician | `system.view`, `devices.*`, `network.manage`, `config.manage` |
| Front desk | `system.view`, `guests.manage`, `devices.view`, `devices.control` |
| Content editor | `content.manage` |
| Viewer | `system.view`, `devices.view`, plus guest content, which is already readable without signing in |

`GET` routes that are already public (the TV and guest pages read them) stay public.

Any route under `/api/dm` that the table above doesn't classify needs `devices.manage`, so new
device-manager endpoints are closed by default.

## How it works

- **Data:** Prisma `User` (`id`, `username` unique, `displayName`, `passwordHash`, `role` enum,
  `active`, `failedLogins`, `lockedUntil`, `lastLoginAt`, timestamps) and `AuditEvent` (`id`, `at`,
  `username`, `method`, `route`, `target`, `status`).
- **Passwords:** Node's built-in `scrypt` with a per-user random salt; no new dependency. A
  password needs at least 10 characters. Five failed sign-ins lock the account for 15 minutes.
- **Tokens:** the JWT carries `sub` (user id), `username` and `role`. On every protected request
  the backend reloads the user, so disabling a user or changing their role takes effect immediately,
  not at token expiry.
- **Guard:** `requirePermission("devices.control")` replaces `verifyAdmin` on each route. The
  device-manager pass-through chooses the permission from method and path. The `x-actor` header
  sent to device-manager becomes `console:<username>`.
- **Audit:** every mutating request that passed a permission check is recorded on response, with
  the status code. Administrators read it in the console. Device actions also stay in
  device-manager's own activity log.
- **Bootstrap:** on start, if there are no users, create an Administrator from `ADMIN_USERNAME` /
  `ADMIN_PASSWORD`.
- **Recovery:** the last active Administrator can't be disabled, demoted or deleted. If every
  Administrator password is lost, `hotelctl`-style recovery runs on the box: a backend CLI command
  `reset-admin` (run over SSH as root) sets a new password for a named account.
- **Login response:** includes `username`, `displayName`, `role` and `permissions` so the console
  doesn't decode the token itself.

## Console

- Top bar shows the user's name and role; a menu offers "Change password" and "Sign out".
- Workspaces and sections a role can't use are hidden; routes the role can't open show a plain
  "Your role doesn't include this" page instead of failing API calls.
- Devices: buttons are shown according to `devices.control` / `devices.manage`.
- Configuration gains a "Users and roles" section (Administrators only): user table (name,
  username, role, status, last sign-in), add user, edit role, disable/enable, reset password; and
  an "Audit log" section.

## Testing

- Backend unit tests: password hashing and verify; lockout; bootstrap; permission table; every
  protected route returns 403 for a role without the permission and passes for one with it
  (table-driven over the route list); last-Administrator protection; audit rows written; `/api/dm`
  method/path → permission mapping.
- Browser check of each role's view of the console.

## Left to the builder

Exact console layout of the Users page, error copy, and the order of migration steps.
