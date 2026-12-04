# PMS Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hotels pick and configure a PMS interface (Opera IFC/FIAS, Oracle OHIP, Webhook, Manual) in the console; check-ins, checkouts, changes and room moves update room guests, the TV welcome and room Wi-Fi.

**Architecture:** A new `pms-service` (like `portal-service`) owns PMS connections, turns them into normalized events and keeps them in a file outbox. The backend pulls events every 2 s, applies them with one tested function, and owns all data and settings. The webhook adapter lives in the backend.

**Tech Stack:** Node 22, TypeScript, Fastify 5, zod, vitest, Prisma 5 (Postgres), Next.js console, undici.

**Spec:** `docs/superpowers/specs/2026-12-04-pms-integration-design.md`

## Global Constraints

- Never clear a guest except on a checkout event, or a **complete** resync without them; `guestSource = MANUAL` guests are never cleared by resync.
- Applying the same event twice changes nothing the second time.
- No guest names in logs or in the `PmsEvent` table.
- Secrets (OHIP client secret, webhook token) are never returned by any API after saving; responses carry `clientSecretSet: boolean` / `webhookTokenSet: boolean`.
- Defaults: name format `{TITLE} {First} {LAST}`, welcome sentence `Welcome {Name}`, ignore leading zeros on, FIAS keep-alive 60 s, FIAS mode connect, charset UTF-8, OHIP poll 2 min, backend pull 2 s, outbox cap 10,000, event log 30 days, events page 500.
- Copy rules as elsewhere in the console: sentence case, no exclamation marks.
- Commands: Node at `/Users/subinbasnet/.nvm/versions/node/v24.22.3/bin`; git at `/usr/bin/git`; commit only when the user asks.

## Review Focus

1. FIAS link drops in the middle of a resync (`DS` without `DE`): no guest may be cleared.
2. Backend restarts after applying events but before `POST /ack`: re-delivered events must be no-ops.
3. PMS room "0101" vs hotel room "101", and a room the hotel never set up: matched / logged `UNKNOWN_ROOM`, never created.
4. Staff edit a PMS guest by hand, then a resync arrives without that room: the guest stays until a checkout for the room.
5. Names with accents over Windows-1252 FIAS links ("Müller") arrive intact.

---

### Task 1: pms-service scaffold, event types and outbox

