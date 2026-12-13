# Guest Services on the Room TV Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Guests use the room TV remote to send requests, set wake-up calls, answer a stay survey and read messages from the hotel; staff run it all from the console.

**Architecture:** Each room TV pairs once with a console-issued 6-digit code and then sends a private token on every guest-service call (the iPad enrollment pattern from `backend/src/tablets.ts`). One `GET /api/tv/room` call gives the TV its whole room state, polled every 20 s; one `POST /api/tv/room/actions` endpoint takes guest commands. A room-level `Room.stayId` rotates in the database whenever the guest changes, and the existing reset trigger clears requests, messages and the wake-up call with it.

**Tech Stack:** Fastify 5 + Prisma + PostgreSQL (backend), Next.js 14 (console `cms/`), React + Vite (TV app `tv-landing/`), vitest everywhere.

**Spec:** `docs/superpowers/specs/2026-12-13-guest-services-tv-design.md`

## Global Constraints

- Guest screens are English only.
- Pairing codes: 6 digits, valid 10 minutes, single use; token = 32 random bytes hex, stored only as its sha256 hash.
- TV token travels in the request header `X-Room-Tv`, kept by the TV in `localStorage` key `roomTvToken`.
- Every `/api/tv/pair` and `/api/tv/room*` route refuses guest Wi-Fi (`fromGuestWifi(req.ip)` → 403 "Use the hotel TV network.").
- Permissions: `tablets.manage` pairs/removes TVs; `guests.manage` for requests, messages, wake-up calls; `content.manage` for request options and the survey.
- Wake-up times: later than now and within 26 hours. Snooze = 10 minutes. "Missed" = not answered 5 minutes after it rang (`snoozedUntil ?? at`).
- A room may hold at most 10 open requests; one guest request per room every 10 s (the iPad keeps its own limiter).
- Message title ≤ 60 chars, body ≤ 500 chars, plain text.
- Survey: 1–5 questions, each ≤ 120 chars; answers are integers 1–5, one per question; one response per survey per stay; results never show room numbers or names.
- Exact guest copy:
  - Unpaired: "This TV isn't set up for guest services yet. The front desk can set it up."
  - Vacant room: "Guest services open when you check in."
  - Request confirm: "Send “{title}” to the front desk?" with buttons "Send" and "Back"; states "Sent" and "Done".
  - Message overlay button: "OK".
  - Alarm: heading "Good morning", buttons "I'm up" and "Snooze 10 min".
  - Wake-up note: "Leave the TV on so it can ring. If you don't answer, the front desk is told."
  - Survey entry: "Tell us about your stay"; after answering: "Thank you for your feedback."
- Exact console copy: missed wake-up "Not answered — call the room"; menu entries "Room devices", "Wake-up calls", "Guest requests", "Guest survey".
- Ruling (deviation from spec): cancelling a request deletes it, as the iPad already does (the database allows one open request per room and title); no `cancelledAt`.

## Review Focus

1. A guest change mid-stay (checkout, new check-in, PMS surname change): the new guest must not see the old guest's messages, requests or wake-up call, may answer the survey again, and an action posted with the old `stay` is refused (403 "This stay has ended."). → Task 1 trigger check, Task 3 test.
2. A TV removed in the console: its next call answers 401 and the TV returns to the unpaired screen instead of showing stale room data. → Task 2 test, Task 7 test.
3. The TV clock is wrong by minutes: the alarm must ring at the server's time, using the offset between the response's `now` and the TV clock. → Task 7 test.
4. The guest wakes up on the iPad, not the TV: clearing or answering the call during its ring window counts as answered, so the console does not flag it missed. → Task 3 test.
5. "Message all occupied rooms" when none are occupied answers 409 "No occupied rooms." and sends nothing. → Task 4 test.

---

