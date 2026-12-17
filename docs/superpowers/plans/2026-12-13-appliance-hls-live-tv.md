# Appliance HLS Live TV Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hotel channels play on Samsung Tizen and Android TV sets, and on guests' phones, by having the appliance
repackage the headend's H.264 multicast into HLS on demand.

**Architecture:**
- **iptv-probe** also reads each stream's PMT and reports its video and audio formats.
- **iptv-hls** is a new host service that runs one Debian ffmpeg per watched channel, with video copied and audio
  as AAC. It serves the segments over a unix socket.
- **Backend:** issues per-device watch tickets, proxies `/live/<ticket>/…` from that socket, and gates phones on an
  active guest Wi-Fi session started with an access code.
- **TV app:** gets an HLS tuner, plus a phone page linked from the guest Wi-Fi portal.

**Tech Stack:**
- backend: Fastify 4, zod, Prisma, vitest;
- iptv-probe and iptv-hls: Fastify 5 on a unix socket;
- tv-landing: React and Vite, with hls.js;
- cms: Next.js 14;
- portal-service: tc shaping;
- appliance: Debian live-build image.

**Spec:** `docs/superpowers/specs/2026-12-13-appliance-hls-live-tv-design.md`

## Global Constraints

- Branch `appliance-hls`, stacked on `live-iptv`. Commit locally only. Never push.
- **Outside work in the tree:** uncommitted changes from another session (fleet "editions": `channelScope` in
  `backend/src/iptv/routes.ts`, `backend/src/iptv/guide.ts`, `backend/src/tv/routes.ts`,
  `tv-landing/src/views/IptvView.tsx` and others) are in the working tree. Never commit an outside hunk: stage with
  `git add -p` and leave those hunks unstaged.
- Guest screens are English only. Copy is plain and short. The exact strings used are below.
- **Video:** copied only (`-c:v copy`). There is never any video re-encoding.
- **Audio:** copied when it is AAC, otherwise `-c:a aac -b:a 128k -ac 2`. Radio gets audio only.
- **HLS output:** MPEG-TS segments, `-hls_time 4`, `-hls_list_size 6`, old segments deleted, written under the service
  runtime dir. Nothing is written to persistent disk.
- **Plays outside LG:** a TV source qualifies when its video is `h264`. A radio source qualifies when its audio is any
  value except `other` or `null`. A channel qualifies when at least one source does.
- **Lifecycle:**
  - A channel stops 60 s after its last playlist fetch.
  - `maxChannels` defaults to 16 (range 1–64). Over the cap, new channels answer busy.
  - If no first segment appears within 10 s, try the next source once, then report unavailable.
- **Tickets:**
  - Each is an opaque random id (`crypto.randomBytes(18)`, base64url) kept in backend memory.
  - Lifetime is 6 h for TVs and 2 h for phones.
  - Each is bound to the client IP.
  - At most 2 per IP; a third evicts the oldest.
  - For phones, the session is re-checked, with that check cached for 30 s.
  - Until the first segment exists, the playlist answers 503 with `Retry-After: 1`.
- **Phones:**
  - Phones must be on guest Wi-Fi (`fromGuestWifi`) with an active session whose `method` is `CODE`, while the
    setting `phoneLiveTv` is on.
  - Non-guest networks are allowed, as with Project 2's TV routes.
- **No addresses:** guest-facing HLS lists never contain `source` or `backupSource`.
- **Exact guest copy:**
  - "This channel isn't available right now."
  - "This channel is busy right now. Try another channel."
  - "Live TV isn't available on this TV yet."
  - "Sign in to the hotel Wi-Fi to watch TV."
  - "Live TV is for hotel guests. Ask the front desk for a Wi-Fi code."
  - "Watch hotel TV"
- **Exact console copy:**
  - The `liveTv` option labels: "LG Pro:Centric player", "Stream from the appliance (Samsung, Android TV)", "Off".
  - The settings labels: "Channels streaming at once", "Live TV on guests' phones".
  - The "Plays on" values: "All screens", "LG only (MPEG-2 video)", "LG only (H.265 video)", "LG only (unknown
    video)", "Not checked yet".
- **Toolchain:**
  - PATH:
    `export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/Users/subinbasnet/.nvm/versions/node/v24.22.3/bin:/Applications/Docker.app/Contents/Resources/bin:/Users/subinbasnet/.local/bin`
  - Use `/usr/bin/git`.
  - Linux-only tests run in `node:22-bookworm` with `apt-get install -y ffmpeg`.

## Review Focus

1. **A channel whose only qualifying source is the backup:** it must play from the backup without first trying the
   primary. Owner: Task 2, test `start order puts qualifying healthy sources first`.
2. **A phone that changes IP mid-stream** (DHCP renewal or a reconnect): its ticket must stop (403), and a new ticket
   is issued only if the new IP has a code session. Owner: Task 5, test `ticket from another IP is 403`.
