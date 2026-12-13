# Live TV Conversion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** MPEG-2 and H.265 Live TV channels play on Samsung, Android TV and phones by converting them to H.264 on the appliance, on hardware when present, in software otherwise.

**Architecture:** The backend decides, per channel, which sources to try and whether each is copied or converted (`outsideLg`). It sends that to iptv-hls with every start. iptv-hls detects a VAAPI encoder once at startup, builds the ffmpeg arguments for copy, software conversion or hardware conversion, and enforces a separate cap on conversions. The TV player waits longer for a converted channel's first segment, and the console shows and controls all of this.

**Tech Stack:** TypeScript, Node 22, Fastify, zod, Prisma/PostgreSQL, vitest, ffmpeg 5.1 (Debian bookworm), React (Next.js console), Vite (TV app), systemd, live-build.

**Spec:** `docs/superpowers/specs/2026-12-14-live-tv-conversion-design.md`

## Global Constraints

- Branch: work on a new branch `live-tv-conversion` cut from `live-iptv`. Never touch files named `* 2.*`, untracked `os-image/.../includes.chroot` files, or the os-image pms-service staging.
- Converted output: H.264 High profile, level 4.1, yuv420p, at most 1080 lines keeping aspect ratio, keyframe every 2 s (`-force_key_frames "expr:gte(t,n_forced*2)"`), no scene-cut keyframes, audio as today (AAC 128k stereo unless already AAC).
- De-interlace only interlaced frames: software `bwdif=mode=send_frame:deint=interlaced`; hardware `deinterlace_vaapi=auto=1`.
- Hardware = VAAPI on `/dev/dri/renderD128`, detected by a one-frame `h264_vaapi` test encode with a 5 s limit at service start.
- Automatic conversion cap: 8 with hardware; with software `max(1, floor(os.availableParallelism() / 2))`. Console setting "Converted channels at once": `"auto"` (default) or 0–32. 0 = conversion off hotel-wide.
- First-segment limit: 12 s for a conversion, 10 s for copy. TV player cold-start and recovery deadline: 20 s when the watch answer says `converted: true`, else 10 s.
- Guest-facing text is unchanged ("This channel is busy right now. Try another channel."). Guest screens are English only.
- Console copy, verbatim: "All screens (converted)"; "LG only (MPEG-2 video, conversion off)"; "LG only (H.265 video, conversion off)"; "Convert for Samsung, Android TV and phones"; "Converted channels at once"; "Automatic"; status line "Streaming X of Y channels to N viewers. Converting C of M (hardware)." or "(software)".
- No new npm dependencies. Image packages added: `intel-media-va-driver-non-free`, `i965-va-driver`, `mesa-va-drivers`, `vainfo`.
- Test commands: iptv-hls `cd iptv-hls && npx vitest run && npx tsc --noEmit`; backend `cd backend && npx vitest run ; npx tsc --noEmit 2>&1 | grep error | grep -v "src/fleet/\| 2\.ts"`; tv-landing `cd tv-landing && npx vitest run`; cms `cd cms && npx tsc --noEmit 2>&1 | grep error | grep -v "app/fleet/\|app/tablet/demo\| 2\.tsx"`.

## Plan decisions (the spec leaves these open or cannot be built as written)

- **Bitrate.** The spec's bitrate ladder by output height needs the input height, which nobody knows before ffmpeg runs (the probe reports codecs only). Instead: software `-crf 21 -maxrate 7500k -bufsize 10M`; hardware `-rc_mode VBR -b:v 5M -maxrate 7500k -bufsize 10M`. This keeps the spec's ceiling (5 Mbps × 1.5 for 1080 lines), and SD pictures come out lower in software on their own.
- **Hardware fault.** A hardware fault switches the whole service to software (`encoder: "software"`, `encoderReason: "The hardware encoder failed on a channel; using software until the service restarts."`), not only that channel. The faulted channel restarts on the same source in software at once, and that restart is never refused for capacity. A single flag is simpler than a per-channel set. It is also safer: the automatic cap drops to the software number, so a broken encoder can't pile 8 software conversions onto a small CPU.
- **Hardware-fault test.** A stderr line matching `/vaapi|hwupload|hw_?device|renderD|Failed to (initiali[sz]e|create).*(device|encoder|filter)/i` on a hardware run, followed by that process exiting, is a hardware fault. Any other exit or timeout is a source problem and moves on to the next source, as today.