### Task 1: Database — stay id, TV pairing, requests, messages, wake-up calls, survey

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20261213200000_guest_services/migration.sql`
- Create: `backend/scripts/check-guest-services-sql.sh` (dev script against a throwaway Postgres)

**Interfaces:**
- Produces (Prisma models used by every later task):
  - `Room.stayId String @default(dbgenerated("gen_random_uuid()::text"))`
  - `RoomTv { id cuid, roomId → Room cascade, label String, codeHash String? @unique, codeUntil DateTime?, tokenHash String? @unique, pairedAt DateTime?, lastSeen DateTime?, createdAt }`
  - `RequestOption { id cuid, title String @unique, sortOrder Int @default(0), isActive Boolean @default(true) }`, seeded with "Housekeeping", "Fresh towels", "Water", "Front desk", "Dining assistance", "Concierge" (sortOrder 0–5)
  - `RoomRequest.source String @default("ipad")` (values "tv" | "ipad")
  - `RoomMessage { id cuid, roomId → Room cascade, title String, body String, sentBy String, sentAt DateTime @default(now()), readAt DateTime? }` with `@@index([roomId, sentAt])`
  - `WakeUpCall { roomId String @id → Room cascade, at DateTime, setBy String, snoozedUntil DateTime?, answeredAt DateTime?, handledAt DateTime? }`
  - `Survey { id cuid, title String, questions Json, isActive Boolean @default(false), createdAt }`; `SurveyResponse { id cuid, surveyId → Survey cascade, stayKey String, answers Json, createdAt }` with `@@unique([surveyId, stayKey])`
  - `RoomTablet.wakeAt` is removed; existing future values are copied into `WakeUpCall` (setBy "ipad") first.
- Trigger behaviour: a `BEFORE UPDATE` trigger on `Room` sets `NEW."stayId" := gen_random_uuid()::text` under the same `WHEN` condition as `room_tablet_stay` (migration `20261212163000_room_tablets`); `reset_room_tablet()` is replaced so it also deletes the room's `RoomMessage` and `WakeUpCall` rows and no longer sets `wakeAt`.

- [ ] **Step 1: Write the check script** `backend/scripts/check-guest-services-sql.sh`: starts `postgres:16` in Docker on a free port, runs `npx prisma migrate deploy` against it, inserts a room with a message, a wake-up call, an open request and a tablet, then updates `guestLastName` and asserts with `psql`: `stayId` changed; `RoomMessage`, `WakeUpCall`, `RoomRequest` counts are 0 for the room; the tablet `stay` changed. Prints `GUEST-SERVICES SQL OK`; removes its container on exit.
- [ ] **Step 2: Run it before the migration exists.** Expected: FAIL (column `stayId` does not exist).
- [ ] **Step 3: Write the schema changes and the migration.**
- [ ] **Step 4: Run** `cd backend && npx prisma validate && npx prisma generate && bash scripts/check-guest-services-sql.sh`. Expected: `GUEST-SERVICES SQL OK`. Then make the minimal compile fix in `backend/src/tablets.ts` (alarm reads/writes `WakeUpCall`, ops list returns the call's `at` as `wakeAt`) so `npx tsc --noEmit` and `npx vitest run` pass.
- [ ] **Step 5: Commit** `Guest services: database for TV pairing, requests, messages, wake-up calls and survey`.

### Task 2: Backend — TV pairing

**Files:**
- Create: `backend/src/guest-services/pairing.ts`, `backend/src/guest-services/token.ts`
- Modify: `backend/src/index.ts` (register), `backend/src/tablets.ts` (`GET /api/ops/tablets` adds each room's `tvs` and `wakeUp`)
- Test: `backend/test/guest-tv-pairing.test.ts`

**Interfaces:**
- Produces:
  - `token.ts`: `hashToken(secret: string): string`; `roomTvFor(db: PrismaClient, req: FastifyRequest): Promise<{ tv: RoomTv; room: Room } | null>` — reads `X-Room-Tv` (64 hex), looks up `tokenHash`, refreshes `lastSeen` at most once a minute; null when missing, unknown or the room is inactive.
  - `registerTvPairing(app, db)`:
    - `POST /api/ops/rooms/:room/tvs` body `{ label: string(1..40) }` (`tablets.manage`) → `{ id, code, codeUntil }`; 404 "Room unavailable." for an inactive/unknown room; deletes that room's expired never-paired rows first.
    - `DELETE /api/ops/room-tvs/:id` (`tablets.manage`) → 204, idempotent.
    - `POST /api/tv/pair` body `{ code: /^[0-9]{6}$/ }` → `{ token, room, label }`; wrong/used/expired → 400 "The setup code is invalid, used or expired." counted by `AttemptLimiter(12, 60_000)` per IP (429 "Try again in a minute."); guest Wi-Fi → 403.
  - `GET /api/ops/tablets` rows gain `tvs: { id, label, pairedAt, lastSeen, pending: boolean }[]` and `wakeUp: { at, setBy, snoozedUntil, answeredAt } | null`.

- [ ] **Step 1: Write failing tests** in the mock-db style of `backend/test/tablets.test.ts`: the code is 6 digits and only its hash is stored; pairing returns a 64-hex token and clears `codeHash`; the same code again → 400; 13 wrong codes from one IP → 429; guest Wi-Fi IP → 403; `roomTvFor` returns null once the TV is deleted (Review Focus 2); `tablets.manage` required.
- [ ] **Step 2: Run** `cd backend && npx vitest run test/guest-tv-pairing.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `token.ts` and `pairing.ts`; register in `index.ts`; extend the ops tablets list.
- [ ] **Step 4: Run** the file, then `npx vitest run` and `npx tsc --noEmit`. Expected: pass.
- [ ] **Step 5: Commit** `Guest services: pair a room TV with a one-time code`.