**Files:**
- Create: `pms-service/package.json`, `tsconfig.json` (copy portal-service's, same deps plus none new), `src/types.ts`, `src/outbox.ts`, `test/outbox.test.ts`

**Interfaces:**
- Produces (`src/types.ts`):
  ```ts
  export type PmsGuest = { title: string | null; firstName: string | null; lastName: string; language: string | null; vip: string | null };
  export type PmsEventBody =
    | { type: "checkIn"; room: string; reservationId: string; guest: PmsGuest; arrival: string | null; departure: string | null }
    | { type: "checkOut"; room: string; reservationId: string }
    | { type: "guestChange"; room: string; reservationId: string; guest: PmsGuest }
    | { type: "roomMove"; fromRoom: string; toRoom: string; reservationId: string }
    | { type: "resyncStart" }
    | { type: "resyncEnd"; complete: boolean };
  export type PmsEvent = PmsEventBody & { seq: number; at: string };
  export type LinkState = "off" | "connecting" | "connected" | "error";
  export type PmsStatus = { adapter: AdapterType; state: LinkState; message: string | null; lastEventAt: string | null; lastResyncAt: string | null };
  export type AdapterType = "none" | "fias" | "ohip";
  export interface Adapter { start(): void; stop(): Promise<void>; status(): Omit<PmsStatus, "adapter">; resync(): void; }
  export type Emit = (e: PmsEventBody) => void;
  ```
- Produces (`src/outbox.ts`): `class Outbox { constructor(file: string, cap = 10_000); load(): Promise<void>; push(e: PmsEventBody): PmsEvent; after(seq: number, limit = 500): PmsEvent[]; ack(seq: number): Promise<void>; }` — `push` appends synchronously to the file (one JSON line) before returning; `ack` drops events `<= seq` and rewrites the file; sequence numbers keep increasing across restarts.

- [ ] **Step 1: Write the failing tests** in `test/outbox.test.ts`:
  - `"numbers events and returns them after a sequence"`: push 3 → `after(0).map(e=>e.seq)` equals `[1,2,3]`; `after(2)` has one event.
  - `"keeps unacknowledged events and the sequence across a restart"`: push 2, ack 1, new `Outbox` on the same file, `load()` → `after(0)` seqs `[2]`, next push gets seq `3`.
  - `"drops the oldest events past the cap"`: cap 3, push 5 → `after(0)` seqs `[3,4,5]`.
- [ ] **Step 2:** `cd pms-service && npm install && npm test` — Expected: FAIL, cannot find `../src/outbox.js`.
- [ ] **Step 3:** Implement `src/types.ts` and `src/outbox.ts` (JSON lines; `fs.appendFileSync` in `push`; `load` tolerates a missing file and a torn last line).
- [ ] **Step 4:** `npm test` — Expected: 3 passed.

### Task 2: FIAS codec

**Files:**
- Create: `pms-service/src/fias/codec.ts`, `test/fias-codec.test.ts`

**Interfaces:**
- Produces: `type FiasRecord = { type: string; fields: Record<string, string> }`; `encode(r: FiasRecord, charset: "utf-8" | "windows-1252"): Buffer` (STX `0x02` + `type|K1v1|K2v2|` + ETX `0x03`); `class FiasDecoder { constructor(charset); push(chunk: Buffer): FiasRecord[] }` (buffers partial frames, skips bytes outside STX…ETX); `fiasDate(yymmdd: string): string | null` → ISO date.
- Windows-1252 decode/encode via `TextDecoder("windows-1252")` and a small reverse table for encode (only Latin-1 range needed; others become `?`).

- [ ] **Step 1: Failing tests:**
  - `"round-trips a guest check-in"`: `encode({type:"GI",fields:{RN:"101",G#:"5521",GN:"Basnet",GF:"Subin",GT:"MR"}})` then decode → same record.
  - `"joins frames split across chunks and splits several in one chunk"`.
  - `"reads Windows-1252 names"`: bytes for `GN` = `M\xfcller` decode to `"Müller"`.
  - `"converts FIAS dates"`: `fiasDate("261204")` → `"2026-12-04"`; `fiasDate("")` → `null`.
- [ ] **Step 2:** `npm test` — Expected: FAIL (module missing).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` — Expected: all pass.

### Task 3: FIAS adapter

**Files:**
- Create: `pms-service/src/fias/adapter.ts`, `test/fake-ifc.ts`, `test/fias-adapter.test.ts`

**Interfaces:**
- Consumes: Task 1 `Adapter`, `Emit`; Task 2 codec.
- Produces: `type FiasConfig = { mode: "connect" | "listen"; host: string; port: number; keepAliveSec: number; charset: "utf-8" | "windows-1252" }`; `class FiasAdapter implements Adapter { constructor(cfg: FiasConfig, emit: Emit, opts?: { backoffMs?: [number, number] }) }`; `testFias(cfg: FiasConfig, timeoutMs: number): Promise<{ ok: boolean; message: string }>`.
- Behaviour (spec "Oracle Opera via IFC"): handshake `LD`, `LR` ×3 (`GI`,`GO`,`GC` with `RN G# GN GF GT GL GV GA GD`, `GC` adds `RO`), `LA`; `LA` every keep-alive; 3 missed → reconnect; after connect send `DR`; `DS` → resyncStart, `DE` → resyncEnd complete; link lost inside DS…DE → resyncEnd `{complete:false}`; `GC` with `RO` ≠ `RN` → roomMove; backoff 2 s → 60 s (overridable for tests).
- `test/fake-ifc.ts`: a TCP server helper that records received records, can send records, and can drop the socket.

- [ ] **Step 1: Failing tests** (fast keep-alive and backoff in tests):
  - `"sends the link description, record list and alive, then asks for a resync"`: fake receives `LD`, three `LR`, `LA`, `DR` in order; the `GC` `LR` field list contains `RO`.
  - `"turns a resync into a snapshot"`: fake sends `DS`, two `GI`, `DE` → emitted types `["resyncStart","checkIn","checkIn",{type:"resyncEnd",complete:true}]`; first checkIn has `room:"101"`, `guest.lastName:"Basnet"`, `guest.title:"MR"`.
  - `"marks a resync incomplete when the link drops before DE"`: `DS`, one `GI`, drop → last emitted `{type:"resyncEnd",complete:false}`; adapter reconnects and sends `DR` again.
  - `"maps GO, GC and room moves"`: `GO` → checkOut; `GC` with `RO` = `RN` → guestChange; `GC RN=205 RO=101` → `roomMove {fromRoom:"101",toRoom:"205"}`.
  - `"reconnects when IFC stops answering"`: fake stops sending `LA` → status goes `connecting` then `connected` again.
  - `"works in listen mode"`: fake connects to the adapter's port; same handshake.
  - `"testFias reports success and failure"`: ok against fake; `{ok:false}` with a message for a closed port.
- [ ] **Step 2:** `npm test` — Expected: FAIL.
- [ ] **Step 3:** Implement with `node:net`.
- [ ] **Step 4:** `npm test` — Expected: all pass.

### Task 4: OHIP adapter

**Files:**
- Create: `pms-service/src/ohip/adapter.ts`, `test/ohip-adapter.test.ts`

**Interfaces:**
- Produces: `type OhipConfig = { gatewayUrl: string; clientId: string; clientSecret: string; appKey: string; hotelId: string; pollSec: number }`; `class OhipAdapter implements Adapter { constructor(cfg, emit, opts?: { fetch?: typeof fetch; now?: () => number }) }`; `testOhip(cfg): Promise<{ok:boolean;message:string}>`.
- Behaviour: OAuth client-credentials token, reused until 60 s before expiry; each poll fetches all pages of in-house reservations and emits `resyncStart`, one `checkIn` per room, `resyncEnd{complete}` (complete only if every page loaded); 401 → refresh token once then error; errors set state `error` with message and emit nothing destructive. Exact endpoint paths come from Oracle's OHIP docs (left to builder); keep them in one `endpoints` object so they're easy to fix.

- [ ] **Step 1: Failing tests** (stubbed fetch):
  - `"polls in-house reservations into a complete snapshot"`: 2 pages → `resyncStart`, 3 `checkIn`, `resyncEnd{complete:true}`.
  - `"marks the snapshot incomplete when a page fails"`: page 2 → 500 → `resyncEnd{complete:false}`, state `error`.
  - `"reuses the token until it nearly expires"`: two polls → one token request; advance `now` past expiry-60 s → second token request.
  - `"testOhip reports a bad secret"`: token 401 → `{ ok:false, message: contains "client ID or secret" }`.
- [ ] **Step 2–4:** run, implement, pass.

### Task 5: pms-service API, process and deployment

**Files:**
- Create: `pms-service/src/app.ts`, `src/index.ts`, `test/app.test.ts`, `pms-service/Dockerfile` (like portal-service), `pms-service/deploy/pms-service.service`
- Modify: `docker-compose.yml` (service + socket dir, dev TCP like portal-service), `.github/workflows/checks.yml` (matrix entry `pms-service`: `npx tsc --noEmit -p . && npm test`)

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces HTTP API (spec "pms-service"): `PUT /config` body `{ adapter: "none" } | { adapter: "fias", fias: FiasConfig } | { adapter: "ohip", ohip: OhipConfig }` → 204, restarts the adapter only when config changed; `GET /status` → `PmsStatus`; `GET /events?after=n` → `{ events: PmsEvent[] }`; `POST /ack {seq}` → 204; `POST /test` (same body as `/config`) → `{ok,message}`; `POST /resync` → 202 (409 when adapter none).
- `buildApp({ outbox, makeAdapter })` where `makeAdapter(config, emit): Adapter` is injectable for tests.
- Env: `PMS_SERVICE_SOCKET_PATH` (default `/run/pms-service/pms.sock`), `PMS_SERVICE_TCP_PORT`, `PMS_SERVICE_TCP_HOST`, `PMS_STATE_DIR` (default `/var/lib/pms-service`).

- [ ] **Step 1: Failing tests** with a fake adapter:
  - `"applies config and reports status"`; `"returns events after a sequence and trims on ack"`; `"does not restart the adapter for an unchanged config"`; `"rejects an invalid config with 400"`; `"refuses resync with no adapter"`.
- [ ] **Step 2–4:** run, implement, pass.
- [ ] **Step 5:** `npx tsc --noEmit -p .` — Expected: no errors.

### Task 6: Backend data and name formatting

**Files:**
- Modify: `backend/prisma/schema.prisma` (Room: `guestTitle String?`, `guestFirstName String?`, `guestLastName String?`, `guestLanguage String?`, `guestVip String?`, `reservationId String?`, `guestDeparture DateTime?`, `guestSource String?`; new `model PmsEvent { id, at DateTime @default(now()), type String, room String?, reservationId String?, result String, note String?; @@index([at]) }`)
- Create: `backend/prisma/migrations/20261207120000_pms_integration/migration.sql`, `backend/src/pms/format.ts`, `backend/test/pms-format.test.ts`

**Interfaces:**
- Produces: `formatName(format: string, g: { title?: string|null; firstName?: string|null; lastName?: string|null }): string` — tokens `{TITLE} {Title} {title} {First} {FIRST} {LAST} {Last}`; missing parts and their extra spaces disappear. `welcomeSentence(sentence: string, name: string, hotel: string): string` — tokens `{Name}`, `{Hotel}`. `roomKey(room: string, ignoreZeros: boolean): string`.

- [ ] **Step 1: Failing tests:**
  - `formatName("{TITLE} {First} {LAST}", {title:"Mr",firstName:"subin",lastName:"Basnet"})` → `"MR Subin BASNET"`.
  - No title → `"Subin BASNET"` (no leading space). `{Title}` on `"MRS"` → `"Mrs"`.
  - `welcomeSentence("Welcome {Name}", "MR Subin BASNET", "Lumen")` → `"Welcome MR Subin BASNET"`; `"Welcome to {Hotel}, {Name}"` works.
  - `roomKey(" 0101 ", true)` → `"101"`; `roomKey("0101", false)` → `"0101"`; `roomKey("000", true)` → `"0"`.
- [ ] **Step 2–4:** run, implement, `npx prisma generate`, pass.

### Task 7: Applying PMS events

**Files:**
- Create: `backend/src/pms/apply.ts`, `backend/src/pms/store.ts`, `backend/test/pms-apply.test.ts`

**Interfaces:**
- Consumes: Task 6 helpers; `endRoomStay(app, room)` from `portal-routes.ts` (passed in as a hook).
- Produces (`store.ts`):
  ```ts
  export type RoomGuestRow = { roomNumber: string; reservationId: string | null; guestSource: "PMS" | "MANUAL" | null; guestLastName: string | null; guestDisplayName: string | null };
  export interface PmsStore {
    rooms(): Promise<RoomGuestRow[]>;
    setGuest(roomNumber: string, g: { guest: PmsGuest; reservationId: string; departure: Date | null; displayName: string }): Promise<void>; // guestSource = PMS
    clearGuest(roomNumber: string): Promise<void>;
    log(e: { type: string; room: string | null; reservationId: string | null; result: "APPLIED" | "IGNORED" | "UNKNOWN_ROOM" | "ERROR"; note?: string }): Promise<void>;
    lastSeq(): Promise<number>; saveSeq(seq: number): Promise<void>;
  }
  export class MemoryPmsStore implements PmsStore { rooms: Map<...>; events: ...[] }
  export class PrismaPmsStore implements PmsStore { constructor(db: PrismaClient) } // seq in SiteConfig id "pms-sync"
  ```
- Produces (`apply.ts`): `class PmsApplier { constructor(store: PmsStore, hooks: { endStay(room: string): Promise<void>; rotatePairing(room: string): Promise<void> }, settings: () => Promise<{ nameFormat: string; ignoreZeros: boolean }>); apply(e: PmsEventBody): Promise<void> }` — holds the resync snapshot between `resyncStart` and `resyncEnd`.
- Types `PmsGuest`/`PmsEventBody` are copied into `backend/src/pms/types.ts` (same shapes as Task 1; the two packages don't share code).

- [ ] **Step 1: Failing tests** (memory store, hooks counting calls):
  - `"checks a guest in with the hotel's name format"` → room 101 `guestDisplayName "MR Subin BASNET"`, `guestSource "PMS"`, log `APPLIED`.
  - `"matches PMS room 0101 to room 101"`; `"logs a room the hotel doesn't have and creates nothing"` → `UNKNOWN_ROOM`.
  - `"ignores the same check-in twice"` → second leaves state equal, `endStay` not called.
  - `"a new reservation in an occupied room ends the old stay first"` → `endStay("101")` once.
  - `"checks out only the matching reservation"` → wrong reservation: `IGNORED`, guest kept; right one: cleared, `endStay` and `rotatePairing` called.
  - `"a surname change ends the room's Wi-Fi stay"`; a first-name-only change doesn't.
  - `"moves a guest to the new room"` → 205 has guest, 101 cleared, `endStay("101")`.
  - `"a complete resync checks out PMS guests not in it, but keeps manual guests"`.
  - `"an incomplete resync clears nobody"`.
  - `"logs no guest names"` → no log entry's `note` contains `"Basnet"`.
- [ ] **Step 2–4:** run, implement, pass.

### Task 8: Backend sync, settings, webhook and routes

**Files:**
- Create: `backend/src/pms/client.ts`, `backend/src/pms/sync.ts`, `backend/src/pms/routes.ts`, `backend/test/pms-sync.test.ts`, `backend/test/pms-routes.test.ts`
- Modify: `backend/src/index.ts` (decorate `pmsClient`, `pmsSync`; start it after listen; register routes; `personalizedWelcome` from `welcomeSentence`; keep staff `PUT /api/rooms/:roomNumber/guest` setting `guestSource = "MANUAL"` and clearing PMS fields on checkout), `backend/src/portal-routes.ts` (room sign-in matches `guestLastName` when set, else `guestDisplayName`; `roomGuest` returns `lastName`), `backend/src/wifi-store.ts` (`roomGuest` adds `lastName`), `backend/test/route-permissions.test.ts`

**Interfaces:**
- Produces: `interface PmsClient { putConfig(c): Promise<void>; status(): Promise<PmsStatus>; events(after: number): Promise<PmsEvent[]>; ack(seq: number): Promise<void>; test(c): Promise<{ok:boolean;message:string}>; resync(): Promise<void> }`, `HttpPmsClient` (same shape as `HttpPortalClient`, env `PMS_SERVICE_SOCKET_PATH`, `PMS_SERVICE_URL`).
- `class PmsSync { constructor(client, applier, store, log); runOnce(): Promise<void>; start(everyMs = 2000): void; stop(): void; pushConfig(): Promise<void> }` — `runOnce`: events after `lastSeq`, apply each, `saveSeq` after each, then `ack(last)`; errors logged, never thrown. Once a day it deletes `PmsEvent` rows older than 30 days. `pushConfig` sends `{adapter:"none"}` for `manual` and `webhook` (those don't use pms-service); for OHIP it adds the stored secret.
- Settings (`SiteConfig` id `pms`): `{ adapter: "manual" | "fias" | "ohip" | "webhook"; fias?: FiasConfig; ohip?: Omit<OhipConfig,"clientSecret">; ohipSecret?: string; webhookTokenHash?: string; nameFormat; welcomeSentence; ignoreZeros }`.
- Routes (spec "Backend → Routes") plus `POST /api/pms/webhook` (bearer token, compared by SHA-256 hash with `timingSafeEqual`), `POST /api/pms/webhook/token` → `{ token }` once.

- [ ] **Step 1: Failing tests:**
  - sync: `"applies events in order, saves the sequence and acknowledges"`; `"after a crash before ack, re-delivered events change nothing"`; `"keeps going when pms-service is down"` (client throws → no throw, nothing cleared).
  - routes: `"GET config never returns the OHIP secret"` (`clientSecretSet:true`); `"PUT keeps the stored secret when the field is left out"`; `"webhook rejects a missing or wrong token"` (401) and `"applies a valid check-in"`; `"webhook rejects a bad body"` (400); `"test passes settings to pms-service without saving"`; `"guest-experience uses the welcome sentence"` → `"Welcome MR Subin BASNET"`.
  - `"the event log shows the name of a guest who is still in the room, and none after checkout"` (`GET /api/pms/events` joins the room's current guest when its `reservationId` matches; nothing is stored).
  - `"test uses the stored OHIP secret when the field is blank"`.
  - `"deletes event log rows older than 30 days"`.
  - route-permissions: add `GET /api/pms/config`, `PUT /api/pms/config`, `POST /api/pms/test`, `POST /api/pms/resync`, `POST /api/pms/webhook/token` → `config.manage`; `GET /api/pms/status`, `GET /api/pms/events` → `system.view`.
  - portal-routes: `"room sign-in matches the PMS surname"` (displayName `"MR Subin BASNET"`, lastName `"Basnet"`, input `"basnet"` → 200).
- [ ] **Step 2–4:** run, implement, `npm test` — Expected: all pass.

### Task 9: Console

**Files:**
- Create: `cms/app/components/pms/PmsPanel.tsx`, `cms/app/components/pms/types.ts`
- Modify: `cms/app/components/ManagementApp.tsx` (replace the placeholder under `pms-integration`; Overview badge uses `GET /api/pms/status`: connected → ok, manual → neutral "Manual", else not ok), `cms/app/RoomGuestEditor.tsx` (show "From PMS" / "Entered by staff")

**Interfaces:**
- Consumes: Task 8 routes via `api()` from `cms/app/lib/api.ts`.
- Panel: interface select (Manual, Oracle Opera (IFC/FIAS) and other FIAS PMSs, Oracle OHIP, Webhook, GuestCentric — disabled "Coming soon"); per-type fields; name format + welcome sentence with live example; Save; Test connection (inline result; listen mode shows "Waiting up to 30 seconds for IFC to connect…"); status card (state, message, last event, last resync, Resync now); webhook "Create token" (shown once with copy button); event log table (time, type, room, guest — shown only while that guest is still in the room — result, note; filter by room). Secret fields show "Saved — leave blank to keep".

- [ ] **Step 1:** Build the panel; `npx tsc --noEmit -p .` — Expected: no errors.
- [ ] **Step 2:** In the browser (signed in): choose FIAS against the fake IFC from Task 3 run as a script, Test connection → success; Save → status connected; event log shows the resync.

### Task 10: End-to-end check

- [ ] **Step 1:** Run `pms-service` in dev (TCP 4320) and a fake IFC script (`node pms-service/test/fake-ifc-cli.mjs` sending `DS`, `GI RN=101 GN=Basnet GF=Subin GT=MR`, `DE`); backend `PMS_SERVICE_URL=http://host.docker.internal:4320`.
- [ ] **Step 2:** Expected: within 5 s the TV at `?view=tv&room=101` shows "Welcome MR Subin BASNET"; room Wi-Fi sign-in with "basnet" works; fake sends `GO` → TV back to the hotel name, room Wi-Fi code revoked, pairing code changed.
- [ ] **Step 3:** Stop pms-service → TV keeps the guest; console status shows unreachable; restart → resync, no change.
- [ ] **Step 4:** Full suites: backend, pms-service, tv-landing, cms type-check all pass.