3. **ffmpeg dies after playing for a while:** the next playlist fetch must not hang. The channel restarts once on the
   next source, or answers 503 and then the player reports `no_signal`. Owner: Task 3, test
   `a running channel whose ffmpeg exits is restarted on the next source`.
4. **The cap is full while a guest zaps between channels:** stopping their previous channel (ticket eviction) frees a
   slot only after 60 s idle. The busy message must say "Try another channel", and the existing channels keep playing.
   Owner: Task 3, test `cap reached answers busy without touching running channels`.
5. **A path traversal through the ticket URL:** `/live/<t>/../../etc/passwd` and segment names other than
   `index.m3u8` or `seg<digits>.ts` must 404 before touching the filesystem. Owner: Task 3, test
   `only index.m3u8 and segN.ts are served`. Owner: Task 5, test `bad file names never reach the service`.

---

### Task 1: Probe reads each stream's video and audio format

**Files:**
- Modify: `iptv-probe/src/ts.ts` (add `FormatReader`)
- Modify: `iptv-probe/src/probe.ts` (keep formats per source; include them in `results()`)
- Test: `iptv-probe/test/ts.test.ts`, `iptv-probe/test/probe.test.ts`

**Interfaces:**
- Produces: `export type Video = "h264" | "h265" | "mpeg2" | "other" | "none"`
- Produces: `export type Audio = "aac" | "mp2" | "ac3" | "eac3" | "other"`
- Produces: `export class FormatReader { push(buf: Buffer, rtp: boolean): void; get(): { video: Video; audio: Audio | null } | null }`
  - It returns null until it has seen a PAT and the PMT it points to.
  - It uses the first program only.
  - It reuses `hasTsPacket`'s RTP header skip, including padding.
- Produces: `Result` gains `video: Video | null; audio: Audio | null`. They stay null when the PMT wasn't seen in the window.

- [ ] **Step 1: Write the failing tests.**
  - Build PAT and PMT packets in the test with a helper `psi(pid, tableId, body)` (CRC can be zeros; the reader must
    not require a valid CRC).
  - Cases:
    - `readFormats: h264 + aac`: stream types 0x1B and 0x0F → `{ video: "h264", audio: "aac" }`.
    - `0x24` → `h265`; `0x02` → `mpeg2`; `0x1B` with audio `0x03` → `mp2`; `0x81` → `ac3`; `0x87` → `eac3`.
    - `0x06` with descriptor tag `0x6A` → `ac3`, with tag `0x7A` → `eac3`, with no such descriptor → `other`.
    - Audio-only PMT `0x0F` → `{ video: "none", audio: "aac" }`.
    - A PMT split over two TS packets is read.
    - RTP-wrapped PAT and PMT are read.
    - Junk → `null`.
  - In `probe.test.ts`: a fake join that delivers PAT and PMT packets yields `results()[src].video === "h264"`. A join
    with no PMT yields `video: null`.
- [ ] **Step 2: Run them and watch them fail.**
  - Run: `cd iptv-probe && npx vitest run`
  - Expected: FAIL (`FormatReader` is not exported).
- [ ] **Step 3: Implement `FormatReader` in `ts.ts`.**
  - Section reassembly uses `payload_unit_start` and the pointer field.
  - PAT gives the first non-zero program number's PMT PID.
  - PMT walks the ES loop: video is the first video-typed stream; audio is the first audio-typed stream or `0x06` with
    an AC-3 or E-AC-3 descriptor.
  - In `probe.ts`, each `check()` creates a reader, feeds every packet in `onPacket`, and stores `get()` into the
    `Result`.
- [ ] **Step 4: Run the tests.**
  - Run: `cd iptv-probe && npx tsc --noEmit -p . && npx vitest run`
  - Expected: PASS.
- [ ] **Step 5: Commit.** `git add iptv-probe/src/ts.ts iptv-probe/src/probe.ts iptv-probe/test/ts.test.ts iptv-probe/test/probe.test.ts && git commit -m "IPTV probe: report each stream's video and audio format"`

### Task 2: Backend keeps formats, decides "plays outside LG", new settings

**Files:**
- Modify: `backend/src/iptv/health.ts`
  - Readings keep `video` and `audio`.
  - New `outsideLg`.
- Modify: `backend/src/iptv/routes.ts`
  - Add `outsideLg?` to the `ChannelHealth` type and to `noHealth`.
  - The admin lineup rows gain `playsOn`.
- Create: `backend/src/iptv/plays.ts`
- Modify: `backend/src/iptv/settings.ts`
  - Payload gains `maxChannels` and `phoneLiveTv`.
- Test: `backend/test/iptv-plays.test.ts`, `backend/test/iptv-health.test.ts`, `backend/test/iptv-routes.test.ts`,
  `backend/test/iptv-settings.test.ts` (create if absent)