### Task 3: Backend — room state and guest actions; iPad on the shared models

**Files:**
- Create: `backend/src/guest-services/room-state.ts`, `backend/src/guest-services/wake.ts`, `backend/src/guest-services/occupied.ts` (move `occupied` out of `tablets.ts`)
- Modify: `backend/src/tablets.ts` (request title must match an active `RequestOption`, saved with `source: "ipad"`; alarm via `setWake`; `/api/tablet` adds `requestOptions: string[]` and keeps `wakeAt`), `backend/src/index.ts`
- Test: `backend/test/guest-room-state.test.ts`, `backend/test/guest-wake.test.ts`, update `backend/test/tablets.test.ts`

**Interfaces:**
- Consumes: `roomTvFor` (Task 2); models (Task 1).
- Produces:
  - `wake.ts`: `wakeState(call: WakeUpCall | null, now: Date): "none" | "upcoming" | "ringing" | "answered" | "missed"` — ringing from `snoozedUntil ?? at` until answered; missed when unanswered 5 min after it rang. `validWakeTime(at: Date, now: Date): boolean`. `setWake(tx, roomId: string, at: Date | null, setBy: "tv" | "ipad" | "staff", now: Date): Promise<void>` — a clear or new time arriving while the call is ringing or missed sets `answeredAt` (then stores the new time, if any) instead of silently deleting (Review Focus 4); otherwise upserts or deletes. `snooze(tx, roomId, now)` sets `snoozedUntil = now + 10 min`; `answer(tx, roomId, now)` sets `answeredAt`.
  - `GET /api/tv/room` (header `X-Room-Tv`) → `{ room, now, occupied, stay, options: {id,title}[], requests: {id,title,createdAt,doneAt,source}[], messages: {id,title,body,sentAt}[], wakeUp: {at,snoozedUntil,answeredAt,state}|null, survey: {id,title,questions:string[]}|null }`. Vacant: `occupied:false`, `stay:null`, empty lists, `wakeUp:null`, `survey:null`. 401 "Set up this TV." without a valid token. `stay` = `Room.stayId`. Unread messages only; requests from the last 24 h; `survey` only when one is active and this stay hasn't answered.
  - `POST /api/tv/room/actions` body `{ stay, command }`, command one of `{type:"request",optionId}`, `{type:"cancel",id}`, `{type:"read",id}`, `{type:"wake",at:string|null}`, `{type:"snooze"}`, `{type:"answer"}`, `{type:"survey",surveyId,answers:number[]}` → `{ ok: true }`. Locks the room row (`SELECT … FOR UPDATE`) and compares `stay` with `Room.stayId` inside the transaction: mismatch → 403 "This stay has ended."; vacant → 403 "Guest services open when you check in."; 11th open request → 409 "Too many open requests."; second request within 10 s → 429 "Please wait before trying again."; bad wake time → 400 "Choose a time within the next day."; survey already answered this stay → 409 "Already answered."; wrong answer count or values → 400. Created requests have `source: "tv"`.
  - Survey `stayKey` = sha256 of `surveyId + ":" + room.stayId`.

