# Staff Alerts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The appliance notices problems guests feel (dead channels, failovers, streaming down, encoder fault, quiet iPads, a TV drop, PMS down), keeps each as a stored alert with start/clear/acknowledgement, shows it on every console page, emails it, and reports it to the central fleet console.

**Architecture:** A pure engine (`alerts/engine.ts`) turns each 30 s check's conditions into open/refresh/clear/reopen actions with debouncing; `alerts/checks.ts` gathers conditions from the existing sources; `alerts/service.ts` runs the loop, applies actions to the new `Alert` table and drives `alerts/mailer.ts`. Routes expose the list, history, acknowledge and mail settings; the fleet report carries open alerts; the console reads them.

**Tech Stack:** Fastify + Prisma + Postgres + zod + vitest (backend), Next.js/React (cms), `nodemailer` (new, the only new dependency).

**Spec:** `docs/superpowers/specs/2026-12-14-staff-alerts-design.md`

## Global Constraints

- English only on screens and emails.
- One new table (`Alert`) and one migration; one new dependency (`nodemailer`).
- Check every 30 s; open after 2 consecutive readings, clear after 2 consecutive absent readings; `channel-*` readings count only when the probe's `checkedAt` changed; reopen (not create) if the same key returns within 10 minutes of clearing.
- A source that fails is *skipped*: its keys are neither counted present nor absent.
- Keys/severities exactly: `channel-down:<channelId>` critical, `channel-backup:<channelId>` warning, `probe-stale` warning, `encoder-fault` warning, `hls-down` critical, `ipads-quiet` warning, `tvs-dropped` critical, `pms-down` critical.
- Thresholds: iPad quiet 5 min; TV drop = ≥ 5 paired TVs and ≥ half of TVs seen in the previous 30 min stopped within the last 10 min; ack note ≤ 200 chars; keep cleared alerts 90 days; email threshold 0–60 min default 5; ≤ 10 recipients; critical reminder every 4 h; ≤ 20 emails/hour then one "More alerts — open the console" email; retry failed sends with back-off for up to 1 h; fleet `alerts` ≤ 200.
- Permissions: view `system.view`; acknowledge `devices.control`; mail settings `config.manage`.
- Mail settings in `SiteConfig` id `"alerts"`; the password is never returned by any API, never in the fleet report.
- Emails and the fleet report never contain multicast addresses, guest names or the password.

## Review Focus

1. The probe stops answering while channels are down → channel alerts stay open (skipped, not cleared) and `probe-stale` opens.
2. Backend restart with alerts open in the DB → they stay open and are cleared or kept by the next two checks; no duplicate rows, no fresh emails for already-emailed alerts.
3. 30 channels go down at once at 03:00 → one grouped email, not 30, and never more than 20 emails in the hour.
4. Mail server unreachable → checks keep running, the failure shows on the settings page, nothing crashes.
5. A FRONT_DESK user acknowledges; a CONTENT_EDITOR cannot see alerts; nobody can read the mail password back.

---