**Interfaces:**
- Consumes: probe `/results` entries with `video` and `audio` (Task 1).
- Produces: `export type Formats = { video: "h264" | "h265" | "mpeg2" | "other" | "none" | null; audio: "aac" | "mp2" | "ac3" | "eac3" | "other" | null }`
- Produces: `export function sourceQualifies(kind: "TV" | "RADIO", f: Formats | null): boolean` (per Global Constraints)
- Produces: `export type PlaysOn = "all" | "lg-only-mpeg2" | "lg-only-h265" | "lg-only-unknown" | "unchecked"`
- Produces: `export function playsOn(kind, primary: Formats | null, backup: Formats | null): PlaysOn`
  - `all` if any source qualifies.
  - `unchecked` if both sources are null.
  - Otherwise the reason from the primary: mpeg2 → `lg-only-mpeg2`, h265 → `lg-only-h265`, anything else →
    `lg-only-unknown`.
- Produces: `ChannelHealth.outsideLg?(c: { kind: "TV" | "RADIO"; source: string; backupSource: string | null }): { playsOn: PlaysOn; order: string[]; aac: (src: string) => boolean }`
  - `order` lists the qualifying sources: healthy before unchecked before unhealthy, primary before backup on ties.
  - `aac(src)` is true when that source's audio is `aac`.
- Produces: `IptvSettings = { interfaceName: string | null; maxChannels: number; phoneLiveTv: boolean }`
  - Defaults are 16 and false.
  - PUT validates `maxChannels` as int 1–64.
  - PUT keeps a field the request leaves out at its stored value. This is a settings bag, not a channel.

- [ ] **Step 1: Write the failing tests.**
  - `iptv-plays.test.ts`: the table of `sourceQualifies` and `playsOn` cases above, including radio with `mp2` →
    qualifies, and radio with audio `null` → doesn't.
  - `iptv-health.test.ts`:
    - after a poll returning `{ video: "h264", audio: "mp2" }` for P and `{ video: "mpeg2" }` for B,
      `outsideLg({ kind: "TV", source: P, backupSource: B })` gives `playsOn: "all"` and `order: [P]`;
    - `start order puts qualifying healthy sources first`: P is unhealthy h264, B is healthy h264 → `order: [B, P]`.
  - `iptv-routes.test.ts`: the admin list row has `playsOn: "unchecked"` with `noHealth`.
  - `iptv-settings.test.ts`:
    - GET defaults are `{ interfaceName: null, maxChannels: 16, phoneLiveTv: false }`;
    - PUT `{ maxChannels: 0 }` → 400;
    - PUT `{ phoneLiveTv: true }` keeps the stored `interfaceName`.
- [ ] **Step 2: Run them and watch them fail.**
  - Run: `cd backend && npx vitest run test/iptv-plays.test.ts test/iptv-health.test.ts test/iptv-routes.test.ts test/iptv-settings.test.ts`
  - Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The health readings map keeps formats next to status. Formats are not subject to the 15-min stale rule: the last
    known format stands until the next reading.
  - Every caller of `PUT /api/admin/iptv/settings` keeps working, because the console always sends `interfaceName`.
- [ ] **Step 4: Run the tests.**
  - Run: `cd backend && npx tsc --noEmit -p . 2>&1 | grep error | grep -v src/fleet/ ; npx vitest run`
  - Expected: no non-fleet type errors; all pass.
- [ ] **Step 5: Commit** with `git add -p` for `routes.ts` (outside `channelScope` hunks stay unstaged), plus the new
  files. Message: "IPTV: track stream formats, decide which channels play outside LG, HLS settings".

### Task 3: `iptv-hls` service

**Files:**
- Create: `iptv-hls/`, a copy of iptv-probe's layout:
  - `package.json` (name `iptv-hls`, the same dependencies as iptv-probe and nothing more);
  - `tsconfig.json`;
  - `src/index.ts`, `src/app.ts`, `src/ffmpeg.ts`, `src/runner.ts`;
  - `test/ffmpeg.test.ts`, `test/runner.test.ts`, `test/app.test.ts`, `test/linux.test.ts`;
  - `dev/run.sh`.

**Interfaces:**
- Produces: `export function ffmpegArgs(o: { source: string; ifaceAddress: string; kind: "TV" | "RADIO"; audioIsAac: boolean; outDir: string; testInput?: boolean }): string[]`
  - `source` is a normalised `udp://g:p` or `rtp://g:p` and is re-validated with the probe's source regex; the
    function throws otherwise.
  - The input is `udp://@<g>:<p>?localaddr=<ifaceAddress>&fifo_size=1000000&overrun_nonfatal=1` (`rtp://` likewise).
  - Then `-map 0:v:0? -map 0:a:0?`. TV gets `-c:v copy`; radio gets `-vn`.
  - Audio gets `-c:a copy` when AAC, else `-c:a aac -b:a 128k -ac 2`.
  - Then `-f hls -hls_time 4 -hls_list_size 6 -hls_flags delete_segments+omit_endlist -hls_segment_filename <outDir>/seg%d.ts <outDir>/index.m3u8`.
  - `testInput` (dev only) replaces the input with `-re -f lavfi -i testsrc2=size=1280x720:rate=25 -f lavfi -i sine=frequency=440`
    and `-c:v libx264 -preset veryfast -g 50`, since dev has no multicast.