## Review Focus

1. **Lineup:** a channel whose only sources are MPEG-2 and whose switch is on, with "Converted channels at once" set to 0. It must not appear in the Samsung/phone lineup or guide, and must show "LG only (MPEG-2 video, conversion off)" in the console (Task 3 test `cap 0 makes convertible channels LG-only`).
2. **Cap check:** a channel whose primary is H.264 and whose backup is MPEG-2 starts as copy with no conversion-cap check. When it fails over to the backup it converts, and is never refused (Task 2 test `failover to a converting backup is not refused at the cap`).
3. **Counting:** with conversions at the cap, a copied channel still starts. Conversions count toward both `maxChannels` and `maxConversions` (Task 2 test `copy channels are not limited by the conversion cap`).
4. **Old services:** a backend talking to an older iptv-hls whose `/status` lacks the new fields. The console must still show the "Streaming X of Y" line without the "Converting" part, and must not crash (Task 5 test `status line without conversion fields`).
5. **Old players:** a TV app build that receives the new `{ url, converted }` watch answer must keep working. `converted` is an extra field; `url` is unchanged (Task 4 test `watch answer keeps url and adds converted`).

---

### Task 1: ffmpeg arguments for conversion (iptv-hls)

**Files:**
- Modify: `iptv-hls/src/ffmpeg.ts`
- Test: `iptv-hls/test/ffmpeg.test.ts`

**Interfaces:**
- Produces: `ffmpegArgs(o: { source; ifaceAddress; kind; audioIsAac; outDir; testInput?; startNumber?; video?: "copy" | "convert"; encoder?: "hardware" | "software" }): string[]`. `video` defaults to `"copy"` and `encoder` to `"software"`, so existing callers are unchanged. Also `encoderTestArgs(): string[]`, the one-frame VAAPI test encode, which writes to `-f null -`.
- Also produces `HW_FAULT: RegExp`, the pattern in "Plan decisions", exported for the runner.

- [ ] **Step 1: Write the failing tests** in `describe("ffmpegArgs")`:
  - `software conversion de-interlaces, scales and encodes H.264 high`: with `video: "convert"` on TV, args contain `-vf` whose value includes `bwdif=mode=send_frame:deint=interlaced` and `scale=-2:'min(ih,1080)'` and ends with `format=yuv420p`. Args also contain the pairs `["-c:v","libx264"]`, `["-preset","veryfast"]`, `["-profile:v","high"]`, `["-level","4.1"]`, `["-crf","21"]`, `["-maxrate","7500k"]`, `["-bufsize","10M"]`, `["-sc_threshold","0"]`, and `["-force_key_frames","expr:gte(t,n_forced*2)"]`. Args do not contain `"copy"` after `-c:v`.
  - `hardware conversion uses VAAPI on renderD128`: with `encoder: "hardware"`, args contain `-init_hw_device` with `vaapi=va:/dev/dri/renderD128` before `-i`, and `["-filter_hw_device","va"]`. The `-vf` value contains `hwupload`, `deinterlace_vaapi=auto=1` and `scale_vaapi`. Args contain the pairs `["-c:v","h264_vaapi"]`, `["-rc_mode","VBR"]`, `["-b:v","5M"]` and `["-maxrate","7500k"]`.
  - `copy stays copy`: the existing "TV with AAC copies both" case also passes with `video: "copy", encoder: "hardware"` (hardware is ignored for copy).
  - `radio never converts`: `kind: "RADIO", video: "convert"` still has `-vn` and no `-c:v`.
  - `HW_FAULT matches device errors, not source errors`: it matches `"[AVHWDeviceContext @ 0x1] Failed to initialise VAAPI connection"` and `"Failed to create a VAAPI encoder"`. It does not match `"udp://@239.1.1.1:5000: Connection timed out"` or `"Invalid data found when processing input"`.
