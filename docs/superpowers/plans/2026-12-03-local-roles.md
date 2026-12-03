# Local Accounts and Roles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single env-var admin with named accounts holding one of five fixed roles, enforced per route in the backend, reflected in the CMS, and audited.

**Architecture:** Pure modules for passwords and the permission table; a `UserStore` interface with a Prisma implementation (production) and an in-memory one (tests), attached to Fastify as `app.users`. A `requirePermission(p)` pre-handler replaces `verifyAdmin`, reloading the user on every request. The CMS reads `user.permissions` from the login/`me` response and filters workspaces, sections and buttons.

**Tech Stack:** Fastify 5, @fastify/jwt, Prisma 5 (Postgres), zod, vitest, Node `crypto.scrypt`; Next.js 14 CMS.

**Spec:** `docs/superpowers/specs/2026-12-03-local-roles-design.md`

## Global Constraints

- No new dependencies. Hash with `node:crypto` `scrypt` (N=16384, keylen 64, 16-byte random salt), stored as `scrypt$<saltHex>$<hashHex>`; compare with `timingSafeEqual`.
- Passwords: minimum 10 characters.
- Lockout: 5 consecutive failed sign-ins → locked 15 minutes.
- Roles (enum `Role`): `ADMINISTRATOR`, `IT_TECHNICIAN`, `FRONT_DESK`, `CONTENT_EDITOR`, `VIEWER`.
- Permissions: `system.view`, `guests.manage`, `content.manage`, `config.manage`, `network.manage`, `devices.view`, `devices.control`, `devices.manage`, `users.manage`.
- JWT payload `{ sub: userId, username, role }`, `expiresIn: "12h"`. The user is reloaded on every protected request; inactive users get 401.
- Already-public GET routes stay public.
- Device-manager `x-actor` header: `console:<username>`.
- Commits only when the user asks; the steps below end at "tests pass", not at a commit.

## Review Focus

- A disabled user still holding a valid token → next request returns 401, not success. (Task 3 test `rejects a disabled user's token`.)
- Demoting or disabling yourself while being the last active Administrator → 409, account unchanged. (Task 4 test `protects the last administrator`.)
- Usernames differing only in case or surrounding spaces (`Admin`, ` admin`) → treated as the same account. (Task 2 test `normalizes usernames`.)
- An unknown `/api/dm` path, e.g. a future `POST /api/dm/firmware` → needs `devices.manage`. (Task 3 test `classifies unknown dm routes as devices.manage`.)
- Login with a user that is locked → 423 with minutes remaining, and the correct password does not unlock early. (Task 4 test `locks after five failures`.)

---

### Task 1: Passwords and the permission table

**Files:**
- Create: `backend/src/passwords.ts`, `backend/src/permissions.ts`
- Test: `backend/test/passwords.test.ts`, `backend/test/permissions.test.ts`

**Interfaces:**
- Produces:
  - `hashPassword(plain: string): Promise<string>`, `verifyPassword(plain: string, stored: string): Promise<boolean>`, `MIN_PASSWORD_LENGTH = 10`, `passwordProblem(plain: string): string | null` (returns the error copy `"Password must be at least 10 characters."` or null).
  - `PERMISSIONS` (readonly tuple of the nine strings), `type Permission`, `ROLES` (tuple of the five enum strings), `type Role`, `ROLE_PERMISSIONS: Record<Role, readonly Permission[]>`, `ROLE_LABEL: Record<Role, string>` (`"Administrator"`, `"IT technician"`, `"Front desk"`, `"Content editor"`, `"Viewer"`), `permissionsFor(role: Role): Permission[]`, `dmPermission(method: string, path: string): Permission`.

- [ ] **Step 1: Write failing tests**