- Produces: `export class Runner`:
  - `constructor(opts: { spawn?: SpawnFn; root: string; now?: () => number; maxChannels: number; firstSegmentMs?: number /* 10_000 */; idleMs?: number /* 60_000 */; ifaceAddress: (name: string) => string | null })`
  - `start(id: string, req: { sources: { url: string; audioIsAac: boolean }[]; kind: "TV" | "RADIO"; interfaceName: string | null }): "started" | "running" | "busy" | "no-interface"`
  - `touch(id: string): void`: resets the idle timer.
  - `state(id): "starting" | "ready" | "failed" | "stopped"`
  - `file(id: string, name: string): string | null`: the absolute path only when `name` matches
    `/^(index\.m3u8|seg\d{1,9}\.ts)$/` and the file exists.
  - `stop(id)`, `stopAll()`, `setMax(n)`, `status(): { running: number; max: number; channels: { id: string; state: string; source: string }[] }`
- Produces (HTTP on the unix socket `/run/iptv-hls/hls.sock`; the dev TCP port comes from the `IPTV_HLS_TCP_PORT` env,
  as in the probe):
  - `PUT /channels/:id` with body `{ kind, sources: [{ url, audioIsAac }], interfaceName, maxChannels }` → 200 `{ result }`.
  - `GET /channels/:id/:file`: serves the file with `Content-Type` `application/vnd.apple.mpegurl` or `video/mp2t`,
    and calls `touch`. It answers 503 with `Retry-After: 1` while starting, 410 when failed after all sources, and 404
    when stopped or the name is bad.
  - `DELETE /channels/:id` → 204.
  - `GET /status`.
- Ids match `/^[\w-]{1,64}$/`. Anything else → 400.

- [ ] **Step 1: Write the failing tests.**
  - `ffmpeg.test.ts`: exact argument arrays for TV+AAC, TV+mp2, radio and RTP. It throws for `udp://10.0.0.1:1`,
    `http://x` and a source with `;` or a space.
  - `runner.test.ts`: use a fake `spawn` returning an EventEmitter with `kill()`, which writes `index.m3u8` and
    `seg0.ts` into the folder on demand, and fake timers.
    - The first segment makes the state `ready`.
    - With no segment within 10 s, the next source is spawned. After the last source fails, the state is `failed`.
    - `a running channel whose ffmpeg exits is restarted on the next source`.
    - 60 s with no `touch` → the process is killed and the folder is removed.
    - `cap reached answers busy without touching running channels`: with `maxChannels` 1, a second channel → `busy`
      and the first is still `ready`.
    - `stopAll()` kills everything.
  - `app.test.ts`:
    - `only index.m3u8 and segN.ts are served`: `../x`, `seg1.ts.bak`, `index.m3u8%00` → 404;
    - 503 plus `Retry-After` while starting;
    - 400 for a bad id;
    - status shape.
  - `linux.test.ts`, skipped unless `process.platform === "linux"` and `ffmpeg` is on PATH:
    - ffmpeg sends an H.264/AAC test stream to `udp://239.255.42.1:5004` over loopback (`-f mpegts`);
    - the Runner, with the real spawn and `ifaceAddress` returning `127.0.0.1`, serves `index.m3u8` within 15 s;
    - the playlist lists `seg*.ts`, and the segment starts with byte `0x47`.
- [ ] **Step 2: Run them and watch them fail.**
  - Run: `cd iptv-hls && npm install && npx vitest run`
  - Expected: FAIL (modules missing).
- [ ] **Step 3: Implement.**
  - spawn uses `child_process.spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] })`.
  - stderr lines go to the journal, at most 20 lines per channel per minute.
  - Folders live under `<root>/<id>`, where root is `$RUNTIME_DIRECTORY/out` (`/run/iptv-hls/out`), which is tmpfs.
  - `interfaceName` is resolved to an IPv4 address via `os.networkInterfaces()`, as the probe does.
  - `index.ts` mirrors the probe's: socket 0600, SIGTERM → `stopAll()`.
  - `dev/run.sh` runs the service in `node:22-bookworm` with ffmpeg installed, `IPTV_HLS_TCP_PORT=4340`,
    `IPTV_HLS_TCP_HOST=0.0.0.0` and `IPTV_HLS_TEST_INPUT=1`, publishing 4340.
- [ ] **Step 4: Run the tests on macOS and on Linux.**
  - Run: `cd iptv-hls && npx tsc --noEmit -p . && npx vitest run`
  - Then run the Linux suite in Docker, as was done for iptv-probe:
    `docker run --rm -v "$PWD/iptv-hls:/src:ro" node:22-bookworm bash -c 'apt-get update -qq && apt-get install -y -qq ffmpeg >/dev/null && mkdir /app && cd /src && tar --exclude=node_modules -cf - . | tar -xf - -C /app && cd /app && npm ci --silent && npx vitest run'`
  - Expected: all pass on both. The Linux run includes `linux.test.ts`.