### Task 1: Alert table and the pure engine

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20261214160000_alerts/migration.sql`
- Create: `backend/src/alerts/engine.ts`
- Test: `backend/test/alerts-engine.test.ts`

**Interfaces:**
- Produces:
  - Prisma `model Alert { id String @id @default(cuid()); key String; kind String; severity String /* "critical"|"warning" */; title String; detail String; page String; openedAt DateTime; clearedAt DateTime?; reopenCount Int @default(0); ackAt DateTime?; ackBy String?; ackNote String?; emailedAt DateTime?; remindedAt DateTime?; resolvedEmailedAt DateTime?; @@index([clearedAt]); @@index([key, clearedAt]) }`
  - `type Severity = "critical" | "warning"`
  - `type Condition = { key: string; kind: string; severity: Severity; title: string; detail: string; page: string; reading?: string }` — `reading` is set for probe-based conditions (the probe `checkedAt`); a condition only counts as a new reading when it differs from the last counted one.
  - `type CheckResult = { conditions: Condition[]; skipped: string[] }` — `skipped` holds key prefixes (e.g. `"channel-"`, `"pms-down"`) whose source failed this check.
  - `type OpenAlert = { id: string; key: string; openedAt: Date; clearedAt: Date | null }`
  - `type Action = { type: "open"; condition: Condition; openedAt: Date } | { type: "refresh"; id: string; condition: Condition } | { type: "clear"; id: string; at: Date } | { type: "reopen"; id: string; condition: Condition }`
  - `class AlertEngine { step(result: CheckResult, alerts: OpenAlert[], now: Date): Action[] }` — `alerts` = all open alerts plus alerts cleared within the last 10 min (for reopen). Counters live in the instance; a fresh instance after restart starts counting from zero for already-open alerts.

- [ ] **Step 1: Write the failing tests** in `backend/test/alerts-engine.test.ts`:
  - `a condition opens on its second reading with openedAt from the first` — step at t0 and t0+30s with `channel-down:a` (readings "r1","r2") → no action at t0, `open` with `openedAt` t0 at t0+30s.
  - `a probe condition with an unchanged reading does not count twice` — readings "r1","r1" → no open; then "r2" → open.
  - `an open alert clears after two absent readings` — open alert `k`, two steps without it → `clear` on the second with `at` = second step time.
  - `a skipped prefix neither counts nor clears` — open `channel-down:a`, steps with `skipped: ["channel-"]` ×3 → no actions.
  - `a key returning within 10 minutes reopens the cleared alert` — cleared 9 min ago, present twice → `reopen` with that id; cleared 11 min ago → `open`.
  - `an open alert seen again is refreshed, not reopened` — open alert present → `refresh` each step (so titles/details update).
  - `after a restart an open alert with no present condition clears after two steps` — new engine, `alerts` has open `k`, two empty steps → `clear`.

- [ ] **Step 2: Run** `cd backend && npx vitest run test/alerts-engine.test.ts` — Expected: FAIL (module not found).

- [ ] **Step 3: Implement** the Prisma model, the migration SQL (written to match the model, in the style of the existing migrations), and `AlertEngine` in `engine.ts`. Keep per-key `{ present: number; absent: number; reading?: string; firstSeen?: Date }` in a `Map`.

- [ ] **Step 4: Run** `npx prisma generate && npx vitest run test/alerts-engine.test.ts && npx tsc --noEmit -p . 2>&1 | grep -v " 2\.ts"` — Expected: PASS, no type errors outside " 2" files.

- [ ] **Step 5: Commit** `git add backend/prisma/schema.prisma backend/prisma/migrations/20261214160000_alerts backend/src/alerts/engine.ts backend/test/alerts-engine.test.ts && git commit -m "Alerts: table and debouncing engine"`

### Task 2: Checks

**Files:**
- Create: `backend/src/alerts/checks.ts`
- Modify: `backend/src/pms/routes.ts` (extract the body of `GET /api/pms/status` into `export async function pmsStatus(app: FastifyInstance)`; the route calls it)
- Test: `backend/test/alerts-checks.test.ts`

**Interfaces:**
- Consumes: `Condition`, `CheckResult` (Task 1); `ChannelHealth.view()` and `probeStale()` (`iptv/health.ts`); `HlsClient.status()`; `getIptvSettings(db)`; `pmsStatus(app)`.
- Produces: `type CheckSources = { db: PrismaClient; health: Pick<ChannelHealth, "view" | "probeStale">; hlsStatus: () => Promise<{ encoderReason?: string } | null>; pms: () => Promise<{ state: string }>; now?: () => number }` and `async function runChecks(s: CheckSources): Promise<CheckResult>`.
- Constant: `export const ENCODER_FAULT = "The hardware encoder failed on a channel; using software until the service restarts."` (must equal iptv-hls's reason text; add a test in `iptv-hls/test` or a comment cross-reference so the two can't drift silently).

Rules (from the spec): active channels only; `channel-down` when primary is `unhealthy` and backup is missing or `unhealthy` (an `unchecked` source never alerts); `channel-backup` when `view().preferred === "backup"`; both carry `reading` = the deciding source's `checkedAt`; `probe-stale` from `probeStale()`, and while it is true every `channel-` key is skipped; `hls-down` only when `hlsStatus()` is null *and* (`getIptvSettings().phoneLiveTv` or any `TvClass.published.liveTv === "appliance-hls"`); `encoder-fault` when `encoderReason === ENCODER_FAULT`; `ipads-quiet` over `RoomTablet` with a token in active rooms whose `lastSeen` is older than 5 min (detail: `"<n> rooms: 101, 102 …"`, at most 10 rooms listed); `tvs-dropped` per the TV-drop rule over paired `RoomTv`; `pms-down` when `pms().state === "error"`. A throwing source adds its prefix to `skipped`. Titles: "Signal failure · <name>", "Using backup feed · <name>", "Channel checks are stale", "Hardware video encoder failed", "Live TV streaming is not answering", "iPads offline · <n> rooms", "Room TVs stopped checking in", "Property system link down". Pages: `iptv`, `iptv`, `network-iptv`, `network-iptv`, `network-iptv`, `room-tablets`, `room-tablets`, `pms-integration`. Details never contain source addresses.

- [ ] **Step 1: Write the failing tests:**
  - `a dead channel with a dead backup is critical; with a live backup it is a backup warning` (assert keys, severity, title, `reading`).
  - `inactive and unchecked channels never alert`.
  - `a stale probe skips channel keys` — `probeStale()` true → `skipped` contains `"channel-"` and a `probe-stale` condition is present.
  - `a throwing source is skipped, not cleared` — `pms` throws → `skipped` contains `"pms-down"`, no `pms-down` condition.
  - `hls-down only when appliance streaming is in use` — status null + no class/phone → none; + one published class with `liveTv: "appliance-hls"` → critical.
  - `encoder-fault only for the fault reason` — `"No video hardware found."` → none.
  - `quiet iPads are one alert listing rooms` — 3 tablets quiet 6 min, 1 seen 1 min ago → one `ipads-quiet`, detail `"3 rooms: 101, 102, 215"`; unpaired tablets and inactive rooms ignored.
  - `TVs switching off one by one do not alert; a sudden drop does` — 10 seen in the previous 30 min, 4 quiet within 10 min → none; 6 quiet → `tvs-dropped`; only 4 paired TVs all quiet → none.
  - `pms state error alerts; off and connected do not`.

- [ ] **Step 2: Run** `npx vitest run test/alerts-checks.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `runChecks` and extract `pmsStatus`. Existing `test/pms-routes.test.ts` must stay green.
- [ ] **Step 4: Run** `npx vitest run test/alerts-checks.test.ts test/pms-routes.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** (stage the files above by path) `git commit -m "Alerts: checks for Live TV, iPads, room TVs and the property system"`.

### Task 3: Service loop and alert routes

**Files:**
- Create: `backend/src/alerts/service.ts`, `backend/src/alerts/routes.ts`
- Modify: `backend/src/index.ts` (start the service after `hlsClient` is created)
- Test: `backend/test/alerts-routes.test.ts`, extend `backend/test/route-permissions.test.ts`

**Interfaces:**
- Consumes: Task 1 engine, Task 2 `runChecks`.
- Produces:
  - `class AlertService { constructor(db: PrismaClient, sources: CheckSources, opts?: { intervalMs?: number; afterTick?: () => Promise<void> }); start(): void; stop(): void; tick(now?: Date): Promise<void> }` — `tick` loads open + recently cleared alerts, runs checks, applies actions in one transaction, deletes cleared alerts older than 90 days (at most once an hour), then awaits `afterTick` (the mailer in Task 4; its errors are caught). A failing tick is logged and the next tick runs. The timer is `unref()`ed.
  - `type AlertView = { id: string; kind: string; severity: Severity; title: string; detail: string; page: string; openedAt: string; clearedAt: string | null; ack: { at: string; by: string; note: string | null } | null }`
  - `GET /api/alerts` (`system.view`) → `{ open: AlertView[]; unacknowledged: number; critical: boolean }`, open sorted critical first then oldest first; `critical` = any unacknowledged critical.
  - `GET /api/alerts/history?state=open|cleared&severity=&kind=&before=<iso>` (`system.view`) → `{ alerts: AlertView[] }`, newest first, 100 per page.
  - `POST /api/alerts/:id/acknowledge` body `{ note?: string }` (`devices.control`) → 200 `AlertView`; 404 unknown; 409 already cleared or already acknowledged; note trimmed, ≤ 200 chars else 400 "Keep the note to 200 characters". The existing `registerAudit` hook records the request.
  - `registerAlertRoutes(app: FastifyInstance, db: PrismaClient)`.

- [ ] **Step 1: Write the failing tests:** `tick opens, refreshes and clears rows` (fake sources and an in-memory fake of `db.alert`), `a failing check does not stop the next tick`, `cleared alerts older than 90 days are deleted`, `a restart does not duplicate an open alert` (new service, existing open row, condition present → refresh, no create), `GET /api/alerts sorts critical first and counts unacknowledged`, `acknowledge records who and the note; a cleared alert gives 409; a 201-character note gives 400`, and route-permissions rows: FRONT_DESK may acknowledge, VIEWER may view but not acknowledge, CONTENT_EDITOR gets 403 on view.
- [ ] **Step 2: Run** `npx vitest run test/alerts-routes.test.ts test/route-permissions.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** service, routes and wiring in `index.ts`: `new AlertService(prisma, { db: prisma, health: iptvHealth, hlsStatus: () => hlsClient.status(), pms: () => pmsStatus(app) }).start()`.
- [ ] **Step 4: Run** the full backend suite `npx vitest run` — Expected: PASS (the known flaky `iptv-playback` "1024 TVs a minute" may need one re-run).
- [ ] **Step 5: Commit** `git commit -m "Alerts: 30-second check loop, alert list, history and acknowledgement"`.