```ts
it("hashes and verifies", async () => {
  const h = await hashPassword("correct horse");
  expect(h).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  expect(await verifyPassword("correct horse", h)).toBe(true);
  expect(await verifyPassword("wrong horse!", h)).toBe(false);
  expect(await verifyPassword("x", "garbage")).toBe(false);
});
it("enforces length", () => {
  expect(passwordProblem("short")).toBe("Password must be at least 10 characters.");
  expect(passwordProblem("long enough")).toBeNull();
});
it("maps roles", () => {
  expect(permissionsFor("ADMINISTRATOR")).toEqual([...PERMISSIONS]);
  expect(permissionsFor("IT_TECHNICIAN").sort()).toEqual(["config.manage","devices.control","devices.manage","devices.view","network.manage","system.view"]);
  expect(permissionsFor("FRONT_DESK").sort()).toEqual(["devices.control","devices.view","guests.manage","system.view"]);
  expect(permissionsFor("CONTENT_EDITOR")).toEqual(["content.manage"]);
  expect(permissionsFor("VIEWER").sort()).toEqual(["devices.view","system.view"]);
});
it("classifies dm routes", () => {
  expect(dmPermission("GET", "devices/321")).toBe("devices.view");
  expect(dmPermission("POST", "devices/321/actions/adb:reboot")).toBe("devices.control");
  expect(dmPermission("POST", "devices/321/refresh")).toBe("devices.control");
  expect(dmPermission("POST", "devices/321/diagnostics")).toBe("devices.control");
  expect(dmPermission("POST", "devices/bulk")).toBe("devices.control");
  expect(dmPermission("POST", "devices")).toBe("devices.manage");
  expect(dmPermission("PATCH", "devices/321")).toBe("devices.manage");
  expect(dmPermission("DELETE", "devices/321")).toBe("devices.manage");
  expect(dmPermission("POST", "discover")).toBe("devices.manage");
});
it("classifies unknown dm routes as devices.manage", () => {
  expect(dmPermission("POST", "firmware")).toBe("devices.manage");
  expect(dmPermission("PUT", "devices/321")).toBe("devices.manage");
});
```

- [ ] **Step 2: Run `cd backend && npx vitest run test/passwords.test.ts test/permissions.test.ts`** — expected FAIL (modules missing).
- [ ] **Step 3: Implement both modules.** `dmPermission` strips any query string; `GET` → view; POST matching `^devices/[^/]+/(actions/[^/]+|refresh|diagnostics)$` or `^devices/bulk$` → control; everything else → manage.
- [ ] **Step 4: Re-run** — expected PASS.

### Task 2: User store, schema and bootstrap

**Files:**
- Modify: `backend/prisma/schema.prisma` (add `enum Role`, `model User`, `model AuditEvent`)
- Create: `backend/prisma/migrations/20261204120000_users_and_audit/migration.sql`, `backend/src/users.ts`
- Test: `backend/test/users.test.ts`

**Interfaces:**
- Consumes: `Role`, `hashPassword` (Task 1).
- Produces (`backend/src/users.ts`):
  - `type UserRecord = { id: string; username: string; displayName: string; passwordHash: string; role: Role; active: boolean; failedLogins: number; lockedUntil: Date | null; lastLoginAt: Date | null; createdAt: Date }`
  - `type AuditRecord = { id: string; at: Date; username: string; method: string; route: string; target: string | null; status: number }`
  - `interface UserStore { list(): Promise<UserRecord[]>; findById(id: string): Promise<UserRecord | null>; findByUsername(username: string): Promise<UserRecord | null>; create(data: { username: string; displayName: string; passwordHash: string; role: Role }): Promise<UserRecord>; update(id: string, patch: Partial<Pick<UserRecord, "displayName"|"passwordHash"|"role"|"active"|"failedLogins"|"lockedUntil"|"lastLoginAt">>): Promise<UserRecord>; count(): Promise<number>; addAudit(e: Omit<AuditRecord, "id"|"at">): Promise<void>; listAudit(limit: number): Promise<AuditRecord[]> }` — `listAudit` newest first.
  - `normalizeUsername(u: string): string` (trim + lowercase); both store implementations apply it in `create` and `findByUsername`.
  - `class MemoryUserStore implements UserStore`, `class PrismaUserStore implements UserStore` (constructor takes the `PrismaClient`).
  - `ensureBootstrapAdmin(store: UserStore, username: string, password: string): Promise<boolean>` — creates an `ADMINISTRATOR` with `displayName: "Administrator"` only when `count() === 0`; returns whether it created one.
  - `type PublicUser` and `toPublicUser(u: UserRecord): PublicUser` → `{ id, username, displayName, role, roleLabel, active, permissions, lastLoginAt, locked: boolean }` (never includes the hash).

