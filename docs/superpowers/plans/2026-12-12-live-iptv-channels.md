# Live IPTV channels (native LG Pro:Centric) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff manage one hotel-wide multicast channel lineup (with M3U import, XMLTV guide and health checks) in the console. Guests on LG Pro:Centric TVs open a Live TV tile and the TV's own tuner plays the chosen channel.

**Architecture:** The backend owns the lineup, guide, per-class setting and playback reports. It ports the saved IPTV code at commit `3850071` and replaces its HTTP-only parts. A new host service `iptv-probe` (shaped like `pms-service`) joins multicast groups and reports health over a unix socket. The TV app hands channels to a `Tuner` adapter: HCAP on the TV, a stand-in in a desktop browser.

**Tech Stack:** Fastify 4 + zod + Prisma/Postgres + vitest (backend). Node + Fastify 5 (iptv-probe, like pms-service). React + Vite + vitest/jsdom (tv-landing). Next.js 14 (cms; gates are tsc and next build). Debian live-build (os-image).

**Spec:** `docs/superpowers/specs/2026-12-12-live-iptv-channels-design.md`

## Global Constraints

- **Branch `live-iptv`**, stacked on `media-library`.
  - Port from the saved code with `git show 3850071:<path>`.
  - Never port files whose names end in " 2", and never port managed receivers.
- **Uncommitted outside work.** The working tree holds outside uncommitted work (backup-status files, " 2" copies, edits to `backend/src/index.ts`, `docker-compose.yml`, `os-image/build.sh`, `backend/src/permissions.ts`, `backend/test/route-permissions.test.ts`, `cms/app/components/ManagementApp.tsx`, `cms/app/components/OverviewHome.tsx`, `cms/app/lib/permissions.ts`, `docs/RUNNING_AND_TESTING.md` and a package list).
  - Stage only your own hunks: use `git add -p` on files that also carry outside edits.
  - Never commit an outside hunk. Never stash, revert or `git add -A`.
- **Sources.** Each source is `udp://` or `rtp://`.
  - The group is an IPv4 address in 224.0.0.0–239.255.255.255; the port is 1–65535.
  - The M3U form `udp://@239.1.1.5:1234` is accepted.
  - No credentials, path or query are allowed.
  - Sources are stored normalised as `udp://239.1.1.5:1234`.
- **Lineup.** One lineup for the whole hotel. Channel `number` is unique, 1–9999. `name` is 1–80 characters. `kind` is `TV` | `RADIO`.
- **Live TV setting.** Each class has `liveTv`, `"lg-native" | "off"`, default `"off"`. The value set must stay open for `"appliance-hls"` later.
- **Auth.**
  - Staff routes need `content.manage`.
  - Write routes check the permission in `onRequest`, and also keep `preHandler: requirePermission(...)`, because `backend/test/route-permissions.test.ts` only recognises `preHandler`.
  - The probe interface setting needs `config.manage`.
- **Guest Wi-Fi.** Public `GET /api/iptv/channels` and `GET /api/iptv/guide` answer 403 `"Live TV isn't available on guest Wi-Fi."` when `fromGuestWifi(req.ip)`.
- **Versions.** Every channel write carries `version` and gets a 409 on a stale version. Copy: `"This channel changed or was removed. Reload the lineup."`
- **Guest copy.** Guest screens are English only and driven by the remote: arrows, Enter, Back, CH+/CH−, digits. The unavailable copy is exactly `"This channel isn't available right now."`
- **Health.**
  - Health states are `healthy` | `unhealthy` | `unchecked`. A reading older than 15 minutes counts as `unchecked`.
  - When the probe hasn't answered for 15 minutes, the console shows `"Channel health checks aren't running."`
  - `preferred` is `"backup"` only when the primary is `unhealthy` AND a backup exists AND the backup is not `unhealthy`. Otherwise it is `"primary"`.
- **Probe.**
  - It probes every 5 minutes, one group at a time, about 3 s per group.
  - Healthy means at least 1 valid MPEG-TS packet in the window: sync byte 0x47 at offset 0 and every 188 bytes. For RTP, the packets sit after the 12-byte header plus 4×CSRC count.
  - It listens on a socket at `/run/iptv-probe/probe.sock`; in dev it uses `IPTV_PROBE_TCP_PORT=4330` on 127.0.0.1.