- [ ] **Step 2: Run** `cd iptv-hls && npx vitest run test/ffmpeg.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the conversion branches in `ffmpegArgs`, plus `encoderTestArgs` and `HW_FAULT`. The hardware chain may decode in software and upload with `format=nv12,hwupload`. `testInput` with `video: "convert"` uses the same conversion args, so the dev runner exercises them.
- [ ] **Step 4: Run** the same command. Expected: PASS, along with all the older ffmpeg tests.
- [ ] **Step 5: Commit** `iptv-hls: ffmpeg arguments for software and VAAPI conversion to H.264`.

### Task 2: Encoder detection, conversion cap and hardware fallback (iptv-hls)

**Files:**
- Create: `iptv-hls/src/encoder.ts`
- Modify: `iptv-hls/src/runner.ts`, `iptv-hls/src/app.ts`, `iptv-hls/src/index.ts`
- Test: `iptv-hls/test/runner.test.ts`, `iptv-hls/test/app.test.ts`, `iptv-hls/test/encoder.test.ts`

**Interfaces:**
- Consumes: `ffmpegArgs`, `encoderTestArgs` and `HW_FAULT` from Task 1.
- Produces:
  - `detectEncoder(run?: (args: string[], timeoutMs: number) => { status: number | null; stderr: string }, exists?: (p: string) => boolean): { encoder: "hardware" | "software"; reason?: string }`. There are three reasons:
    - when the render node is missing: `"No video hardware found."`
    - when the test encode fails: `"The video hardware can't encode H.264."`
    - when the test encode times out: `"The video hardware didn't answer in time."`
  - `StartRequest.sources[]` gains `video: "copy" | "convert"`.
  - Runner options gain `encoder?: { encoder; reason? }` (default software, no reason) and `cores?: number` (default `os.availableParallelism()`). The runner gains `setMaxConversions(n: number | "auto"): void`.
  - `status()` gains `encoder`, `encoderReason?`, `converting: number` and `maxConversions: number` (resolved). Each status channel gains `converted: boolean`.
  - PUT body gains `maxConversions: z.union([z.literal("auto"), z.number().int().min(0).max(32)])`, optional with default `"auto"`, so an older backend still works.

- [ ] **Step 1: Write failing tests.**
  - encoder.test: `no render node → software with "No video hardware found."`; `test encode exit 0 → hardware`; `exit 1 → software "The video hardware can't encode H.264."`; `status null (timeout) → software "The video hardware didn't answer in time."`; the runner fake is called with `encoderTestArgs()` and `5000`.
  - runner.test:
    - `a converting channel spawns conversion args and counts as converting`: `sources: [{ url, audioIsAac: false, video: "convert" }]` → spawned args contain `libx264`, and `status().converting === 1` with `channels[0].converted === true`.
    - `the conversion cap answers busy for a new conversion`: `setMaxConversions(1)`, one conversion running, then a second conversion → `"busy"` with no spawn.
    - `copy channels are not limited by the conversion cap`: with `setMaxConversions(0)`, a copy start → `"started"`.
    - `auto resolves to 8 on hardware and floor(cores/2) (min 1) on software`: `encoder hardware` → `status().maxConversions === 8`; software with `cores: 4` → 2; software with `cores: 1` → 1.
    - `failover to a converting backup is not refused at the cap`: sources are copy then convert, with `setMaxConversions(0)`. The first process exits, so the second source spawns with conversion args.
    - `a hardware fault restarts the same source in software and switches the service to software`: hardware encoder; the fake process emits the stderr line `Failed to initialise VAAPI connection` and then exits. The next spawn is for the same source URL with `libx264`. `status().encoder === "software"` and `encoderReason` is the plan text.
    - `a non-hardware exit on hardware moves to the next source and keeps hardware`.
    - `conversions get 12 s for the first segment, copy 10 s`: fake timers. A conversion with no playlist is still the same process at 11 s and is replaced after 12 s.
  - app.test:
    - `PUT accepts maxConversions and video, and defaults both`: a body without them starts as copy with auto.
    - `PUT rejects maxConversions 33 and video "x" with 400`.
    - `/status carries encoder, converting and maxConversions`.
- [ ] **Step 2: Run** `cd iptv-hls && npx vitest run`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `detectEncoder` uses `spawnSync("ffmpeg", args, { timeout })`; it is the default `run`.
  - In the runner, a channel is converting when its current source has `video === "convert"`.
  - `start` refuses a new channel whose first source converts when `converting >= resolvedMax`. The existing `maxChannels`, free-space and starting-reserve checks stay. Failover through `launch` never checks the cap.
  - Watch stderr lines for `HW_FAULT` while the encoder is hardware. On that process's exit, set the service to software and relaunch the same index instead of `index++`.
  - The first-segment timer uses 12 000 ms for a converting source, else `firstSegmentMs`.
  - `index.ts` calls `detectEncoder()` once before building the runner, logs the result, and passes it in.
  - `app.ts` calls `runner.setMaxConversions(body.maxConversions)` on each PUT.
- [ ] **Step 4: Run** `cd iptv-hls && npx vitest run && npx tsc --noEmit`. Expected: all PASS (1 skipped on macOS), and tsc is clean.
- [ ] **Step 5: Commit** `iptv-hls: detect a VAAPI encoder, cap conversions, fall back to software on a hardware fault`.

### Task 3: Which channels convert (backend data, plays, health)

**Files:**
- Create: `backend/prisma/migrations/20261214120000_iptv_convert/migration.sql`
- Modify: `backend/prisma/schema.prisma` (`IptvChannel.convert Boolean @default(true)`), `backend/src/iptv/plays.ts`, `backend/src/iptv/health.ts`, `backend/src/iptv/routes.ts` (the `ChannelHealth` type, `noHealth`, channel zod schema `convert: z.boolean().optional()` (create default true), the admin list's `playsOn`), `backend/src/iptv/settings.ts`
- Test: `backend/test/iptv-health.test.ts`, `backend/test/iptv-settings.test.ts`, `backend/test/iptv-routes.test.ts` (or the existing admin-routes test file for IPTV)

**Interfaces:**
- Produces:
  - `PlaysOn` gains `"all-converted" | "lg-only-mpeg2-off" | "lg-only-h265-off"`.
  - `playsOn(kind, primary, backup, convert: boolean): PlaysOn`.
  - `export const convertible = (f: Formats | null) => f?.video === "mpeg2" || f?.video === "h265"`.
  - `export const playsOutsideLg = (p: PlaysOn) => p === "all" || p === "all-converted"`.
  - `ChannelHealth.outsideLg(c: { kind; source; backupSource; convert: boolean })` returns `{ playsOn, order: string[], aac(src): boolean, convert(src): boolean }`. Here `convert` is the effective switch: `channel.convert && settings.maxConversions !== 0`.
  - `IptvSettings.maxConversions: "auto" | number` (0–32; default `"auto"`). Its validation message: "Choose Automatic or a whole number from 0 to 32".

- [ ] **Step 1: Write failing tests** in iptv-health.test:
  - `an MPEG-2 channel with conversion on plays everywhere, converted`: `outsideLg({ kind: "TV", source: P(mpeg2), backupSource: null, convert: true })` → `playsOn "all-converted"`, `order [P]`, `convert(P) === true`.
  - `an H.264 backup wins over an MPEG-2 primary`: P is mpeg2 and B is h264 → `playsOn "all"`, `order[0] === B`, `convert(B) === false`.
  - `copy sources come first, then convertible, health-ranked within each`.
  - `cap 0 makes convertible channels LG-only`: `convert: false` with an mpeg2 source → `"lg-only-mpeg2-off"`; h265 → `"lg-only-h265-off"`; `order` is empty.
  - `unknown video never converts`: `video: "other"` with `convert: true` → `"lg-only-unknown"`.
  - `radio unchanged`.

  In iptv-settings.test:
  - `maxConversions defaults to auto, accepts 0..32 and auto, rejects 33 and -1 with the message`.

  In the IPTV admin routes test:
  - `a new channel defaults convert to true; update can turn it off`.
  - `the admin list reports all-converted`.
- [ ] **Step 2: Run** `cd backend && npx vitest run test/iptv-health.test.ts test/iptv-settings.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The migration is `ALTER TABLE "IptvChannel" ADD COLUMN "convert" BOOLEAN NOT NULL DEFAULT true;`. Run `npx prisma generate`.
  - Update existing `outsideLg` callers and the test doubles: `backend/test/iptv-hls-routes.test.ts` line ~24 gains `convert: () => false`.
  - In the admin list, `routes.ts` passes `convert: row.convert && settings?.maxConversions !== 0`.