Schema: ids `String @id @default(cuid())` like the existing models, no `@@map` (tables `"User"` and `"AuditEvent"`); `User.username` unique; `AuditEvent` indexed on `at`.

- [ ] **Step 1: Write failing tests** (against `MemoryUserStore`):
  - `normalizes usernames`: create `" Admin "` → stored `"admin"`; `findByUsername("ADMIN")` returns it; creating `"admin"` again rejects.
  - `bootstraps once`: first `ensureBootstrapAdmin(store,"admin","initial-pass-1")` → true, user role `ADMINISTRATOR`, `verifyPassword("initial-pass-1", hash)` true; second call → false, count 1.
  - `toPublicUser omits the hash and lists permissions`.
  - `audit is newest first and limited`.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement** store, schema and hand-written migration SQL (Postgres: `CREATE TYPE "Role" AS ENUM (...)`, the two tables, unique index on username, index on audit `at`). Run `npx prisma validate` and `npx prisma generate`.
- [ ] **Step 4: Run tests and `npx tsc --noEmit -p .`** — expected PASS / no errors.

### Task 3: Permission guard on the existing route modules

**Files:**
- Modify: `backend/src/auth.ts` (replace contents), `backend/src/device-routes.ts`, `backend/src/network-routes.ts`
- Modify tests: `backend/test/device-routes.test.ts`, `backend/test/network-routes.test.ts`
- Create: `backend/test/helpers.ts`, `backend/test/auth.test.ts`

**Interfaces:**
- Consumes: `UserStore`, `MemoryUserStore`, `Permission`, `permissionsFor`, `dmPermission`.
- Produces:
  - `declare module "fastify" { interface FastifyInstance { users: UserStore } interface FastifyRequest { account?: UserRecord } }`
  - `type SessionJwtPayload = { sub: string; username: string; role: Role }`
  - `requirePermission(p: Permission | ((req: FastifyRequest) => Permission))` → preHandler: 401 `"Invalid or missing token"` on bad JWT or unknown/inactive user; 403 `"Your role doesn't include this"` when the permission is missing; sets `req.account`.
  - `test/helpers.ts`: `buildTestApp(): Promise<{ app; store: MemoryUserStore; tokenFor(role: Role, opts?: { active?: boolean }): Promise<string> }>` — Fastify + sensible + jwt(`test-secret`) + `app.decorate("users", store)`; `tokenFor` creates a user and signs its JWT.
- Device routes: `preHandler: requirePermission((req) => dmPermission(req.method, rest))`; `x-actor: console:${req.account.username}`.
- Network routes: `network.manage` on both.

- [ ] **Step 1: Write failing tests** in `auth.test.ts`: `rejects a disabled user's token` (token for active user, then `store.update(id,{active:false})` → 401); `returns 403 without the permission` (VIEWER on a route guarded by `content.manage`); `passes with the permission`. Update `device-routes.test.ts`: VIEWER `GET /api/dm/devices` passes through but `POST .../actions/adb:reboot` → 403; FRONT_DESK action passes with `x-actor: console:<username>`; existing 401 and 502 tests use `buildTestApp`. Update `network-routes.test.ts` to use FRONT_DESK → 403 and IT_TECHNICIAN → allowed.
- [ ] **Step 2: Run `npx vitest run`** — expected FAIL.
- [ ] **Step 3: Implement** guard and wire both modules.
- [ ] **Step 4: Run `npx vitest run`** — all PASS.

### Task 4: Account routes, lockout and audit