- **XMLTV upload.**
  - Uploads are capped at 8 MB.
  - Keep the saved import's rules: programmes must fall in the 7-day window, each lasts more than 0 and at most 24 h, the import replaces everything, and at most 24 entries per channel are returned.
  - No DTD or entity expansion.
- **Playback reports.**
  - Events are `started` | `source_error` | `fallback` | `unavailable`; reasons are `tune_failed` | `no_signal`.
  - Reports are kept in memory for 1 h. Keep the saved rate limits.
- **M3U import.**
  - Number: `tvg-chno`, otherwise the 1-based position among the usable entries.
  - Guide id: `tvg-id`.
  - A `group-title` containing "radio" (any case) means Radio.
  - An existing number gets its name, kind, source and guideId overwritten, keeps `isActive`, and has its version bumped.
  - New numbers are created with `isActive: false`. Nothing is ever deleted.
  - Unusable lines are listed with a reason.
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Shell** on this Mac: `export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/Users/subinbasnet/.nvm/versions/node/v24.22.3/bin:/Applications/Docker.app/Contents/Resources/bin`. `/usr/local/bin` is Intel-only.

## Review Focus

1. **Messy M3U files** (a BOM, CRLF line endings, `udp://@` sources, a missing `tvg-chno`, a duplicate number inside the file, an HTTP source): the preview lists every unusable line with its reason. The first occurrence of a duplicate number wins and the later ones are listed as duplicates. Nothing is dropped silently. → Task 2 test `m3u: messy export`.
2. **Both sources dead, or stale health:** the TV tries the preferred source, then the other one once, then shows the unavailable copy. There is no retry loop, and Back still works. → Task 9 test `both sources fail`.
3. **Guest Wi-Fi, including `::ffff:10.10.20.7`:** gets a 403 on the channels and guide routes, and the response contains no multicast address. → Task 1 and Task 3 tests.
4. **Hostile or huge XMLTV** (over 8 MB, a DOCTYPE or entities, times with no offset, only past programmes): refused with a 400 or 413, and the existing guide is left untouched. → Task 3 test `xmltv: refuses hostile input and keeps the old guide`.
5. **Probe down, slow or answering garbage:** console routes still answer within 2 s with `unchecked` and the warning, and the TV still gets channels with `preferred: "primary"`. → Task 5 test `probe failures never block`.

---

### Task 1: Channel model and lineup routes

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20261212130000_iptv_channels/migration.sql`
- Create: `backend/src/iptv/source.ts`, `backend/src/iptv/routes.ts`
- Modify: `backend/src/index.ts` (registration only, your own hunk)
- Test: `backend/test/iptv-source.test.ts`, `backend/test/iptv-routes.test.ts`

**Interfaces:**
- Produces:
  - Prisma `IptvChannel { id String @id @default(cuid()); number Int @unique; name String; kind IptvChannelKind; source String; backupSource String?; guideId String?; isActive Boolean @default(false); version Int @default(1) }` and enum `IptvChannelKind { TV RADIO }`.
  - `parseSource(value: string): string | null`, which returns the normalised `udp://g:p` / `rtp://g:p`.
  - `registerIptvRoutes(app, db: PrismaClient, health: ChannelHealth)`, where `type ChannelHealth = { view(c: { id: string; source: string; backupSource: string | null }): { primary: Health; backup: Health | null; preferred: "primary" | "backup" }; probeStale(): boolean }` and `type Health = { status: "healthy" | "unhealthy" | "unchecked"; checkedAt: string | null }`.
  - Task 1 also exports `const noHealth: ChannelHealth`, which reports everything as `unchecked` with `preferred: "primary"`. Task 5 replaces it.
  - Public `GET /api/iptv/channels` returns `[{ id, number, name, kind, source, backupSource, preferred }]`, active channels only, ordered by number.
  - Admin `GET /api/admin/iptv/channels` returns `{ channels: [...row, health], probeStale }`, plus POST, PUT `/:id` and DELETE `/:id?version=`.