- [ ] **Step 4: Run** the backend test command. Expected: all PASS, and tsc is clean.
- [ ] **Step 5: Commit** `Live TV: choose copy or conversion per source; per-channel switch and hotel-wide cap`.

### Task 4: Start conversions and tell the player (backend HLS routes, TV player)

**Files:**
- Modify: `backend/src/iptv/hls-client.ts`, `backend/src/iptv/hls-routes.ts`, `tv-landing/src/tuner/hls.ts`
- Test: `backend/test/iptv-hls-client.test.ts`, `backend/test/iptv-hls-routes.test.ts`, `tv-landing/src/__tests__/tuner.test.ts`

**Interfaces:**
- Consumes: `outsideLg(...).convert`, `playsOutsideLg` and `IptvSettings.maxConversions` from Task 3.
- Produces:
  - `HlsClient.start(channel, order, aac, settings, convert: (src) => boolean)`. It sends `sources[].video` and `maxConversions`.
  - `HlsClient.status()` returns the extended status type, with all new fields optional.
  - The watch answer is `{ url, converted: boolean }`.
  - The TV `fetchTicket` may resolve to `string | { url: string; converted?: boolean }`.

- [ ] **Step 1: Write failing tests.**
  - hls-client: `start sends video per source and maxConversions`. The PUT body sources are `[{ url, audioIsAac, video: "convert" }]` and `maxConversions: "auto"`.
  - hls-routes:
    - `watch answer keeps url and adds converted`: the double's `convert` returns true for the first source → `{ url: /^\/live\/.+\/index\.m3u8$/, converted: true }`.
    - `all-converted channels appear in the lineup and guide and can be watched`.
    - `turning a channel's conversion off ends its playlist`: `index.m3u8` → 404 once the double reports `lg-only-mpeg2-off`.
    - The lineup query selects `convert`.
  - tuner:
    - `a converted channel gets 20 s to start`: `fetchTicket` resolves `{ url, converted: true }`, and no `playing` event arrives. There is no failure at 15 s, and a failure at 20 s.
    - `a plain string ticket still uses 10 s`.