- [ ] **Step 5: Commit.** `git add iptv-hls && git commit -m "iptv-hls: repackage multicast channels to HLS on demand with Debian ffmpeg"`

### Task 4: Backend talks to iptv-hls

**Files:**
- Create: `backend/src/iptv/hls-client.ts`
- Modify: `backend/src/index.ts` (construct it next to `ProbeHealth`)
- Modify: `docker-compose.yml`:
  - backend env `IPTV_HLS_SOCKET_PATH: /run/iptv-hls/hls.sock`, `IPTV_HLS_URL: ${IPTV_HLS_URL:-}`;
  - volume `${IPTV_HLS_SOCKET_DIR:-/tmp/iptv-hls}:/run/iptv-hls`.
- Test: `backend/test/iptv-hls-client.test.ts`

**Interfaces:**
- Consumes: `ChannelHealth.outsideLg` (Task 2) and `getIptvSettings` (Task 2).
- Produces: `export class HlsClient` with:
  - `constructor(opts: { socketPath: string; url?: string })`;
  - `start(channel: { id: string; kind: "TV" | "RADIO" }, order: string[], aac: (src: string) => boolean, settings: IptvSettings): Promise<"started" | "running" | "busy" | "no-interface" | "down">`
    - it returns `"down"` when the service is unreachable;
  - `fetchFile(id: string, file: string): Promise<{ status: number; headers: Record<string, string>; body: Readable | null }>`
    - this streams;
  - `stop(id)`;
  - `status(): Promise<{ running: number; max: number } | null>`.
- It uses an undici `Agent` with `socketPath`, as `ProbeHealth` does, with a 2 s timeout on control calls only,
  never on file streams.

- [ ] **Step 1: Write the failing tests.** Against a real Fastify server on a temp unix socket standing in for iptv-hls:
  - `start` sends `{ kind, sources: [{ url, audioIsAac }], interfaceName, maxChannels }` in `order`;
  - `start` maps a connection refused to `"down"`;
  - `fetchFile` passes the status, `Content-Type`, `Retry-After` and body bytes through unchanged.
- [ ] **Step 2: Run them and watch them fail.** Run: `cd backend && npx vitest run test/iptv-hls-client.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Then wire `new HlsClient({ socketPath: process.env.IPTV_HLS_SOCKET_PATH ?? "/run/iptv-hls/hls.sock", url: process.env.IPTV_HLS_URL || undefined })` in `index.ts`, staging only that hunk with `git add -p`.
- [ ] **Step 4: Run the tests.** Run: `cd backend && npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit.** Message: "IPTV: backend client for iptv-hls".

### Task 5: Watch tickets, the `/live/` proxy, and HLS lists for TVs and phones