- [ ] **Step 1: Write failing tests:** `wakeState` table (upcoming; ringing at `at`; snoozed back to upcoming; missed at +5 min; answered); room state for a paired TV, a vacant room and an unknown token; each action's success and each error listed above; an old `stay` refused after `stayId` changes (Review Focus 1); clearing a ringing call sets `answeredAt` (Review Focus 4); iPad request with an inactive title → 400, with an active one → created with `source:"ipad"`; iPad `alarm` goes through `setWake`.
- [ ] **Step 2: Run** `cd backend && npx vitest run test/guest-room-state.test.ts test/guest-wake.test.ts test/tablets.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** those files, then `npx vitest run` and `npx tsc --noEmit`. Expected: pass.
- [ ] **Step 5: Commit** `Guest services: TV room state and guest actions; iPad uses the shared request list and wake-up calls`.

### Task 4: Backend — staff routes for request options, messages, wake-up calls and the survey

**Files:**
- Create: `backend/src/guest-services/staff-routes.ts`
- Modify: `backend/src/index.ts`
- Test: `backend/test/guest-staff-routes.test.ts`

**Interfaces:**
- Consumes: `wakeState`, `validWakeTime`, `setWake` (Task 3); `occupied` (Task 3); the audit helper other ops routes use (`backend/src/audit.ts`).
- Produces (all `Cache-Control: no-store`):
  - Request options (`content.manage`): `GET /api/ops/request-options` → `{id,title,sortOrder,isActive}[]`; `POST` `{title (1..60)}` → created, 409 "That request already exists." on a duplicate; `PUT /api/ops/request-options/:id` `{title?,sortOrder?,isActive?}`; `DELETE /api/ops/request-options/:id` → 204.
  - Messages (`guests.manage`, audited): `POST /api/ops/rooms/:room/messages` `{title,body}` → the message; vacant/unknown room → 404 "Room unavailable."; `POST /api/ops/messages/occupied` `{title,body}` → `{ sent: n }` or 409 "No occupied rooms." (Review Focus 5); `GET /api/ops/rooms/:room/messages` → last 20 with `readAt`.
  - Wake-up calls (`guests.manage`): `GET /api/ops/wake-ups` → `{ upcoming: Row[], missed: Row[] }` with `Row = { room, at, setBy, snoozedUntil, state }` (missed excludes handled); `PUT /api/ops/rooms/:room/wake-up` `{ at: string | null }` (setBy "staff"); `POST /api/ops/rooms/:room/wake-up/handled` → 204.
  - Survey (`content.manage`): `GET /api/ops/survey` → `{ survey: {id,title,questions,isActive}|null, results: { responses: number, averages: (number|null)[] } }` over the last 30 days, no room data; `PUT /api/ops/survey` `{title, questions, isActive}` — questions that differ from the current survey's create a new `Survey` row (old one deactivated) so results never mix.

- [ ] **Step 1: Write failing tests** for each route's success, validation (title 61 chars → 400, body 501 → 400, 6 questions → 400), permission (403 without it), the 409 for no occupied rooms, and the survey results containing exactly `responses` and `averages`.
- [ ] **Step 2: Run** `cd backend && npx vitest run test/guest-staff-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**; add the new routes to `backend/test/route-permissions.test.ts` if it enumerates ops routes.
- [ ] **Step 4: Run** full `npx vitest run` and `npx tsc --noEmit`. Expected: pass.
- [ ] **Step 5: Commit** `Guest services: console routes for request options, room messages, wake-up calls and the survey`.