- [ ] **Step 2: Run** `cd backend && npx vitest run test/iptv-hls-client.test.ts test/iptv-hls-routes.test.ts` and `cd tv-landing && npx vitest run src/__tests__/tuner.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The routes call `outsideLg({ ...channel, convert: channel.convert && settings.maxConversions !== 0 })`. Read settings once per request.
  - Replace every `playsOn === "all"` / `!== "all"` in hls-routes with `playsOutsideLg`.
  - `converted = plan.convert(plan.order[0])`.
  - In the tuner, keep `converted` for the current tune. Both the cold-start deadline and the recovery deadline use 20 000 ms when it is true.
- [ ] **Step 4: Run** the backend and tv-landing test commands, plus `npx vite build --outDir <scratchpad>/tv-build`. Expected: PASS, and the build succeeds.
- [ ] **Step 5: Commit** `Live TV: start conversions on iptv-hls and give converted channels 20 s to start`.

### Task 5: Console

**Files:**
- Modify: `backend/src/iptv/routes.ts` (the admin list's `streaming` gains `converting`, `maxConversions`, `encoder` and `encoderReason` from `/status` when present), `cms/app/components/iptv/IptvPanel.tsx`
- Test: the backend IPTV admin routes test

**Interfaces:**
- Consumes: the status fields from Task 2 (through `HlsClient.status()`, Task 4), `PlaysOn` from Task 3, and `IptvSettings.maxConversions`.
- Produces: `streaming: { running, max, viewers?, converting?, maxConversions?, encoder?, encoderReason? } | null`.

- [ ] **Step 1: Write failing backend tests.**
  - `the admin list carries conversion status`: the `hls.status()` double returns `{ running: 3, max: 16, converting: 1, maxConversions: 8, encoder: "hardware" }`, and `streaming` includes those values.
  - `status line without conversion fields`: an old-shape status gives `streaming` without them, with no throw.
- [ ] **Step 2: Run** the test. Expected: FAIL.
- [ ] **Step 3: Implement** the backend passthrough and the console:
  - `PLAYS_ON` gains the three labels from Global Constraints. The `all-converted` cell gets `title` "Converted on the appliance (hardware)" or "(software)" from `streaming.encoder`, when known.
  - The channel editor gets a toggle "Convert for Samsung, Android TV and phones" for TV channels only, default on. It is sent as `convert`.
  - Settings get "Converted channels at once": a select with "Automatic" plus 0–32. The Automatic option reads "Automatic (N)" when `streaming.maxConversions` is known. It is sent as `maxConversions`.
  - The status line appends ` Converting C of M (hardware).` or `(software)` when `converting` is present. When `encoder === "software"` and `encoderReason` is set, the reason follows in a muted line.
- [ ] **Step 4: Run** the backend tests and the cms tsc command. Expected: PASS and clean. Open the console in the dev stack and check the new controls render. If the dev stack can't run, say so in the report.
- [ ] **Step 5: Commit** `Console: conversion switch, cap setting and conversion status for Live TV`.

### Task 6: Appliance image, real conversion test and docs

**Files:**
- Modify: `os-image/live-build-config/config/package-lists/hotel-gateway.list.chroot` (add the four packages next to `ffmpeg`), `iptv-hls/deploy/iptv-hls.service`, `iptv-hls/test/linux.test.ts`, `os-image/qemu-test.sh`, `docs/RUNNING_AND_TESTING.md`

- [ ] **Step 1: Write the Linux tests** (they run only where ffmpeg exists, as today), in `linux.test.ts`:
  - `converts an interlaced MPEG-2 multicast to H.264 HLS`: the sender encodes `testsrc2=size=720x576:rate=25` with `-c:v mpeg2video -flags +ilme+ildct -top 1`. The runner starts it with `video: "convert"` on software. Within 15 s, `index.m3u8` exists and `ffprobe` on the first segment reports `codec_name=h264` and `height=576`.
  - `converts H.265 to H.264`: the same check with a `libx265` sender at 1280x720.
  - Record the measured CPU and private memory for one software conversion from `/proc/<ffmpeg pid>/status` (VmRSS) and `ps -o %cpu` after 30 s. Write them in the report.
- [ ] **Step 2: Run** them in Docker the same way Project 3's Linux test ran: `node:22-bookworm` with `apt-get install ffmpeg`. This downloads Debian packages, so the controller must get the user's go-ahead first. Expected: PASS.
- [ ] **Step 3: Update the unit.** Add `PrivateDevices=no`, `SupplementaryGroups=render video`, and a comment with the measured per-conversion memory. Re-size `MemoryMax` so the default 16 channels plus an automatic 8 conversions fit (copy ~60 MB each plus measured conversion memory each, rounded up). Keep `TasksMax=1024` unless the measurement says otherwise.
- [ ] **Step 4: QEMU test.** After the existing iptv-hls check, assert that `curl -sf --unix-socket /run/iptv-hls/hls.sock http://localhost/status` has `"encoder":"software"` and a non-empty `encoderReason` (QEMU has no render node), and that `vainfo --version` runs. PASS/FAIL style matches the neighbouring checks. Run `bash -n os-image/qemu-test.sh`.
- [ ] **Step 5: Docs.** Add a "Converted channels" paragraph to the Live TV section of `docs/RUNNING_AND_TESTING.md`. It covers: what converts; hardware vs software; the automatic cap; how to turn conversion off; that a first tune can take a few seconds longer; and that the hardware path is not verified on real hardware.
- [ ] **Step 6: Commit** `Appliance: video drivers for hardware conversion, real conversion test, unit sizing and docs`.