**Files:**
- Create: `backend/src/iptv/tickets.ts`
- Create: `backend/src/iptv/hls-routes.ts`
- Create: `backend/src/iptv/guest-access.ts`
- Modify: `backend/src/portal-routes.ts` (use `guest-access.ts`'s lookup for `/api/portal/status`; add `liveTv`)
- Modify: `backend/src/iptv/playback.ts` (allow guest Wi-Fi phones that pass `guestAccess`)
- Modify: `backend/src/index.ts` (register)
- Test: `backend/test/iptv-tickets.test.ts`, `backend/test/iptv-hls-routes.test.ts`, `backend/test/iptv-playback.test.ts`,
  the existing portal status test

**Interfaces:**
- Consumes: `HlsClient` (Task 4), `ChannelHealth.outsideLg` and `getIptvSettings` (Task 2), and `app.portal.lookup`
  plus `app.wifi.activeByMac` (existing).
- Produces: `export async function activeGuestSession(app: FastifyInstance, ip: string): Promise<WifiSession | null>`
  - This is exactly the session test now inlined in `/api/portal/status`: lookup → `activeByMac` → not expired → same
    IP.
- Produces: `export async function guestAccess(app, db, ip): Promise<{ ok: true; phone: boolean } | { ok: false; message: string }>`
  - Not guest Wi-Fi → `{ ok: true, phone: false }`.
  - Guest Wi-Fi with `phoneLiveTv` off or no session → "Sign in to the hotel Wi-Fi to watch TV."
    *(The switch-off case uses the same text: the page is hidden then anyway.)*
  - A session whose `method !== "CODE"` → "Live TV is for hotel guests. Ask the front desk for a Wi-Fi code."
  - Otherwise `{ ok: true, phone: true }`.
- Produces: `export class Tickets` with:
  - `constructor(now?: () => number)`;
  - `issue(channelId: string, ip: string, phone: boolean): string`
    - it evicts the oldest when the IP already has 2;
  - `check(ticket: string, ip: string): { channelId: string; phone: boolean } | null`
    - it returns null when the ticket is unknown, expired or for another IP;
  - `drop(ticket: string): void`.
- Routes:
  - `GET /api/iptv/hls/channels` → `[{ id, number, name, kind }]`
    - active channels where `outsideLg().playsOn === "all"`, ordered by number;
    - no `source` fields;
    - `Cache-Control: no-store`.
  - `GET /api/iptv/hls/guide`: the same shape as `/api/iptv/guide`, limited to those channel ids.
  - `POST /api/iptv/watch {channelId}`, which returns:
    - 200 `{ url: "/live/<t>/index.m3u8" }`;
    - 404 for an unknown, inactive or not-playable channel;
    - 403 with `guestAccess`'s message;
    - 503 `{ message: "This channel is busy right now. Try another channel." }` on busy;
    - 503 `{ message: "This channel isn't available right now." }` on down or no-interface.
    - It is rate limited at 30 per IP per minute, using the same limiter style as `playback.ts`.
  - `GET /live/:ticket/:file`:
    - `file` must match `/^(index\.m3u8|seg\d{1,9}\.ts)$/`, else 404, without calling `HlsClient`;
    - `check()` failing → 403;
    - for a phone ticket, `guestAccess` is re-checked at most every 30 s per ticket, and failing it → 403 and the ticket
      is dropped;
    - otherwise `fetchFile` is streamed through.
- Phone gating applies to all four routes and to `POST /api/iptv/playback` (Project 2's guest-Wi-Fi 403 there becomes
  `guestAccess`). The existing `/api/iptv/channels` and `/api/iptv/guide` keep refusing guest Wi-Fi.
- `/api/portal/status` adds `liveTv: boolean`, true when online with a CODE session and `phoneLiveTv` is on.

- [ ] **Step 1: Write the failing tests.**
  - `iptv-tickets.test.ts`:
    - issue and check round-trip;
    - `ticket from another IP is 403` (check returns null);
    - expiry at 6 h for TV and 2 h for phone, at the exact boundary;
    - a third ticket for one IP evicts the first.
  - `iptv-hls-routes.test.ts` with fake `HlsClient`, health and portal:
    - lists hide `source` and non-playable channels;
    - the guest-Wi-Fi matrix: off → 403 sign-in; no session → 403 sign-in; TERMS → 403 hotel-guests; CODE → 200;
    - a TV-network IP gets 200;
    - watch maps `busy` and `down` to the exact 503 messages;
    - `bad file names never reach the service`: `/live/t/..%2f..%2fetc%2fpasswd`, `seg1.mp4` → 404 and `fetchFile` not
      called;
    - an ended session stops a phone ticket within 30 s (fake clock);
    - 31 watch requests in a minute → 429.
  - `iptv-playback.test.ts`: a guest-Wi-Fi phone with a CODE session can report (204); without one → 403.
  - Portal status: `liveTv` is true only for CODE with the switch on.
- [ ] **Step 2: Run them and watch them fail.** Run: `cd backend && npx vitest run test/iptv-tickets.test.ts test/iptv-hls-routes.test.ts test/iptv-playback.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, reusing the guest-Wi-Fi decision from `guestAccess` in both playback and the HLS routes.
- [ ] **Step 4: Run the tests.** Run: `cd backend && npx tsc --noEmit -p . 2>&1 | grep error | grep -v src/fleet/ ; npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit** with `git add -p` for shared files. Message: "IPTV: watch tickets, /live/ proxy and HLS lineup for Samsung, Android TV and phones".

### Task 6: `appliance-hls` class setting, HLS tuner, and Live TV on Samsung and Android TV

**Files:**
- Modify: `backend/src/tv/schema.ts:47`: `liveTv: z.enum(["lg-native", "appliance-hls", "off"])`
- Modify: `cms/app/components/tv/ClassEditor.tsx` (three options, exact labels)
- Modify: `tv-landing/src/types/tvHome.ts` (`liveTv` union)
- Modify: `tv-landing/src/App.tsx`: the `iptv` view renders `IptvView` for `lg-native` and `appliance-hls`
- Create: `tv-landing/src/tuner/hls.ts`
- Modify: `tv-landing/src/views/IptvView.tsx` (an `hls` prop chooses the list URL and the tuner)
- Modify: `tv-landing/package.json` (add `hls.js`, a pinned exact version, MIT)
- Test: `tv-landing/src/__tests__/tuner.test.ts`, `tv-landing/src/__tests__/IptvView.test.tsx`, `backend/test/tv-*.test.ts`
  where `liveTv` is validated

**Interfaces:**
- Produces: `export function createHlsTuner(opts?: { fetchTicket?: (channelId: string) => Promise<string>; mount?: HTMLElement; controls?: boolean }): Tuner & { lastMessage: string | null }`
  - `tune(channelId)` treats its argument as a channel id. It posts `/api/iptv/watch`, then plays the returned URL in a
    full-screen `<video class="iptv-video">` appended to `mount` (default `document.body`).
  - Native HLS is used when `video.canPlayType("application/vnd.apple.mpegurl")`. Otherwise `hls.js` is loaded with a
    dynamic `import("hls.js")`.
  - It emits `playing` on the first `playing` event, with `source` set to the channel id.
  - It emits `failed` with `no_signal` when there's no progress within 10 s, or on a fatal hls.js error after one ticket
    refresh.
  - It emits `failed` with `tune_failed` on a watch 503 or 404. The 503 message text is exposed through
    `lastMessage`.
  - It has the same one-answer-per-tune guard as the hcap tuner.
- In `IptvView`:
  - with `hls`, the lineup comes from `/api/iptv/hls/channels`;
  - each row is mapped to `{ ...row, source: row.id, backupSource: null, preferred: "primary" }`, so the existing tune,
    fallback and report logic run unchanged;
  - an empty list shows "Live TV isn't available on this TV yet.";
  - the unavailable screen shows `tuner.lastMessage` when it's set, otherwise the existing copy.

- [ ] **Step 1: Write the failing tests.**
  - Backend: a class with `liveTv: "appliance-hls"` validates and resolves.
  - `tuner.test.ts`: with a fake `fetchTicket` and a stubbed `HTMLVideoElement.canPlayType` returning `"maybe"`:
    - tune sets `video.src` to the URL;
    - a dispatched `playing` event emits `{ type: "playing", source: "c1" }`;
    - 10 s without progress → `no_signal`;
    - a watch 503 → `tune_failed` with `lastMessage` "This channel is busy right now. Try another channel.";
    - `stop()` removes the video.
  - `IptvView.test.tsx`: with `liveTv: "appliance-hls"`:
    - the list fetches `/api/iptv/hls/channels`;
    - Enter tunes `"c1"`;
    - an empty list shows the exact copy;
    - App wiring renders the list for `appliance-hls`.
- [ ] **Step 2: Run them and watch them fail.** Run: `cd tv-landing && npx vitest run`, then `cd backend && npx vitest run`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the checks.**
  - Run: `cd tv-landing && npx vitest run && npx vite build --outDir /private/tmp/claude-501/-Users-subinbasnet-Desktop-casting-platform/8280d80f-8f7c-4f1b-b18a-0f29589372ea/scratchpad/tv-build`
  - Run: `cd ../backend && npx vitest run`
  - Run: `cd ../cms && npx tsc --noEmit 2>&1 | grep error | grep -v "app/fleet/\|app/tablet/demo"`
  - Expected: all pass. hls.js is in its own lazy chunk.
- [ ] **Step 5: Commit** (`git add -p` for `IptvView.tsx` and `tvHome.ts`). Message: "TV: appliance HLS Live TV for Samsung and Android TV".

### Task 7: Phone page and portal link

**Files:**
- Create: `tv-landing/src/views/PhoneLiveView.tsx` (`?view=live`)
- Modify: `tv-landing/src/App.tsx` (route)
- Modify: `tv-landing/src/views/PortalView.tsx` (a "Watch hotel TV" link to `?view=live` when `status.liveTv`)
- Test: `tv-landing/src/__tests__/PhoneLiveView.test.tsx`, the existing PortalView test

**Interfaces:**
- Consumes: `/api/iptv/hls/channels`, `/api/iptv/hls/guide` and `createHlsTuner({ mount, controls: true })` (Task 6).
- The phone layout:
  - a single column;
  - a header "Hotel TV";
  - rows with number, name and now/next;
  - tap → the player area at the top, with native controls, playing that channel;
  - one stream at a time, since tuning stops the previous one.
- On a 403 from the list: show the response's `message` and no list.

- [ ] **Step 1: Write the failing tests.**
  - The list renders without any `udp://` text.
  - A tap tunes that channel id.
  - A 403 with "Live TV is for hotel guests. Ask the front desk for a Wi-Fi code." shows exactly that.
  - PortalView shows "Watch hotel TV" only when `liveTv: true`.
- [ ] **Step 2: Run them and watch them fail.** Run: `cd tv-landing && npx vitest run`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Run: `cd tv-landing && npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit.** Message: "Guest phones: hotel TV page linked from the Wi-Fi portal".

### Task 8: Console, with the "Plays on" column, HLS settings and streaming status

**Files:**
- Modify: `cms/app/components/iptv/IptvPanel.tsx`
- Modify: `backend/src/iptv/routes.ts` (the admin lineup adds `streaming: { running, max } | null` from `HlsClient.status()`)
- Test: `backend/test/iptv-routes.test.ts`

**Interfaces:**
- Consumes: `playsOn` (Task 2) and `HlsClient.status()` (Task 4).
- Labels:
  - `all` → "All screens"
  - `lg-only-mpeg2` → "LG only (MPEG-2 video)"
  - `lg-only-h265` → "LG only (H.265 video)"
  - `lg-only-unknown` → "LG only (unknown video)"
  - `unchecked` → "Not checked yet"
- Settings form:
  - "Channels streaming at once" (number, 1–64);
  - "Live TV on guests' phones" (checkbox).
  It is saved with the existing settings PUT, sending all three fields.
- Status line: "Streaming {running} of {max} channels." When `streaming` is null: "The streaming service isn't
  answering."

- [ ] **Step 1: Write the failing test.** The admin lineup includes `streaming` from a fake `status()`, and `null` when it rejects.
- [ ] **Step 2: Run it and watch it fail.** Run: `cd backend && npx vitest run test/iptv-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the backend part and the console UI.**
- [ ] **Step 4: Run the checks.** Run: `cd backend && npx vitest run && cd ../cms && npx tsc --noEmit 2>&1 | grep error | grep -v "app/fleet/\|app/tablet/demo"`. Expected: pass and no errors.
- [ ] **Step 5: Commit** (`git add -p` for `routes.ts` and `IptvPanel.tsx`). Message: "Console: Plays on, HLS settings and streaming status".

### Task 9: Hotel TV exempt from Wi-Fi plan speed limits

**Files:**
- Modify: `portal-service/src/generators.ts` (`tcSetupCommands`, `tcAddDevice`)
- Test: the existing portal-service generators test

**Interfaces:**
- Consumes: `GuestNet.gatewayIp` and `GuestNet.guestIf` (existing).
- Adds one filter to the `net.guestIf` root, after the `1:1` class:
  `tc filter add dev <guestIf> parent 1: protocol ip prio 1 u32 match ip src <gatewayIp>/32 match ip sport 4000 0xffff flowid 1:1`
  - Device filters use `prio` = host part, which is ≥ 2, so this filter is checked first.
  - Only the download side changes. Uploads from phones to port 4000 are tiny and stay shaped.
- `tcAddDevice` throws if `classMinor` gives 1 for a guest IP, since prio 1 is now reserved for this filter.

- [ ] **Step 1: Write the failing tests.**
  - `tcSetupCommands` contains that exact command, after the `1:1` class.
  - `tcAddDevice` for the `.1` address throws.
- [ ] **Step 2: Run them and watch them fail.** Run: `cd portal-service && npx vitest run`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Run: `cd portal-service && npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit.** Message: "Guest Wi-Fi: hotel TV from the appliance bypasses plan speed limits".

### Task 10: Ship iptv-hls in the appliance image, and the boot test

**Files:**
- Modify: `os-image/live-build-config/config/package-lists/hotel-gateway.list.chroot` (add `ffmpeg`)
- Modify: `os-image/build.sh`:
  - stage `iptv-hls` exactly like iptv-probe (lines 144–154);
  - add the sed for `IPTV_HLS_SOCKET_DIR`;
  - add the bind-mount check (like the iptv-probe ones).
- Create: `iptv-hls/deploy/iptv-hls.service`, a copy of `iptv-probe/deploy/iptv-probe.service` with:
  - `RuntimeDirectory=iptv-hls`;
  - `ExecStart=/usr/bin/node /opt/iptv-hls/dist/index.js`;
  - `Environment=IPTV_HLS_SOCKET_PATH=/run/iptv-hls/hls.sock`;
  - `KillMode=control-group`, `MemoryMax=1G`, `CPUQuota=200%` and `TasksMax=256`.
- Modify: `os-image/qemu-test.sh`:
  - a check that `iptv-hls` is active, that `/run/iptv-hls/hls.sock` answers `/status` with `"max"`, and that
    `ffmpeg -version` runs;
  - the same "keep the last attempt" pattern as the probe check.
- Modify: the IPTV operator notes in `docs/`. Add one paragraph: "Plays on", the phone switch, and that only H.264
  channels stream to Samsung, Android TV and phones.

- [ ] **Step 1: Write the qemu check.** The failing check is the boot test itself; it can't run before the image has
  the service.
- [ ] **Step 2: Build the image.**
  - Run: `/usr/bin/caffeinate -i /bin/bash ./os-image/build.sh --authorized-keys <scratchpad>/qemu_key.pub --env-file .env.example > <scratchpad>/image-build-p3.log 2>&1` (about 50 min; run in the background).
  - Expected: exit 0.
- [ ] **Step 3: Boot test.**
  - Copy the key to `"$R/.qemu_key_tmp"`.
  - Run `bash os-image/qemu-test.sh /root/k` in `debian:bookworm-slim` with qemu and the repo at `/repo`.
  - Delete the key afterwards.
  - Expected: ALL CHECKS PASSED. A reboot-wait timeout on a slow run gets one retry before suspecting anything.
- [ ] **Step 4: Commit.** `git add` the listed files (not `build 2.sh` or other " 2" copies). Message: "Appliance: ship iptv-hls and ffmpeg; boot test checks them".