### Task 5: Console — Room devices, wake-up calls, messages

**Files:**
- Modify: `cms/app/components/RoomTablets.tsx` (per room TVs: "Pair a TV" with a label, the code and its expiry, last seen, "Remove"), `cms/app/components/ManagementApp.tsx` and `cms/app/components/AdminApp.tsx` (entry renamed "Room devices"; new "Wake-up calls" under Hotel with `guests.manage`), the Guests and rooms panel (the `guest-list` entry) for "Message room" and "Message all occupied rooms"
- Create: `cms/app/components/guest/WakeUpCallsPanel.tsx`, `cms/app/components/guest/MessageDialog.tsx`

**Interfaces:**
- Consumes: Task 2 and Task 4 routes through `api()` in `cms/app/lib/api.ts`; the panels' existing `can()` permission pattern.

- [ ] **Step 1: Build.** Wake-up calls: missed first, each labelled "Not answered — call the room" with a "Handled" button; then upcoming; a form to set or clear a room's call; refresh every 30 s. Message dialog: title (60) and body (500) with counters; server errors shown inline. Each room row in Guests and rooms shows its last message and "Read" or "Not read yet".
- [ ] **Step 2: Run** `cd cms && npx tsc --noEmit 2>&1 | grep error | grep -v "app/fleet/\|app/tablet/demo"` → no output, and `npx next build` succeeds.
- [ ] **Step 3: Check in the browser** against a dev backend where possible (pair code appears, a message sends, a wake-up call shows under upcoming); say in the report what could not be exercised.
- [ ] **Step 4: Commit** `Console: room devices with TV pairing, wake-up calls and room messages`.

### Task 6: Console — guest request list and survey; iPad request list

**Files:**
- Create: `cms/app/components/guest/RequestOptionsPanel.tsx`, `cms/app/components/guest/SurveyPanel.tsx`
- Modify: `cms/app/components/ManagementApp.tsx`, `cms/app/components/AdminApp.tsx` ("Guest requests" and "Guest survey" under Content and media, `content.manage`), `cms/app/tablet/Stay.tsx` (request buttons from `requestOptions` instead of the fixed six)

**Interfaces:**
- Consumes: Task 4 routes; `/api/tablet` `requestOptions` (Task 3).

- [ ] **Step 1: Build.** Request options: reorder (up/down), on/off, rename, delete, add. Survey: title, 1–5 question fields, on/off, save; results "N responses (last 30 days)" and each question's average to one decimal, or "No answers yet".
- [ ] **Step 2: Run** the cms tsc filter (no output) and `npx next build`.
- [ ] **Step 3: Commit** `Console: guest request list and stay survey; iPad shows the hotel's request list`.

### Task 7: TV app — pairing, room state, messages and wake-up alarm

**Files:**
- Create: `tv-landing/src/guest/roomTv.ts`, `tv-landing/src/guest/useRoomState.ts`, `tv-landing/src/guest/RoomOverlay.tsx`, `tv-landing/src/guest/SetupTvView.tsx`, `tv-landing/src/guest/guest.css`
- Modify: `tv-landing/src/App.tsx` (mount `RoomOverlay` on TV views only — not the phone page `?view=live` nor the Wi-Fi portal)
- Test: `tv-landing/src/__tests__/roomTv.test.ts`, `tv-landing/src/__tests__/RoomOverlay.test.tsx`