**Files:**
- Create: `backend/src/user-routes.ts`, `backend/src/audit.ts`
- Test: `backend/test/user-routes.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces `registerUserRoutes(app)` with:
  - `POST /api/auth/login` `{username,password}` → `200 { token, user: PublicUser }`; unknown user or wrong password → 401 `"Invalid credentials"` (increments `failedLogins`; on 5th sets `lockedUntil = now+15min`); locked → 423 `"Too many failed sign-ins. Try again in N minutes."` (checked before the password); inactive → 403 `"This account is disabled."`; success resets `failedLogins`, clears `lockedUntil`, sets `lastLoginAt`.
  - `GET /api/auth/me` (any signed-in user) → `PublicUser`.
  - `POST /api/auth/password` (any signed-in user) `{currentPassword,newPassword}` → 204; wrong current → 400 `"Current password is wrong."`; `passwordProblem` → 400 with that copy.
  - `users.manage`: `GET /api/users` → `PublicUser[]` sorted by username; `POST /api/users` `{username,displayName,role,password}` → 201 (409 `"That username is taken."`); `PATCH /api/users/:id` `{displayName?,role?,active?}`; `POST /api/users/:id/password` `{password}` → 204, also clears lockout; `POST /api/users/:id/unlock` → 204.
  - Last-admin rule: a PATCH that would leave zero active `ADMINISTRATOR`s → 409 `"At least one active Administrator is required."`.
  - `GET /api/audit?limit=N` (`users.manage`, default 200, max 1000).
  - `registerAudit(app)` in `audit.ts`: `onResponse` hook; when `req.account` is set and method is not GET, `app.users.addAudit({ username, method, route: req.routeOptions.url ?? req.url, target: req.url, status: reply.statusCode })`. Errors in auditing are logged, never thrown. Login is audited separately: success and failure rows with `username` as typed (normalized), `route: "/api/auth/login"`.
- [ ] **Step 1: Write failing tests**: login success shape (no `passwordHash` anywhere in the JSON); `locks after five failures` (5 wrong → 5th returns 401, 6th with the right password → 423; after `store.update(id,{lockedUntil:new Date(Date.now()-1)})` correct password → 200); disabled → 403; `me`; password change (wrong current 400, short new 400, success then old password 401); users CRUD as ADMINISTRATOR and 403 as IT_TECHNICIAN; duplicate 409; `protects the last administrator` (sole admin PATCHes self to `VIEWER` → 409, and `active:false` → 409; with a second admin it succeeds); audit rows written for a PATCH and readable via `GET /api/audit`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npx vitest run`** — PASS.

### Task 5: Wire into the server

**Files:**
- Modify: `backend/src/index.ts`
- Create: `backend/src/reset-admin.ts`, `backend/test/route-permissions.test.ts`
- Modify: `docs/RUNNING_AND_TESTING.md`

**Interfaces:**
- Consumes everything above.
- `index.ts`: `app.decorate("users", new PrismaUserStore(prisma))`; `registerUserRoutes(app)`; `registerAudit(app)`; delete the old inline login and the `adminUsername/adminPassword` comparison (keep the env vars for bootstrap); call `ensureBootstrapAdmin` before `listen`; replace every `verifyAdmin` with `requirePermission(...)` per the spec table: rooms + guest + end-session → `guests.manage`; ops system-info / active-sessions → `system.view`; site-config GET/PUT → `config.manage`; all landing/menus/announcements/services/pages/schedules/media mutations → `content.manage`.
- `reset-admin.ts`: `npx tsx src/reset-admin.ts <username>` reads a new password from stdin (no echo not required), validates with `passwordProblem`, creates the user as `ADMINISTRATOR` if missing or sets `passwordHash`, `role: ADMINISTRATOR`, `active: true`, clears lockout; prints `Password reset for <username>.`
- [ ] **Step 1: Write failing test** `route-permissions.test.ts`: reads `src/index.ts` as text, extracts each `app.<method>(\n?  "<url>", { preHandler: requirePermission("<perm>") }` occurrence, and asserts the full map equals an expected object literal written from the spec table (one entry per protected route listed in the spec, e.g. `"PUT /api/rooms/:roomNumber/guest": "guests.manage"`); also asserts `verifyAdmin` no longer appears in `src/`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the wiring and `reset-admin.ts`; delete `verifyAdmin`/`AdminJwtPayload` once unused.
- [ ] **Step 4: Run `npx vitest run && npx tsc --noEmit -p .`** — PASS. Rebuild: `DEVICE_MANAGER_URL=http://host.docker.internal:4300 docker compose up -d --build backend`; `curl -s -X POST localhost:4000/api/auth/login` with wrong password → 401; container logs show the migration applied.
- [ ] **Step 5: Docs** — add an "Accounts and roles" subsection: roles table, bootstrap behaviour, `docker compose exec backend npx tsx src/reset-admin.ts admin` (appliance: same via `docker exec`).