### Task 4: Mail settings and emails

**Files:**
- Create: `backend/src/alerts/mail-settings.ts`, `backend/src/alerts/mailer.ts`
- Modify: `backend/src/index.ts` (pass the mailer as `afterTick`), `backend/package.json` and lockfile (+ `nodemailer`, + `@types/nodemailer` dev)
- Test: `backend/test/alerts-mail.test.ts`

**Interfaces:**
- Produces:
  - `type MailSettings = { hotelName: string; consoleUrl: string; host: string; port: number; security: "starttls" | "tls" | "none"; user: string; password: string; from: string; recipients: string[]; thresholdMinutes: number; warnings: boolean }` stored in `SiteConfig` id `"alerts"`; defaults: empty strings, port 587, starttls, recipients `[]`, threshold 5, warnings true.
  - `GET /api/admin/alerts/mail` (`config.manage`) → settings without `password`, plus `passwordSet: boolean` and `lastError: { at: string; message: string } | null`.
  - `PUT /api/admin/alerts/mail` (`config.manage`) partial body; `password: ""` keeps the stored one, `password: null` clears it; messages: "Enter up to 10 email addresses", "Enter a number of minutes from 0 to 60", "Enter a port from 1 to 65535", "Enter the console address starting with https:// or http://".
  - `POST /api/admin/alerts/mail/test` (`config.manage`) → 200 `{ ok: true }` or 502 `{ message }` with the server's reason.
  - `class AlertMailer { constructor(db: PrismaClient, send?: (s: MailSettings, msg: { to: string[]; subject: string; text: string; html: string }) => Promise<void>, now?: () => number); afterTick(): Promise<void> }` — email is off until `hotelName`, `host` and ≥ 1 recipient are set.