- [ ] **Step 1: Write the failing tests**
  - `iptv-source.test.ts`:
    - `parseSource("udp://@239.1.1.5:1234") === "udp://239.1.1.5:1234"` and `parseSource("rtp://239.255.0.1:5000") === "rtp://239.255.0.1:5000"`.
    - `null` for each of: `http://x/a.m3u8`, `udp://10.0.0.1:1234`, `udp://240.0.0.1:1`, `udp://239.1.1.1:0`, `udp://239.1.1.1:70000`, `udp://u:p@239.1.1.1:1`, `udp://239.1.1.1:1/path`, `udp://239.1.1.1`.
  - `iptv-routes.test.ts`, using the existing route-test harness pattern from `backend/test/media-routes.test.ts`:
    - POST creates a channel (201) and stores the normalised source.
    - A duplicate number gives 409 `"That channel number is already in use."`
    - `backupSource === source` gives 400 `"Use a different address for the backup source."`
    - A stale `version` on PUT or DELETE gives 409 with the Global copy.
    - Public GET lists active channels only, each with `preferred: "primary"`.
    - Public GET from `::ffff:10.10.20.7` gives 403, and the body doesn't contain `"239."`.
    - An anonymous POST gives 401 and the handler is never reached.
- [ ] **Step 2:** Run `cd backend && npx vitest run test/iptv-source.test.ts test/iptv-routes.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3:** Add the model and migration.
  - The migration is fresh `CREATE TYPE` / `CREATE TABLE` / unique index SQL. The saved migrations were never applied on this branch.
  - Then run `npx prisma generate`.
- [ ] **Step 4:** Implement `source.ts` and `routes.ts`.
  - Port `3850071:backend/src/iptv-routes.ts`.
  - Rename `streamUrl` / `fallbackUrl` to `source` / `backupSource`, and use `parseSource` in the zod refine.
  - Add the guest-Wi-Fi 403, `onRequest` plus `preHandler` on writes, and `health` instead of `IptvMonitor`.
  - Register in `index.ts` with `noHealth`.
- [ ] **Step 5:** Run the Step 2 command, then `npm test` and `./node_modules/.bin/tsc --noEmit`. Expected: all PASS. Report it if `route-permissions.test.ts` fails because of outside edits; don't fix it.
- [ ] **Step 6:** Commit with the message "IPTV: hotel-wide multicast channel lineup".

### Task 2: M3U import

**Files:**
- Create: `backend/src/iptv/m3u.ts`
- Modify: `backend/src/iptv/routes.ts`
- Test: `backend/test/iptv-m3u.test.ts`, add to `backend/test/iptv-routes.test.ts`

**Interfaces:**
- Consumes `parseSource` (Task 1).
- Produces:
  - `parseM3u(text: string): { channels: ImportRow[]; rejected: { line: number; text: string; reason: string }[] }`, where `ImportRow = { number: number; name: string; kind: "TV" | "RADIO"; source: string; guideId: string | null }`.
  - `POST /api/admin/iptv/import?apply=0|1`, with body `text/plain` (also accept `application/x-mpegurl`), at most 1 MB. It returns `{ create: ImportRow[]; update: ImportRow[]; rejected }`. With `apply=1` it writes everything in one transaction.

- [ ] **Step 1: Write the failing tests**
  - `m3u: common export`: three `#EXTINF` entries with `tvg-chno`, `tvg-id` and `group-title="Radio"` give three rows with the right numbers, guide ids and kinds.
  - `m3u: messy export` (Review Focus 1):
    - The input has a BOM, CRLF line endings, an entry with no `tvg-chno` (it takes its position), a duplicate `tvg-chno` (the second is rejected with `"Duplicate channel number 5"`), an `http://` source (rejected, `"Not a multicast udp:// or rtp:// address"`), and a URL with no `#EXTINF` (it gets the name `"Channel <n>"`).
    - The rejected entries carry their 1-based line numbers.
  - Route test:
    - `apply=0` writes nothing.
    - `apply=1` creates the new numbers with `isActive:false`, and updates an existing number while keeping `isActive:true` and bumping `version`.
    - A channel that isn't in the file is left alone.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Parse attributes with one regex per `#EXTINF` line, `key="value"` pairs. The display name is the text after the last comma.
