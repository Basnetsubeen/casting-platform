# Captive Portal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Guests on the hotel gateway's HOTSPOT network get an address, are held at a branded portal until they accept the terms or enter an access code, then reach the internet at their plan's speed, with live usage in the console.

**Architecture:** A new root `portal-service` on the gateway (Fastify on a Unix socket, like device-manager) owns `dnsmasq` for the guest port, its own nftables tables (`inet hotelgw_portal`, `ip hotelgw_portal_nat`) and `tc` shaping; it applies a desired allowlist and reports per-device byte counters. The backend owns plans, codes, sessions and usage in Postgres, exposes a public portal API and staff APIs, and runs a 60 s reconcile loop that pushes the allowlist. The guest page is a new `?view=portal` view in `tv-landing`; staff screens live in the CMS.

**Tech Stack:** Node 22, TypeScript, Fastify 5, zod, vitest, Prisma 5 / Postgres, undici, nftables, iproute2 `tc` (HTB + IFB), dnsmasq, Next.js 14 (CMS), Vite + React (tv-landing).

**Spec:** `docs/superpowers/specs/2026-12-03-captive-portal-design.md`

## Global Constraints

- Gateway only; free tiers only; no guest personal data stored (only MAC, IP, usage, and a staff-written code `note`).
- Saving network ports (network-config-service apply) must never clear the allowlist: portal rules live only in `inet hotelgw_portal` and `ip hotelgw_portal_nat`, which network-config-service never touches.
- Fail closed: until `portal-service` receives its first allowlist after start, the allow set is empty.
- Rates in kbit/s, minimum 100. Effective rate per device: session override > code override > plan.
- Codes: 8 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no 0/O/1/I/L), unique, case-insensitive on entry.
- Usage history kept 90 days; "day" is the gateway's local date (`YYYY-MM-DD`).
- Portal page URL: `http://<guest gateway IP>:5173/?view=portal`. Portal responder port on the gateway: TCP 8080.
- Ruling vs spec: the spec's "warn when the pool is smaller than rooms × 2" and "500 devices" are dropped for v1 because the guest subnet is a fixed /24 (about 240 guest addresses); the spec's WAN-speed warning on plans is also dropped (no WAN speed is stored anywhere). Both come back with a configurable guest subnet.
- Guest subnet is network-config-service's `DEFAULT_ZONE_CONFIG.guestSubnet` (`10.10.20.0/24`, gateway `10.10.20.1`). Making it configurable is out of scope.
- No new permissions. Staff routes: plans and portal design `network.manage`; codes `guests.manage`; sessions and usage `guests.manage` **or** `network.manage`.
- Every staff change goes through the existing audit hook (non-GET with `req.account`).
- Guest-facing and console copy: sentence case, no exclamation marks, errors say what to do.
- Commands on this Mac: `/bin/bash`, `/usr/bin/git`, `export PATH=/bin:/usr/bin:$PATH` before superpowers scripts.

## Review Focus