- Rules: email unacknowledged open alerts with `openedAt` ≤ now − threshold and `emailedAt` null (warnings only if `warnings`), all due in one email, then set `emailedAt`; a "Resolved" email for cleared alerts with `emailedAt` set and `resolvedEmailedAt` null; a reminder for unacknowledged open critical alerts every 4 h (`remindedAt`); count emails in a rolling hour — the 21st is replaced by one "More alerts — open the console" email, then nothing until the hour passes (due alerts wait, they are not dropped); a failed send leaves rows unmarked, records `lastError`, and retries after 1, 2, 4 … min; after 1 h of failures for an alert, mark it so it isn't retried forever. Subject: `[<hotelName>] <title>` (one alert) or `[<hotelName>] <n> alerts`; body lists title, detail, "since HH:MM (n min)" and `consoleUrl`.

- [ ] **Step 1: Write the failing tests:** `nothing is sent until hotel name, server and a recipient are set`; `alerts past the threshold go out in one email and are marked`; `acknowledged alerts and (when warnings off) warnings are not emailed`; `a resolved email follows an emailed alert's clear`; `critical reminder after 4 hours, none for warnings`; `the 21st email in an hour becomes one "More alerts" email`; `a failing send records lastError, retries with back-off, never throws`; `GET never returns the password; PUT "" keeps it; PUT null clears it`; `the test email returns the server's error message on failure`.
- [ ] **Step 2: Run** `npx vitest run test/alerts-mail.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** with `nodemailer.createTransport({ host, port, secure: security === "tls", requireTLS: security === "starttls", ignoreTLS: security === "none", auth: user ? { user, pass: password } : undefined, connectionTimeout: 10_000 })`.
- [ ] **Step 4: Run** `npx vitest run` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Alerts: mail settings, test email, grouped alert, resolved and reminder emails"`.