- [ ] **Step 4:** Run the tests and `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message "IPTV: M3U lineup import with preview".

### Task 3: XMLTV programme guide

**Files:**
- Modify: `backend/prisma/schema.prisma`, plus a new migration `20261212130100_iptv_guide`
- Create: `backend/src/iptv/xmltv.ts`, `backend/src/iptv/guide.ts`
- Modify: `backend/package.json` (add `fast-xml-parser`)
- Test: `backend/test/iptv-xmltv.test.ts`, `backend/test/iptv-guide.test.ts`

**Interfaces:**
- Produces:
  - Prisma `IptvGuideProgramme`, ported verbatim from `3850071` migration `20261214120000_iptv_guide`.
  - `parseXmltv(xml: string): { guideId: string; startsAt: Date; endsAt: Date; title: string; description: string | null }[]`, which throws `XmltvError(message)`.
  - `registerIptvGuide(app, db, clock?)` with:
    - `GET /api/iptv/guide`, which returns `Record<channelId, { startsAt, endsAt, title, description }[]>`;
    - `PUT /api/admin/iptv/guide`, with body `application/xml` or `text/xml`, `bodyLimit` 8 MB, returning `{ programmes, guideChannels }`.

- [ ] **Step 1: Write the failing tests**
  - `xmltv: parses programmes`: `<programme start="20261212180000 +0000" stop="20261212190000 +0000" channel="bbc1.uk"><title>News</title><desc>…</desc></programme>` gives one row with UTC dates.
  - `xmltv: refuses hostile input and keeps the old guide` (Review Focus 4):
    - A DOCTYPE or `<!ENTITY` gives 400 `"The guide file can't contain a DOCTYPE."`
    - Over 8 MB gives 413.
    - A `start` without an offset gives 400 `"Programme times need a UTC offset."`
    - Only past programmes gives 400 (the saved copy).
    - After each refusal, `GET /api/iptv/guide` still returns the earlier import.
  - Guide GET from guest Wi-Fi gives 403.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Port `3850071:backend/src/iptv-guide.ts`, with its table, the 7-day and 24 h rules, the serializable transaction and P2034 → 409.
  - The PUT parses with `parseXmltv`: reject the text if it contains `<!DOCTYPE` or `<!ENTITY` before parsing. Use `XMLParser({ ignoreAttributes: false, processEntities: false })`.
  - Register the XML content-type parser on this route's plugin scope only.
- [ ] **Step 4:** Run the tests and `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message "IPTV: XMLTV programme guide upload".

### Task 4: `iptv-probe` host service

**Files:**
- Create `iptv-probe/`, mirroring `pms-service/`'s package.json scripts, tsconfig and deps (fastify, @fastify/sensible, zod; vitest and tsx in dev). It contains:
  - `src/ts.ts`, `src/probe.ts`, `src/app.ts`, `src/index.ts`;
  - `test/ts.test.ts`, `test/probe.test.ts`, `test/app.test.ts`;
  - `deploy/iptv-probe.service`.

**Interfaces:**
- Produces:
  - `hasTsPacket(buf: Buffer, rtp: boolean): boolean`.
  - `class Prober { constructor(opts: { join: JoinFn; now?: () => number; windowMs?: number; intervalMs?: number }); setTargets(t: { interfaceName: string | null; sources: string[] }): void; results(): Record<string, { status: "healthy" | "unhealthy"; checkedAt: string }> }`. Here `JoinFn = (group: string, port: number, ifaceAddress: string, ms: number, onPacket: (b: Buffer) => void) => Promise<void>`; the real JoinFn uses `node:dgram` `addMembership(group, ifaceAddress)`.
  - HTTP API:
    - `PUT /targets` with `{ interfaceName, sources }` returns 204.
    - `GET /results` returns `{ results, interfaceName, interfaceFound: boolean, lastRunAt: string | null }`.