1. **Code guessing:** a guest hammering `POST /api/portal/signin` with random codes must be slowed: after 10 failed codes from one IP within 10 minutes, answer 429 "Too many tries. Wait a few minutes or ask the front desk." (test in Task 7).
2. **Port re-apply during service life:** applying a new ports config must not drop signed-in guests (Task 3 test asserts network-config-service's ruleset never names `hotelgw_portal`; Task 2 test asserts the portal ruleset never deletes `hotelgw`).
3. **Counter reset:** when a device's `tc` class is recreated (service restart, IP change), its cumulative counter drops; usage must add the new value, never a negative delta (Task 6 test).
4. **Same device signs in twice / changes IP:** replaces its own session instead of taking a second slot on a code (Task 5 test).
5. **Shared code outside its dates / revoked code with devices online:** sign-in refused, and devices online are cut at the next reconcile (Task 5 and Task 6 tests).

---

### Task 1: portal-service scaffold and generators

**Files:**
- Create: `portal-service/package.json`, `tsconfig.json`, `.gitignore` (copy device-manager's, name `portal-service`, no `bin`, deps `fastify`, `@fastify/sensible`, `zod`)
- Create: `portal-service/src/types.ts`, `portal-service/src/generators.ts`
- Test: `portal-service/test/generators.test.ts`

**Interfaces:**
- Produces:
  - `interface GuestNet { guestIf: string; wanIf: string; gatewayIp: string; subnet: string; poolStart: string; poolEnd: string; portalUrl: string }`
  - `interface AllowEntry { mac: string; ip: string; downKbps: number; upKbps: number }` (mac lower-case `aa:bb:cc:dd:ee:ff`)
  - `guestNetFrom(ports: { role: string; interfaceName: string }[], subnet = "10.10.20.0/24"): GuestNet` — throws if no HOTSPOT or WAN port; pool `.10`–`.250` of a /24; `portalUrl = http://<gw>:5173/?view=portal`
  - `classMinor(ip: string, subnet: string): number` — host part of the IP (1..65534), used as tc class minor
  - `nftRuleset(net: GuestNet, allow: AllowEntry[]): string`
  - `dnsmasqConf(net: GuestNet): string`
  - `tcSetupCommands(net: GuestNet): string[][]`, `tcAddDevice(net, e: AllowEntry): string[][]`, `tcDelDevice(net, ip: string): string[][]`

- [ ] **Step 1: Write failing tests** in `generators.test.ts`:
  - `guestNetFrom` with default ports (port1 WAN, port2 HOTSPOT) → `{guestIf:"port2", wanIf:"port1", gatewayIp:"10.10.20.1", poolStart:"10.10.20.10", poolEnd:"10.10.20.250", portalUrl:"http://10.10.20.1:5173/?view=portal"}`; missing HOTSPOT throws `/HOTSPOT/`.
  - `classMinor("10.10.20.37","10.10.20.0/24") === 37`.
  - `nftRuleset`:
    - starts with `table inet hotelgw_portal {}` / `delete table inet hotelgw_portal;` and same for `ip hotelgw_portal_nat`;
    - never contains the string `table inet hotelgw ` or `delete table inet hotelgw;` (Review Focus 2);
    - declares `set allowed { type ether_addr . ipv4_addr;` and lists `aa:bb:cc:dd:ee:01 . 10.10.20.37` for one entry; empty allow list → set with no `elements` line;
    - forward chain at `priority -10` contains `iifname "port2" oifname "port1" ether saddr . ip saddr != @allowed drop`;
    - nat prerouting contains `iifname "port2" tcp dport 80 ether saddr . ip saddr != @allowed dnat to 10.10.20.1:8080`.
  - `dnsmasqConf` contains `interface=port2`, `bind-interfaces`, `except-interface=lo`, `dhcp-range=10.10.20.10,10.10.20.250,255.255.255.0,4h`, `dhcp-option=option:router,10.10.20.1`, `dhcp-option=option:dns-server,10.10.20.1`, `dhcp-option=114,"http://10.10.20.1:5173/?view=portal"`, `dhcp-leasefile=/var/lib/portal-service/dnsmasq.leases`.
  - `tcSetupCommands` deletes and recreates: root `htb default 1` on `port2`, class `1:1` (unshaped, `rate 10gbit`), `ingress` qdisc redirecting to `ifb-guest`, the same htb on `ifb-guest`. Assert the first command is `["ip","link","add","ifb-guest","type","ifb"]` and that one command contains `"redirect","dev","ifb-guest"`.
  - `tcAddDevice` for `{ip:"10.10.20.37", downKbps:10000, upKbps:5000}` yields a `port2` class `1:25` (hex of 37) `rate 10000kbit ceil 10000kbit`, a `fq_codel` leaf, a filter `match ip dst 10.10.20.37/32 flowid 1:25`, and the mirror on `ifb-guest` with `5000kbit` and `match ip src`.
  - `tcDelDevice` deletes the filters and class `1:25` on both devices.

- [ ] **Step 2: Run** `cd portal-service && npm install && npx vitest run` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `types.ts` and `generators.ts` as pure functions (string building like `network-config-service/src/generators/nftables.ts`).
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit -p .` — Expected: PASS, no type errors.

### Task 2: portal-service runtime and API

**Files:**
- Create: `portal-service/src/runner.ts` (copy device-manager's `CommandRunner`, `SystemCommandRunner`), `src/parsers.ts`, `src/enforcer.ts`, `src/app.ts`, `src/responder.ts`, `src/index.ts`
- Test: `portal-service/test/parsers.test.ts`, `test/enforcer.test.ts`, `test/app.test.ts`

**Interfaces:**
- Consumes: Task 1 generators and types.
- Produces (HTTP on the Unix socket, JSON):
  - `GET /health` → `{ ok: true, applied: boolean }` (`applied` false until first allowlist)
  - `PUT /allowlist` body `{ entries: AllowEntry[] }` → `204`; validates MACs, IPs inside the subnet, kbps ≥ 100
  - `GET /counters` → `{ devices: { mac: string; ip: string; down: number; up: number }[] }` (cumulative bytes from `tc -s -j class show`)
  - `GET /lookup?ip=10.10.20.37` → `{ mac }` or `404 { message: "Unknown device" }`
- Produces (plain HTTP on `0.0.0.0:8080`, the responder):
  - `GET /` and any path → `302 Location: <portalUrl>` (also answers Apple/Android/Windows probes since all are redirected here)
  - `GET /api/captive` → `200 application/captive+json { "captive": true, "user-portal-url": "<portalUrl>" }` (RFC 8908)
- `class Enforcer { constructor(runner: CommandRunner, readPorts: () => Promise<{role:string;interfaceName:string}[]>, paths: {nftPath:string; dnsmasqConfPath:string; leasesPath:string}); start(): Promise<void>; apply(entries: AllowEntry[]): Promise<void>; counters(): Promise<...>; lookup(ip: string): Promise<string|null>; get applied(): boolean }`
- `parseLeases(text: string): Map<string /*ip*/, string /*mac*/>`, `parseNeigh(json: string)`, `parseTcClassStats(json: string): Map<number /*minor*/, number /*bytes*/>`

- [ ] **Step 1: Write failing tests.**
  - parsers: a two-line dnsmasq leases sample → map of 2; `ip -j neigh` sample with one `REACHABLE` and one `FAILED` → only the reachable one; `tc -s -j class show` sample with classes `1:1` and `1:25` → `{1:…, 37:…}` bytes (note `1:25` hex → 37).
  - enforcer, with a recording fake runner and `readPorts` returning the default ports:
    - `start()` writes the dnsmasq conf, runs `systemctl restart dnsmasq`, runs the tc setup commands, writes and loads an nft ruleset whose allow set is empty, and leaves `applied === false`.
    - `apply([A])` runs `nft -f` with A in the set, adds tc for A, `applied === true`.
    - `apply([A, B])` then `apply([B'])` where B' is B with a new rate: deletes A's tc, replaces B's class (`tc class change`), never re-runs the tc setup commands (counters survive).
    - `apply` when the HOTSPOT interface changed in `readPorts` re-runs setup and dnsmasq restart.
    - a failing `nft -f` rejects and leaves the previous applied state.
  - app (`fastify.inject`): `GET /health` before apply → `applied:false`; `PUT /allowlist` with a MAC `zz:…` → 400; IP outside `10.10.20.0/24` → 400; valid → 204 and `applied:true`; `GET /lookup?ip=` unknown → 404.
  - responder: `GET /hotspot-detect.html` → 302 to the portal URL; `GET /api/captive` → `captive:true`.
- [ ] **Step 2: Run** `npx vitest run` — Expected: FAIL.
- [ ] **Step 3: Implement.** `lookup` tries the leases file, then `ip -j neigh show dev <guestIf>`. `counters` maps class minors back to the applied entries. `index.ts`: env `PORTAL_SERVICE_SOCKET_PATH` (default `/tmp/portal-service/portal.sock`, chmod 600), `PORTS_CONFIG_PATH` (default `/etc/network-config-service/ports.json`, missing → network-config-service default ports), `PORTAL_STATE_DIR` (default `/var/lib/portal-service`), `PORTAL_DRY_RUN=1` (development: a runner that logs and succeeds; `lookup` returns `02:00:` + the IP's four octets in hex), `PORTAL_SERVICE_TCP_PORT` (development TCP like device-manager). Responder listens on 8080 (`PORTAL_RESPONDER_PORT`).
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit -p .` — Expected: PASS.

### Task 3: network-config-service lets guests reach DNS and the responder

**Files:**
- Modify: `network-config-service/src/generators/nftables.ts` (input chain, after the DHCP line for the hotspot)
- Test: `network-config-service/test/generators/` (the existing nftables test file)

- [ ] **Step 1: Failing test:** the generated ruleset contains `iifname "port2" udp dport 53 accept comment "DNS (dnsmasq)"`, `iifname "port2" tcp dport 53 accept`, and `iifname "port2" tcp dport 8080 accept comment "Captive portal responder"`; and it never contains `hotelgw_portal` (Review Focus 2).
- [ ] **Step 2: Run** `cd network-config-service && npx vitest run` — Expected: FAIL on the new assertions.
- [ ] **Step 3: Add the three input rules.** Then rebuild the image copy the same way the repo already does (`os-image/build.sh` stages `dist/`; nothing else to change).
- [ ] **Step 4: Run** `npx vitest run` — Expected: PASS (all existing tests too).

### Task 4: Gateway packaging

**Files:**
- Create: `portal-service/deploy/portal-service.service` (like device-manager's: `RuntimeDirectory=portal-service`, `StateDirectory=portal-service`, `After=network-online.target network-config-service.service`, env `PORTAL_SERVICE_SOCKET_PATH=/run/portal-service/portal.sock`, `PORTAL_STATE_DIR=/var/lib/portal-service`, `PORTS_CONFIG_PATH=/etc/network-config-service/ports.json`)
- Create: `os-image/live-build-config/config/hooks/live/0013-enable-portal-service.hook.chroot` (enable `portal-service.service`; `systemctl disable dnsmasq.service` is **not** done — portal-service writes `/etc/dnsmasq.d/hotelgw-guest.conf` and restarts the stock unit; also write `/etc/default/dnsmasq` with `DNSMASQ_EXCEPT=lo` so the stock unit doesn't fight systemd-resolved)
- Modify: `os-image/live-build-config/config/package-lists/hotel-gateway.list.chroot` (add `dnsmasq`, `iproute2`)
- Modify: `os-image/build.sh` (build and stage `portal-service` exactly like device-manager, lines 103–114)
- Modify: `docker-compose.yml`, `docker-compose.prod.yml` (backend env `PORTAL_SERVICE_SOCKET_PATH: /run/portal-service/portal.sock`, `PORTAL_SERVICE_URL: ${PORTAL_SERVICE_URL:-}`, volume `${PORTAL_SERVICE_SOCKET_DIR:-/tmp/portal-service}:/run/portal-service`; prod uses `/run/portal-service`)
- Modify: `os-image/qemu-test.sh` (new checks, after the device-manager block)

- [ ] **Step 1: Add qemu-test checks** (they fail until an image with this task is built): `systemctl is-active portal-service` is `active`; `curl --unix-socket /run/portal-service/portal.sock http://localhost/health` has `"ok":true`; `nft list table inet hotelgw_portal` succeeds; `ss -ulnp` shows dnsmasq on `10.10.20.1:67`/`:53`; `curl -s -o /dev/null -w '%{http_code}' http://10.10.20.1:8080/hotspot-detect.html` is `302`; after `PUT /allowlist` with one test entry, `nft list set inet hotelgw_portal allowed` lists it and `tc class show dev port2` has `1:25`; then `nft list table inet hotelgw` and re-applying ports via network-config-service leaves the `allowed` set unchanged (Review Focus 2).
- [ ] **Step 2: Packaging changes** as listed above.
- [ ] **Step 3: Verify the compose files parse**: `docker compose config -q && docker compose -f docker-compose.prod.yml config -q` — Expected: no output. `/bin/bash -n os-image/build.sh os-image/qemu-test.sh` — Expected: no output.
- [ ] **Step 4:** Image build and QEMU run happen in Task 10.

### Task 5: Backend data model and Wi-Fi rules

**Files:**
- Modify: `backend/prisma/schema.prisma`; Create migration `backend/prisma/migrations/20261205120000_guest_wifi/migration.sql` (generate with `prisma migrate diff`, as for users)
- Create: `backend/src/wifi.ts` (pure rules), `backend/src/wifi-store.ts` (`WifiStore` interface, `MemoryWifiStore`, `PrismaWifiStore`)
- Test: `backend/test/wifi.test.ts`, `backend/test/wifi-store.test.ts`

**Interfaces:**
- Prisma models (all ids `cuid`):
  - `WifiPlan { id, name, downKbps Int, upKbps Int, maxDevices Int, durationMinutes Int, isFreePlan Boolean @default(false), active Boolean @default(true), createdAt, updatedAt }`
  - `enum WifiCodeKind { GUEST SHARED }`; `WifiCode { id, code String @unique, kind, planId, downKbps Int?, upKbps Int?, maxDevices Int?, validFrom DateTime?, validUntil DateTime?, firstUsedAt DateTime?, note String?, createdBy String, revokedAt DateTime?, createdAt }`
  - `enum WifiMethod { TERMS CODE }`; `enum WifiEndReason { EXPIRED DISCONNECTED CODE_REVOKED REPLACED }`; `WifiSession { id, mac, ip, method, planId, codeId String?, downKbps Int, upKbps Int, startedAt, expiresAt, endedAt DateTime?, endReason?, bytesDown BigInt @default(0), bytesUp BigInt @default(0), lastDownCounter BigInt @default(0), lastUpCounter BigInt @default(0) }` with `@@index([mac])`, `@@index([endedAt])`
  - `WifiUsageDaily { day String, mac String, codeId String @default(""), planId String, bytesDown BigInt, bytesUp BigInt, @@id([day, mac, codeId]) }`
  - `PortalAsset { id, mime String, data Bytes, createdAt }`
- `wifi.ts`:
  - `CODE_ALPHABET`, `generateCode(random = crypto.randomInt): string` (8 chars)
  - `normalizeCode(input: string): string` (trim, upper-case, drop spaces and dashes)
  - `resolveRate(plan, code?, override?): { downKbps; upKbps }`
  - `checkCode(code, plan, activeSessionsOnCode: {mac:string}[], mac: string, now: Date): { ok: true; expiresAt: Date } | { ok: false; reason: "UNKNOWN"|"REVOKED"|"NOT_YET"|"EXPIRED"|"FULL"|"PLAN_OFF"; message: string }`
  - `termsExpiry(plan, now): Date`
  - `localDay(d: Date): string`
- `WifiStore` methods (both impls): plans CRUD (`listPlans`, `createPlan`, `updatePlan`, `freePlan()`), codes (`createCodes(n, data)`, `findCode(code)`, `listCodes(filter)`, `updateCode(id, patch)`), sessions (`activeSessions()`, `activeByMac(mac)`, `activeByCode(codeId)`, `startSession(data)` which ends the same MAC's active session with `REPLACED` in the same transaction, `endSession(id, reason, at)`, `updateSession(id, patch)`, `listSessions(filter)`), usage (`addUsage(day, mac, codeId, planId, down, up)`, `usage(fromDay, toDay)`, `purgeUsageBefore(day)`), assets (`putAsset`, `getAsset`).

- [ ] **Step 1: Failing tests** (`wifi.test.ts`):
  - `generateCode` length 8, only alphabet chars; 1000 calls contain no `0 O 1 I L`.
  - `normalizeCode(" ab-cd 23ef ") === "ABCD23EF"`.
  - `resolveRate`: plan 10000/5000; code override down 20000 → 20000/5000; session override 3000/1000 wins.
  - `checkCode`:
    - revoked → `REVOKED`;
    - SHARED with `validFrom` in the future → `NOT_YET`, `validUntil` past → `EXPIRED`;
    - GUEST first used 25 h ago on a 24 h plan → `EXPIRED`; unused GUEST → ok with `expiresAt = now + duration`; used GUEST → `expiresAt = firstUsedAt + duration`;
    - SHARED ok → `expiresAt = validUntil`;
    - maxDevices 2 with 2 active sessions of other MACs → `FULL` with message `This code is already in use on 2 devices. Ask the front desk.`; same 2 sessions but one is this MAC → ok (Review Focus 4);
    - plan inactive → `PLAN_OFF`.
  - `localDay(new Date(2026, 11, 3, 23, 59)) === "2026-12-03"`.
  - `wifi-store.test.ts` (MemoryWifiStore): `startSession` for a MAC with an active session ends the old one with `REPLACED`; `freePlan()` returns the one `isFreePlan` plan; `addUsage` twice on the same key sums; `purgeUsageBefore("2026-09-04")` removes older days only.
- [ ] **Step 2: Run** `cd backend && npx vitest run test/wifi.test.ts test/wifi-store.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** schema, migration (check it equals `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --script` output, as done for users), `wifi.ts`, `wifi-store.ts`. `PrismaWifiStore.startSession` uses `prisma.$transaction`.
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit -p .` — Expected: all PASS.

### Task 6: Backend portal-service client and reconcile loop

**Files:**
- Create: `backend/src/portal-client.ts`, `backend/src/wifi-reconcile.ts`
- Modify: `backend/src/index.ts` (create store/client, `app.decorate("wifi", …)` and `app.decorate("portal", …)`, start the loop after listen)
- Test: `backend/test/wifi-reconcile.test.ts`

**Interfaces:**
- `interface PortalClient { putAllowlist(entries: AllowEntry[]): Promise<void>; counters(): Promise<{mac:string; ip:string; down:number; up:number}[]>; lookup(ip: string): Promise<string | null>; health(): Promise<{ok:boolean; applied:boolean}> }`
- `class HttpPortalClient implements PortalClient` — undici `Agent` on `PORTAL_SERVICE_SOCKET_PATH` or `PORTAL_SERVICE_URL`, same as `device-routes.ts`, 10 s timeout.
- `class WifiReconciler { constructor(store: WifiStore, client: PortalClient, log, now = () => new Date()); runOnce(): Promise<void>; kick(): void /* debounced 500 ms runOnce */; start(intervalMs = 60_000): void; stop(): void }`
- Fastify augmentation: `app.wifi: WifiStore`, `app.portal: PortalClient`, `app.reconciler: WifiReconciler`.

- [ ] **Step 1: Failing tests** with `MemoryWifiStore` and a fake client:
  - expired session (expiresAt < now) is ended `EXPIRED` and not in the pushed allowlist;
  - session on a revoked code ends `CODE_REVOKED`; on a SHARED code past `validUntil` ends `EXPIRED` (Review Focus 5);
  - active sessions are pushed as `{mac, ip, downKbps, upKbps}`;
  - counters: first read `down 1000` → session `bytesDown 1000`, usage day row 1000; second read `down 1500` → +500; third read `down 200` (class recreated) → +200, never negative (Review Focus 3);
  - counters for a MAC with no active session are ignored;
  - a client error in `putAllowlist` is logged and `runOnce` resolves (loop keeps running);
  - `runOnce` purges usage older than 90 days once per local day.
- [ ] **Step 2: Run** `npx vitest run test/wifi-reconcile.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**, and wire in `index.ts`: on start, `runOnce()` once (pushes the allowlist after a backend restart), then `start()`.
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit -p .` — Expected: PASS.

### Task 7: Public portal API

**Files:**
- Create: `backend/src/portal-routes.ts` (`registerPortalRoutes(app)`)
- Modify: `backend/src/index.ts` (register; extend the `site-config` zod `hotspot` object — see Task 8 for fields)
- Test: `backend/test/portal-routes.test.ts`

**Interfaces (no auth):**
- `GET /api/portal/config` → `{ hotelName, logoAssetId?, backgroundAssetId?, brandColor, font, welcomeText, termsText, buttonLabels: {terms, code}, methods: {terms: boolean, code: boolean}, freePlan?: {name, durationMinutes} }` from site config `hotspot` with defaults (hotel name from existing site config; `brandColor "#1f6f5c"`, `font "system"`, both methods on).
- `GET /api/portal/assets/:id` → the image with its mime, `Cache-Control: public, max-age=86400`.
- `GET /api/portal/status` → `{ online: false }` or `{ online: true, planName, expiresAt, downKbps, upKbps }` for the caller's MAC.
- `POST /api/portal/signin` body `{ method: "terms" } | { method: "code", code: string }` → `200 { online: true, planName, expiresAt }`; then `app.reconciler.kick()`.
  - Caller MAC from `app.portal.lookup(req.ip)`; null → `400 "We couldn't identify your device. Reconnect to the Wi-Fi and try again."`
  - Method off → `403 "This sign-in option is turned off."`
  - terms: free plan missing → `503 "Free Wi-Fi isn't available right now. Ask the front desk."`
  - code: `checkCode` failure → `400` with its message (UNKNOWN: `That code isn't valid. Check it and try again.`; EXPIRED: `That code has expired. Ask the front desk for a new one.`; NOT_YET: `That code isn't active yet.`; REVOKED: `That code is no longer valid. Ask the front desk.`); first use of a GUEST code sets `firstUsedAt`.
  - Rate limit (Review Focus 1): in-memory map per `req.ip`; 10 failed code attempts in 10 min → `429 "Too many tries. Wait a few minutes or ask the front desk."` — `shortcut: in-memory, resets on restart; fine for one gateway`.

- [ ] **Step 1: Failing tests** with `buildTestApp`, `MemoryWifiStore`, a fake `PortalClient` (lookup maps `10.0.0.5` → a MAC) and a fake reconciler (counts `kick`). Use Fastify `inject({ remoteAddress: "10.0.0.5" })`. Cover every response above, including: terms sign-in creates a TERMS session on the free plan; code sign-in of a FULL code → 400 with the FULL message; the 11th wrong code → 429; successful sign-in calls `kick` once; status after sign-in shows the plan.
- [ ] **Step 2: Run** `npx vitest run test/portal-routes.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Confirm `req.ip` is the guest's address in production: Fastify `trustProxy` stays off; Docker DNAT keeps the source address for traffic from `port2` (checked live in Task 10).
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit -p .` — Expected: PASS.

### Task 8: Staff API

**Files:**
- Create: `backend/src/wifi-routes.ts` (`registerWifiRoutes(app)`)
- Modify: `backend/src/auth.ts` (add `requireAnyPermission(...ps: Permission[])`), `backend/src/index.ts` (register; `hotspot` zod fields), `backend/test/route-permissions.test.ts` if it scans the new file
- Test: `backend/test/wifi-routes.test.ts`, extend `backend/test/auth.test.ts`

**Interfaces:**
- `requireAnyPermission(...ps)` — 401 when signed out, 403 "Your role doesn't include this" when the role has none of `ps`.
- `network.manage`: `GET/POST /api/wifi/plans`, `PATCH /api/wifi/plans/:id` (setting `isFreePlan:true` clears it on the others; rates ≥ 100; `maxDevices` 1–20; `durationMinutes` 30–43200), `POST /api/wifi/assets` body `{ mime: "image/png"|"image/jpeg"|"image/webp", dataBase64 }` ≤ 2 MB decoded → `{ id }` (raise the route's `bodyLimit` to 3 MB).
- `guests.manage`: `POST /api/wifi/codes` body `{ kind, planId, count? (GUEST 1–200, SHARED 1), validFrom?, validUntil? (SHARED required, until > from), downKbps?, upKbps?, maxDevices?, note? ≤ 80 }` → created codes; `GET /api/wifi/codes?status=active|used|expired|revoked&q=` (each with `devicesOnline`); `POST /api/wifi/codes/:id/revoke`; `POST /api/wifi/codes/:id/extend` body `{ minutes }` (SHARED: moves `validUntil`; GUEST: moves `firstUsedAt` forward, and active sessions' `expiresAt`).
- `guests.manage` or `network.manage`: `GET /api/wifi/sessions?active=1` (mac, ip, method, plan name, code, rates, startedAt, expiresAt, bytes), `POST /api/wifi/sessions/:id/disconnect` (ends `DISCONNECTED`), `PATCH /api/wifi/sessions/:id` `{ downKbps, upKbps }`, `GET /api/wifi/usage?from=YYYY-MM-DD&to=YYYY-MM-DD` → `{ days: [{day, bytesDown, bytesUp, devices}], codes: [{codeId, code, bytesDown, bytesUp}], topDevices: [{mac, bytesDown, bytesUp}] }` (range ≤ 90 days). BigInt serialized as numbers.
- Every mutating route calls `app.reconciler.kick()`.
- Site config `hotspot` fields: `hotelName?, networkName? ≤ 32 (the Wi-Fi name printed on code cards), logoAssetId?, backgroundAssetId?, brandColor? (#rrggbb), font? ("system"|"serif"|"rounded"|"mono"), welcomeText? ≤ 300, termsText? ≤ 5000, termsButton? ≤ 40, codeButton? ≤ 40, methodTerms? boolean, methodCode? boolean` plus the existing `portalTitle`, `welcomeText`.

- [ ] **Step 1: Failing tests:** each route's permission (Front desk: codes yes, plans 403; IT technician: plans yes, codes 403, sessions yes; Content editor: sessions 403); validation errors (SHARED without `validUntil` → 400, count 201 → 400, asset 3 MB → 400 or 413, wrong mime → 400); revoke then reconcile ends sessions; extend GUEST moves active session expiry; making plan B free un-frees plan A; usage response shape from seeded rows; `kick` called on mutations.
- [ ] **Step 2: Run** `npx vitest run test/wifi-routes.test.ts test/auth.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit -p .` — Expected: PASS (whole suite, including route-permissions).

### Task 9: Guest portal page

**Files:**
- Create: `tv-landing/src/views/PortalView.tsx`, `tv-landing/src/views/portal.css`
- Modify: `tv-landing/src/App.tsx` (`view === "portal"` renders `PortalView` before any TV logic)

**Behaviour:**
- Loads `/api/portal/config` and `/api/portal/status`. Online → "You're online" with plan name and time left (`Online until 14:30 tomorrow`), no other actions.
- Offline → hotel logo, welcome text, the enabled methods: code field (`inputmode="text"`, `autocapitalize="characters"`, label "Access code") with button `codeButton` (default "Connect"); "Accept the terms and connect" button (`termsButton`) with a link that opens the terms text in a dialog. Errors appear under the field (`role="alert"`). Loading state on buttons.
- Theme: brand colour as `--brand` (text on it auto-switches to dark when contrast < 4.5:1), background image with a scrim, font family from `font` (bundled CSS stacks only, no web fonts).
- Preview mode: `?view=portal&preview=1` listens for `postMessage({type:"portal-preview", config})` from the console's origin and renders that config in the offline state; sign-in buttons disabled.
- Works at 320 px wide; touch targets ≥ 44 px.

- [ ] **Step 1:** `cd tv-landing && npx tsc --noEmit -p . && npx vite build` — Expected: PASS before changes (baseline).
- [ ] **Step 2: Implement** the view.
- [ ] **Step 3: Run** the same — Expected: PASS. Check in the browser pane at `http://localhost:5173/?view=portal` against the dev stack (Task 10 starts `portal-service` in dry-run mode).

### Task 10: Console screens, docs and end-to-end check

**Files:**
- Create: `cms/app/components/wifi/CodesPanel.tsx`, `OnlinePanel.tsx`, `UsagePanel.tsx`, `PlansPanel.tsx`, `PortalDesignPanel.tsx`; `cms/app/hooks/useWifi.ts` (fetch helpers using the `api()` helper from `UsersPanel.tsx`; move `api()` to `cms/app/lib/api.ts` and import it from both)
- Modify: `cms/app/components/ManagementApp.tsx` (nav group "Guest Wi-Fi": Access codes `guests.manage`, Online devices and Usage shown when `can("guests.manage") || can("network.manage")` — add `perm` as `Permission | Permission[]` meaning any-of in `ConsoleShell`), `cms/app/components/ConfigApp.tsx` (group "Guest Wi-Fi": Plans, Portal design — `network.manage`), `cms/app/lib/permissions.ts` (`WORKSPACE_PERMISSIONS` so Front desk can open Operations — check it already can), `cms/app/globals.css` only if a needed style is missing
- Modify: `docs/RUNNING_AND_TESTING.md` (new "Guest Wi-Fi and captive portal" section: dev run with `PORTAL_DRY_RUN=1 PORTAL_SERVICE_TCP_PORT=4310`, backend `PORTAL_SERVICE_URL=http://host.docker.internal:4310`, how to test on the appliance, MAC-rotation note), `README.md` (one line in the services list)

**Screens:**
- Access codes: create form (kind, plan, count or dates, optional speed and device overrides, note); table (code in mono, plan, status, devices online, expires); row drawer with revoke / extend (1 h, 24 h, custom). After creating, a print view: one card per code (hotel name, `hotspot.networkName`, code large, "Valid for 24 hours from first use" or the date range), `window.print()`, print CSS 2 columns on A4.
- Online devices: auto-refresh 15 s; table MAC (mono), IP, plan, code, speed, data down/up (MB/GB), time left; drawer with disconnect (confirm) and speed override.
- Usage: range picker (7 / 30 / 90 days), one main chart of daily data (line, down accent, up neutral), then a compact table of top codes and top devices.
- Plans: table and drawer form; "Free plan (accept terms)" radio among plans.
- Portal design: form on the left (fields from Task 8), live phone frame on the right = `<iframe src="{tvLandingUrl}/?view=portal&preview=1">` fed by `postMessage` on every change; image upload → `POST /api/wifi/assets`; contrast warning when the brand colour fails 4.5:1 with white text; Save writes site config `hotspot`.

- [ ] **Step 1:** `cd cms && npx tsc --noEmit -p .` — Expected: PASS (baseline).
- [ ] **Step 2: Implement** the panels and nav, then `npx tsc --noEmit -p . && npx next build` — Expected: PASS.
- [ ] **Step 3: Whole-suite run:** `cd backend && npx vitest run`, `cd portal-service && npx vitest run`, `cd network-config-service && npx vitest run`, `cd device-manager && npx vitest run` — Expected: all PASS.
- [ ] **Step 4: Dev stack check:** start `portal-service` with `PORTAL_DRY_RUN=1 PORTAL_SERVICE_TCP_PORT=4310` in the background; `DEVICE_MANAGER_URL=http://host.docker.internal:4300 PORTAL_SERVICE_URL=http://host.docker.internal:4310 docker compose up -d --build backend cms tv-landing`; apply the migration. In the browser pane (user signs in): create a plan and mark it free; create 3 guest codes and open the print view; design the portal and watch the preview; open `http://localhost:5173/?view=portal`, sign in with a code → "You're online"; Online devices shows the session with the dry-run MAC; disconnect it; status goes offline. Expected: each step behaves as described.
- [ ] **Step 5: Appliance check:** build the image and run `os-image/qemu-test.sh` per the memory note (build ~48 min, test ~15 min, in the background). Expected: all checks including Task 4's pass. A real guest device behind `port2` (redirect pops up, sign-in, speed test at the plan rate) needs hardware or a second VM and is reported as not verified if not done.