### Task 5: Fleet

**Files:**
- Modify: `backend/src/fleet/report.ts`, `backend/src/fleet/reporter.ts`, `cms/app/fleet/Dashboard.tsx`
- Test: `backend/test/fleet.test.ts`

**Interfaces:**
- Produces: report field `alerts: z.array(z.object({ kind: z.string().max(40), severity: z.enum(["critical","warning"]), title: z.string().max(200), since: z.string().datetime(), acknowledged: z.boolean() }).strict()).max(200).optional()`; `inventory()` copies it into `inventory.alerts` (default `[]`), returns `alerts: number` and `critical: number`, and `issues` is also true when `critical > 0`.

- [ ] **Step 1: Write the failing tests** in `fleet.test.ts`: `a report with alerts is accepted and stored in the inventory`, `an open critical alert sets issues`, `a report without alerts is still accepted`, `201 alerts are rejected`.
- [ ] **Step 2: Run** `npx vitest run test/fleet.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**: the reporter adds open alerts (newest 200); the Dashboard shows per hotel "N alerts" (red when critical > 0) and, on the hotel's detail, the list with title, since and "Acknowledged".
- [ ] **Step 4: Run** `npx vitest run` and `cd ../cms && npx tsc --noEmit 2>&1 | grep -v " 2\.tsx\?"` — Expected: PASS / clean.
- [ ] **Step 5: Commit** `git commit -m "Fleet: appliances report open alerts; hotels with a critical alert need attention"`.

### Task 6: Console

**Files:**
- Modify: `cms/app/components/ConsoleShell.tsx` (poll + badge), `cms/app/components/ManagementOverview.tsx` (server alerts in "Needs attention"), `cms/app/components/ManagementApp.tsx` (nav item + page)
- Create: `cms/app/components/alerts/AlertsPanel.tsx` (history + mail settings)
- Modify: `docs/RUNNING_AND_TESTING.md` (a short "Staff alerts" section: what is checked, how to set up email, how to test)

**Interfaces:**
- Consumes: Task 3 and Task 4 routes.
- Produces: nav item `{ id: "alerts", label: "Alerts", icon: "bell", perm: "system.view" }` in the "System" group, badge = `unacknowledged` (critical style when `critical`); home list items from `GET /api/alerts` with "since 02:14 · 22 min", "Acknowledged by <name>" and an "Acknowledge" button (only with `devices.control`) that asks for an optional note; open guest requests stay in the list; the browser-side PMS, lineup, stale and signal/backup rules are removed ("System check failed" stays, it is about the console reaching the backend). AlertsPanel: filters (Open / Cleared, severity, kind), duration column, "Load more"; an "Email" section only with `config.manage` (fields per Task 4, password field shows "Saved"/"Not set", "Send test email" with the result, last error line).

- [ ] **Step 1: Implement** the components; the poll in ConsoleShell runs for `system.view` users (wake-ups still only for `guests.manage`); hidden-tab pause kept.
- [ ] **Step 2: Run** `cd cms && npx tsc --noEmit 2>&1 | grep -v " 2\.tsx\?"` and `npx next build` — Expected: clean / build OK.
- [ ] **Step 3: Check in a browser** if a console login is available; otherwise say so in the report.
- [ ] **Step 4: Commit** `git commit -m "Console: alert badge, Needs attention from the appliance, alert history and email settings"`.