### Task 6: CMS session and permission-aware shell

**Files:**
- Modify: `cms/app/providers/CmsAuthProvider.tsx`, `cms/app/components/ConsoleShell.tsx`, `cms/app/components/OverviewHome.tsx`, `cms/app/components/DevicesWorkspace.tsx`, `cms/app/components/ManagementApp.tsx`, `cms/app/components/AdminApp.tsx`, `cms/app/components/ConfigApp.tsx`, `cms/app/globals.css`
- Create: `cms/app/lib/permissions.ts`, `cms/app/components/AccountMenu.tsx`, `cms/app/components/NoAccess.tsx`

**Interfaces:**
- Consumes: backend `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/password`.
- Produces:
  - `cms/app/lib/permissions.ts`: same `Permission` union as the backend; `WORKSPACE_PERMISSIONS: Record<Workspace, Permission[]>` (any-of): overview `[]`; devices `["devices.view"]`; operations `["system.view","guests.manage"]`; content `["content.manage"]`; configuration `["config.manage","network.manage","users.manage"]`.
  - Auth context adds `user: PublicUser | null` and `can(p: Permission): boolean`. On load it calls `/api/auth/me`; 401 → signed out. Session storage keeps the token only.
  - `NavItem` gains optional `perm?: Permission`; `ConsoleShell` hides items and whole groups the user can't use, hides workspace tabs per `WORKSPACE_PERMISSIONS`, and renders `<NoAccess />` ("Your role doesn't include this" + the role label) instead of children when the current workspace is not allowed. If the current section is hidden, the app selects its first allowed section.
  - `AccountMenu` replaces the sign-out button: button showing `displayName · roleLabel`, menu with "Change password" (dialog: current, new, confirm; inline errors from the API) and "Sign out".
  - Devices: hide bulk actions and the Control tab buttons without `devices.control`; hide Add device, Discover, Edit and Remove without `devices.manage`.
  - Overview: device tiles/panels only with `devices.view`; system tiles only with `system.view`; for a role with neither, show a short welcome and the workspaces they can open.
- Section perms: Operations — system items `system.view`, Guests and rooms `guests.manage`, content items `content.manage`; Configuration — Network ports `network.manage`, everything else `config.manage`.
- [ ] **Step 1:** Implement; `cd cms && npx tsc --noEmit -p .` — no errors.

### Task 7: Users and audit screens

**Files:**
- Create: `cms/app/components/UsersPanel.tsx`, `cms/app/components/AuditPanel.tsx`
- Modify: `cms/app/components/ConfigApp.tsx` (new nav group "Access": "Users and roles" `users`, "Audit log" `list`, both `perm: "users.manage"`)

**Interfaces:**
- Consumes: `/api/users*`, `/api/audit`.
- UsersPanel: table (name, username, role, status — Active / Disabled / Locked, last sign-in) using the `.panel`/`.dtable` classes; "Add user" drawer (display name, username, role select with `ROLE_LABEL`, initial password); row drawer with role select, Disable/Enable, Reset password, Unlock (when locked); API error copy shown inline. Role descriptions under the select, one line each, matching the spec table.
- AuditPanel: newest-first list (time, user, method + route, status) with a user filter.
- [ ] **Step 1:** Implement; `npx tsc --noEmit -p .` and `npx next build` — success.

### Task 8: Verify end to end

- [ ] **Step 1:** `cd backend && npx vitest run`; `cd device-manager && npx vitest run` — all PASS.
- [ ] **Step 2:** `DEVICE_MANAGER_URL=http://host.docker.internal:4300 docker compose up -d --build backend cms`.
- [ ] **Step 3:** In the browser pane as the bootstrap admin: create one user per role (test passwords recorded nowhere but the session), then sign in as each and confirm: visible workspaces match `WORKSPACE_PERMISSIONS`; Front desk can reboot from Devices but sees no Add/Remove; Content editor sees only Overview and Guest content; Viewer sees no action buttons; an Administrator demoting the last Administrator gets the 409 message; five wrong passwords lock, Unlock clears it; the audit log lists the changes. Disable the test users afterwards.