- [ ] **Step 1: Write the failing tests**
  - `hasTsPacket`:
    - true for 188 bytes starting 0x47;
    - true for an RTP 12-byte header + 0x47…;
    - true for an RTP header with CC=2 (20-byte header);
    - false for random bytes, for a 0x47 with a wrong second sync at 188, and for an empty buffer.
  - `Prober` with a fake `join`:
    - a source whose fake delivers a TS packet becomes `healthy`, and one with no packets becomes `unhealthy`;
    - sources are probed one at a time (the fake checks there's no overlap);
    - `interfaceName: null` or an unknown interface gives no joins, and `interfaceFound:false`;
    - a `join` that throws marks that source `unhealthy` and the run continues.
  - `app`: PUT and GET round-trip, and a bad body gives 400.
- [ ] **Step 2:** Run `cd iptv-probe && npm install && npx vitest run`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Resolve the interface address from `os.networkInterfaces()[interfaceName]`, IPv4 only.
  - `index.ts` copies pms-service's socket and TCP handling, with env `IPTV_PROBE_SOCKET_PATH` (default `/run/iptv-probe/probe.sock`) and `IPTV_PROBE_TCP_PORT`.
  - The unit file copies `pms-service.service`, with `RuntimeDirectory=iptv-probe` and `ExecStart=/usr/bin/node /opt/iptv-probe/dist/index.js`.
- [ ] **Step 4:** Run `npx vitest run && npm run build`. Expected: PASS and `dist/` is produced.
- [ ] **Step 5:** Commit with the message "IPTV: host multicast health probe service". Leave `dist/` and `node_modules/` uncommitted, as pms-service does.

### Task 5: Backend health from the probe, and the probe interface setting

**Files:**
- Create: `backend/src/iptv/health.ts`, `backend/src/iptv/settings.ts`
- Modify: `backend/src/iptv/routes.ts`, `backend/src/index.ts` (own hunk), `docker-compose.yml` and `os-image/live-build-config/config/includes.chroot/opt/casting-platform/docker-compose.yml` (own hunks: env `IPTV_PROBE_SOCKET_PATH=/run/iptv-probe/probe.sock`, mount `/run/iptv-probe` like pms-service, dev `IPTV_PROBE_URL`)
- Test: `backend/test/iptv-health.test.ts`

**Interfaces:**
- Consumes the probe HTTP API (Task 4) and `ChannelHealth` (Task 1).
- Produces:
  - `class ProbeHealth implements ChannelHealth`, constructed with `{ socketPath: string; url?: string; now?: () => number; fetchResults?: () => Promise<ProbeResults>; pushTargets?: (t) => Promise<void> }`. It has `start(): void`, which polls every 60 s, `stop()`, and `refreshTargets(): Promise<void>`, which is called after any channel write or import and after a settings change.
  - Settings live in `SiteConfig` id `"iptv"` as `{ interfaceName: string | null }`, with `GET` / `PUT /api/admin/iptv/settings` (`config.manage`).
  - The admin channels GET also returns `{ interfaceName, interfaceFound }`.

- [ ] **Step 1: Write the failing tests**
  - `preferred rules`: primary unhealthy plus backup healthy gives `"backup"`; primary unhealthy plus backup unhealthy gives `"primary"`; primary unhealthy with no backup gives `"primary"`; a reading 16 min old gives `unchecked` and `"primary"`.
  - `probe failures never block` (Review Focus 5):
    - `fetchResults` rejects, hangs (give it a 2 s timeout) or returns garbage. Admin GET still answers in under 2.5 s with `unchecked` statuses.
    - `probeStale()` is true once there's been no success for 15 minutes.
    - Public GET still lists channels with `preferred:"primary"`.
  - `refreshTargets` sends all active channels' sources and backup sources, plus the saved interface.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Use undici's `Agent` with `socketPath`, the same way as `backend/src/pms/client.ts`, with a 2 s timeout.
- [ ] **Step 4:** Run `npm test` and `tsc`. Expected: PASS.
- [ ] **Step 5:** Commit with the message "IPTV: channel health from the host probe".

### Task 6: Playback reports

**Files:**
- Create: `backend/src/iptv/playback.ts`
- Test: `backend/test/iptv-playback.test.ts`

**Interfaces:**
- Produces:
  - `registerIptvPlayback(app, db, health)`, with `POST /api/iptv/playback` for the events and reasons in the Global Constraints, `bodyLimit` 1024, returning 204.
  - `GET /api/admin/iptv/playback` (system.view or content.manage), returning per channel `{ starts, backupStarts, fallbackSwitches, unavailable, lastSourceError }`.

- [ ] **Step 1: Write the failing tests**
  - A `started` with source backup counts a backup start; `fallback` and `unavailable` count.
  - Old reasons such as `decode` give 400, and a report for an inactive channel gives 404.
  - The rate limit returns 429 after 300 reports per IP per minute.
  - The source enum is `primary | backup`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Port `3850071:backend/src/iptv-playback.ts`: rename `fallback` to `backup` in `source`, keep the `fallback` event name, drop `startupMs` and `startupP95Ms`, and use the reason enum from the Global Constraints.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message "IPTV: playback reports from TVs".

### Task 7: Class "Live TV playback" setting and the `iptv` tile

**Files:**
- Modify:
  - `backend/src/tv/schema.ts` (`TILE_TYPES` gains `"iptv"`, and `classJson` gains `liveTv: z.enum(["lg-native","off"]).default("off")`);
  - `backend/src/tv/resolve.ts` (`NO_ITEMS` gains `"iptv"`; drop `iptv` tiles when `liveTv === "off"`; add `liveTv` to `TvHome`);
  - `cms/app/components/tv/types.ts` (TILE_TYPES);
  - `cms/app/components/tv/ClassEditor.tsx` (the "Live TV playback" select with "LG Pro:Centric (native)" / "Off");
  - `cms/app/components/tv/TileCard.tsx`, if it needs a label.
- Test: add to `backend/test/tv-resolve.test.ts` (or whichever file tests `resolveClass`) and `backend/test/tv-schema.test.ts`.

**Interfaces:**
- Produces: `TvHome.liveTv: "lg-native" | "off"`, and the tile `{ type: "iptv", label, icon }` with no items.

- [ ] **Step 1: Write the failing tests**
  - A class with no `liveTv` parses to `"off"`.
  - With `liveTv:"off"`, an `iptv` tile is absent from the resolved home; with `"lg-native"`, it is present with no items.
  - An `iptv` tile with items gets them stripped, as with `weather`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. In the console, the new tile defaults to the label "Live TV" and the `tv` icon.
- [ ] **Step 4:** Run backend `npm test` and `tsc`, then cms `./node_modules/.bin/tsc --noEmit`. Expected: PASS.
- [ ] **Step 5:** Commit with the message "TV classes: Live TV playback setting and Live TV tile".

### Task 8: Console "IPTV and radio" panel

**Files:**
- Create: `cms/app/components/iptv/IptvPanel.tsx`
- Modify: `cms/app/components/ManagementApp.tsx` (replace the `secondary === "iptv"` Placeholder only, your own hunk)

**Interfaces:**
- Consumes the routes of Tasks 1, 2, 3, 5 and 6 through `cms/app/lib/api`.

- [ ] **Step 1:** Port `3850071:cms/app/components/IptvPanel.tsx`, with the fields relabelled "Multicast address" and "Backup address" (placeholder `udp://239.1.1.5:1234`).
  - **Health:** a badge per source (Healthy / Unhealthy / Not checked, plus the time). When `probeStale` is set, show the banner `"Channel health checks aren't running."`
  - **Import M3U:** a file input. Show the preview first: counts of new, updated and skipped channels, with the reason for each skipped line. Then a "Import N channels" button.
  - **Upload guide (XMLTV):** a file input, showing the result counts or the server's error copy.
  - **Health check network:** a select of the appliance ports and VLANs from the existing network config hook (`useSiteConfig`), plus "Not set". It's shown only with `config.manage`.
  - **Playback (last hour):** a summary table.
- [ ] **Step 2:** Run `cd cms && ./node_modules/.bin/tsc --noEmit`, then `npx next build`. Expected: PASS.
- [ ] **Step 3:** Commit with the message "Console: IPTV and radio lineup, import, guide and health".

### Task 9: TV Live TV view and tuner adapter

**Files:**
- Create:
  - `tv-landing/src/tuner/types.ts`, `tv-landing/src/tuner/hcap.ts`, `tv-landing/src/tuner/standIn.ts`, `tv-landing/src/tuner/index.ts`;
  - `tv-landing/src/views/IptvView.tsx` (port from `3850071`).
- Modify: `tv-landing/src/App.tsx` (add `view === "iptv"`), `tv-landing/src/types/tvHome.ts`
- Test: `tv-landing/src/__tests__/IptvView.test.tsx`, `tv-landing/src/__tests__/tuner.test.ts`

**Interfaces:**
- Produces:
  - `type TunerEvent = { type: "playing" } | { type: "failed"; reason: "tune_failed" | "no_signal" } | { type: "key"; key: "ChannelUp" | "ChannelDown" | "Back" | `Digit${number}` }`.
  - `interface Tuner { tune(source: string): void; stop(): void; subscribe(cb: (e: TunerEvent) => void): () => void }`.
  - `getTuner(): Tuner`, which returns `hcapTuner` when `window.hcap` exists, and `standInTuner` otherwise.
  - `IptvChannel = { id; number; name; kind; source; backupSource: string | null; preferred: "primary" | "backup" }`.
- In `hcap.ts`, only these calls are used: `hcap.channel.requestChangeCurrentChannel({ channelType: hcap.channel.ChannelType.IP, ip, port, ipBroadcastType: hcap.channel.IpBroadcastType.UDP | RTP, onSuccess, onFailure })` and the matching stop call.
  - Put a top comment saying these names must be confirmed against LG's Pro:Centric HCAP SDK.
  - Keep every `hcap.*` reference in this one file.
- `standIn.ts` dispatches `playing` on a timer, or `failed` for sources listed in `localStorage["tuner.fail"]`. It renders a placeholder frame through a DOM overlay with the copy "Live TV plays on the hotel TV".

- [ ] **Step 1: Write the failing tests**, using a fake Tuner injected through a prop:
  - Enter on channel 2 calls `tune` with its preferred source, and the list hides when the channel is playing.
  - With `preferred:"backup"`, the first tune is the backup.
  - `both sources fail` (Review Focus 2): `failed`, then `tune(other)`, then `failed`, shows `"This channel isn't available right now."` `tune` is called exactly twice, and Back then returns to the list and calls `stop`.
  - CH+ and CH− (key names `ChannelUp`/`ChannelDown`, and also `PageUp`/`PageDown`) tune the next and previous channel by number, wrapping around.
  - Digits typed within 1.5 s pick that channel number.
  - Back while playing calls `stop` and shows the list. Back on the list goes to the TV home.
  - Leaving the view calls `stop`.
  - Playback reports are posted for `started`, `fallback` and `unavailable`.
  - Tuner test: `getTuner()` returns the stand-in without `window.hcap`. The hcap tuner splits `udp://239.1.1.5:1234` into ip and port, and maps `rtp://` to RTP.
- [ ] **Step 2:** Run `cd tv-landing && npx vitest run src/__tests__/IptvView.test.tsx src/__tests__/tuner.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Port the saved list, now/next and guide layout, restyled with the class theme as the other tile views do.
  - Fetch `/api/iptv/channels` and `/api/iptv/guide`, the way the saved App wiring does.
  - Remove `<video>`, hls and `streamUrl`.
- [ ] **Step 4:** Run `npm test`, the tv-landing tsc command (`./node_modules/.bin/tsc --noEmit --jsx react-jsx --module esnext --moduleResolution bundler --target es2022 --lib es2022,dom,dom.iterable --strict --skipLibCheck --types vite/client --noUnusedLocals $(git ls-files 'src/*.ts' 'src/*.tsx' | grep -v __tests__)`), then `npx vite build`. Expected: PASS.
- [ ] **Step 5:** Commit with the message "TV: Live TV channel list hands channels to the LG tuner".

### Task 10: Appliance wiring, docs, and end-to-end check

**Files:**
- Modify: `os-image/build.sh` (own hunk: stage `iptv-probe` exactly like the pms-service block at lines 132–142)
- Create: `os-image/live-build-config/config/hooks/live/0019-enable-iptv-probe.hook.chroot`
- Modify: `os-image/qemu-test.sh` (add `systemctl is-active iptv-probe` and `test -S /run/iptv-probe/probe.sock`), `docs/RUNNING_AND_TESTING.md` (own hunk)

- [ ] **Step 1:** Add the staging, the hook and the qemu checks.
- [ ] **Step 2: Docs.** Add an "IPTV on site" checklist to the docs. It covers:
  - confirming the HCAP call names against LG's SDK;
  - a radio channel test;
  - how the TVs load the app;
  - setting the health-check port in the console;
  - importing the real M3U and checking the preview.
- [ ] **Step 3: Dev end-to-end** (the controller runs it in the browser).
  - Rebuild the stack and start `iptv-probe` on the Mac with `IPTV_PROBE_TCP_PORT=4330`.
  - Import a sample M3U written into the scratchpad; check the preview, then import.
  - Activate channels and upload a sample XMLTV.
  - Set Conference to `lg-native` and add a Live TV tile.
  - On the TV in a browser: the stand-in plays, CH+ works, a failing source falls back and then shows the unavailable copy, and Back works.
  - Health shows "Not checked" with the warning, because there's no headend on the Mac.
- [ ] **Step 4: Appliance image.** Build the image and run the QEMU boot test (about 1 h, in the background). Expected: ALL CHECKS PASSED, including iptv-probe.
- [ ] **Step 5:** Commit with the message "Appliance: ship the IPTV health probe".