**Interfaces:**
- Consumes: `/api/tv/pair`, `/api/tv/room`, `/api/tv/room/actions` (Tasks 2–3); `apiBase` and `fetchWithTimeout` from `tv-landing/src/utils/`.
- Produces:
  - `roomTv.ts`: `getToken(): string | null`; `pair(code: string): Promise<{ room: string; label: string }>` (stores the token); `forget(): void`; `roomFetch(path: string, init?: RequestInit): Promise<Response>` adding `X-Room-Tv`, calling `forget()` on a 401.
  - `useRoomState(): { state: RoomState | null; paired: boolean; clockOffsetMs: number; act(command: RoomCommand): Promise<{ ok: true } | { error: string }> }` — polls every 20 s and right after `act`; `clockOffsetMs = Date.parse(state.now) - Date.now()` at receipt; `act` sends the current `state.stay`.
  - `RoomOverlay`: the oldest unread message (title, body, "OK" → `read`); the alarm when the call is ringing by server time (`Date.now() + clockOffsetMs`) — "Good morning", "I'm up" → `answer`, "Snooze 10 min" → `snooze`, a looping chime that stops on either. While shown it takes the remote's focus.
  - `SetupTvView`: 6-digit entry by number keys, "Set up this TV", server errors shown as given.

- [ ] **Step 1: Write failing tests:** a 401 clears `roomTvToken` and `paired` becomes false (Review Focus 2); with the TV clock 7 minutes behind the server, the alarm shows when server time reaches `at`, not TV time (Review Focus 3); OK on a message posts `{type:"read",id}`; "Snooze 10 min" posts `{type:"snooze"}`; no overlay and no polling when unpaired.
- [ ] **Step 2: Run** `cd tv-landing && npx vitest run src/__tests__/roomTv.test.ts src/__tests__/RoomOverlay.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full `npx vitest run` and `npx vite build --outDir <scratchpad>/tv-build`. Expected: pass, build OK.
- [ ] **Step 5: Commit** `TV: pair the room TV, show hotel messages and ring wake-up calls`.

### Task 8: TV app — Guest services tile and screen; docs

**Files:**
- Modify: `backend/src/tv/schema.ts` and `cms/app/components/tv/types.ts` (`TILE_TYPES` gains `"guest-services"`; the console tile editor labels it "Guest services"), `tv-landing/src/App.tsx` (route `view=guest-services`, add it to the views that load the home), the TV home tile → view mapping
- Create: `tv-landing/src/guest/GuestServicesView.tsx`
- Modify: `docs/RUNNING_AND_TESTING.md` ("Guest services" section: pairing a TV, where requests, messages, wake-up calls and the survey live, and that the TV must be left on to ring)
- Test: `tv-landing/src/__tests__/GuestServicesView.test.tsx`; update backend/cms tests that list tile types

**Interfaces:**
- Consumes: `useRoomState`, `SetupTvView` (Task 7).
- Produces: `GuestServicesView` with sections reachable by arrows: Requests (cards → "Send “{title}” to the front desk?" Send/Back → "My requests" with "Sent"/"Done" and cancel on open ones), Wake-up call (hour and minute pickers, set/clear, the wake-up note), and "Tell us about your stay" when `state.survey` is set (1–5 stars per question, then "Thank you for your feedback."). Unpaired → the unpaired copy plus a "Set up this TV" button opening `SetupTvView`. Vacant → "Guest services open when you check in."

- [ ] **Step 1: Write failing tests:** unpaired copy; vacant copy; sending a request posts `{type:"request",optionId}` only after confirming and then shows "Sent"; a 409 "Too many open requests." is shown as given; a 2-question survey posts `answers` of length 2 and shows the thank-you; the backend tile schema accepts `"guest-services"`.
- [ ] **Step 2: Run** `cd tv-landing && npx vitest run src/__tests__/GuestServicesView.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement**, add the tile type in both lists, write the docs section.
- [ ] **Step 4: Run** tv-landing full suite + vite build, backend full suite + tsc, cms tsc filter.
- [ ] **Step 5: Commit** `TV: guest services tile for requests, wake-up calls and the stay survey`.
