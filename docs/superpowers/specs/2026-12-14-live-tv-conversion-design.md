# Live TV conversion: MPEG-2 and H.265 channels on Samsung, Android TV and phones

Stacks on `live-iptv`. Extends `docs/superpowers/specs/2026-12-13-appliance-hls-live-tv-design.md`, which left
re-encoding out ("may come later for a few channels, behind a cap"). This design lifts that non-goal.

## Why

Many hotel headends send some or all channels as MPEG-2 (older DVB lineups) or H.265 (newer UHD/HEVC lineups).
Today those channels play only on LG Pro:Centric sets; Samsung Tizen and Android TV sets and guests' phones never
see them, so the same hotel shows guests different lineups depending on the TV brand. The owner asked for "the best,
seamless, user friendly, fast, reliable, flexible option": every channel on every screen where the box can afford it,
with no setup on a typical appliance.

## Goals

- A channel whose sources are MPEG-2 or H.265 plays on Samsung, Android TV and phones, converted to H.264 on the
  appliance, with no staff action on a typical box (automatic, on by default).
- Use a hardware video encoder (Intel Quick Sync / AMD VCN through VAAPI) when the appliance has one; fall back to
  software (libx264) when it doesn't, or when hardware fails on a channel.
- Conversion runs only while someone watches (same on-demand start / 60 s idle stop as repackaging today).
- A cap on simultaneous conversions that is automatic by default and adjustable in the console, so conversion can
  never starve repackaged channels, the backend or the gateway.
- Interlaced broadcast video is de-interlaced; the picture looks right on phones and TVs.
- Staff can see which channels are converted and how, and can turn conversion off per channel.

## Non-goals

- Converting for LG Pro:Centric sets (they keep playing the original multicast).
- Always-on (pre-warmed) conversion. Rejected: burns CPU around the clock for instant zapping on a few channels.
- UHD output. Output is at most 1080 lines.
- Audio-only (radio) changes: radio already converts audio to AAC.
- GPU vendors other than VAAPI-capable Intel/AMD (no NVIDIA NVENC drivers in the image).

## Anti-goals

- Repackaged (H.264) channels getting slower or failing because conversions ate the CPU.
- A guest staring at a black screen: a channel that can't be converted right now must answer the existing "busy"
  message quickly, not hang.
- A hardware-encoder fault taking a channel down when software could have served it.

## Approaches

1. **Software only (libx264) behind a cap.** Works on any box with no drivers; ~1–1.5 cores per HD channel, so ~3
   at once on a 4-core box. Simple but "busy" often on MPEG-2-heavy lineups.
2. **Hardware first, software fallback (chosen).** Detect a VAAPI encoder at service start with a one-frame test
   encode; use it when present (roughly 8–20 HD conversions at little CPU on an Intel N100-class chip), fall back to
   software for a channel whose hardware run fails, within a smaller software cap. Same image everywhere, best use of
   good hardware, nothing to configure. Chosen by Claude: the owner handed over the how.
3. **Always-on conversion of chosen channels.** Instant zapping but constant CPU and power; rejected (see Non-goals).

## Behaviour

### Which channels convert
- A source "qualifies directly" when its video is H.264 (copied, as today). A TV source "converts" when its video is
  MPEG-2 or H.265 and the channel's **Convert for other screens** switch is on (default on). Other/unknown video is
  never converted (it stays LG-only).
- Source order: a directly qualifying source is always preferred over one that needs conversion, so a channel with
  an H.264 backup and an MPEG-2 primary plays the backup without converting. Otherwise primary then backup, as today.
- "Plays on" values gain `all-converted` ("All screens (converted)"). LG-only values remain for channels with the
  switch off ("LG only (MPEG-2 video, conversion off)") or with unconvertible video.

### Encoder choice and fallback
- At start, iptv-hls probes `/dev/dri/renderD128` (first render node) with a one-frame VAAPI H.264 test encode
  (ffmpeg, 5 s limit). Result: `hardware` or `software`, reported in `/status` with the reason when software.
- A conversion starts on hardware when available. If its ffmpeg exits within 15 s of start (or fails to produce the
  first segment in time) on hardware, the runner retries that channel once in software (if software capacity
  remains), logs it, and keeps that channel on software until the service restarts. Mid-stream failover between
  primary and backup works as today, keeping the same encoder.

### Capacity
- Every running channel (copy or conversion) counts toward the existing `maxChannels` cap.
- Conversions additionally count toward `maxConversions`: a console setting "Converted channels at once":
  **Automatic** (default) or a number 0–32 (0 = conversion off hotel-wide).
  - Automatic = 8 with hardware; with software, `max(1, floor(cores / 2))`, where cores = CPUs available to the
    service.
- At the cap, a request for a channel that needs conversion answers "busy" (existing guest message); the
  "free the guest's previous channel and retry once" rule applies as today.
- The free-space check reserves the same per-channel amount for conversions.

### Picture
- Software: libx264, preset `veryfast`, High profile, level 4.1, yuv420p, `bwdif=mode=send_frame:deint=interlaced`
  (de-interlaces only interlaced frames), scale down to at most 1080 lines keeping aspect, GOP = 2 s at the output
  frame rate with scene-cut keyframes off so 4 s segments split cleanly.
- Hardware (VAAPI): decode in software or VAAPI as ffmpeg allows, upload, `deinterlace_vaapi=auto=1`,
  `scale_vaapi` to at most 1080 lines, `h264_vaapi` with the same GOP/profile limits.
- Bitrate by output height: ≤576 → 2 Mbps, ≤720 → 3.5 Mbps, otherwise 5 Mbps (VBR with a 1.5× max rate and a 2 s
  buffer). Audio as today (AAC 128k stereo unless already AAC).

### Guests
- No new screens. A converted channel simply appears in the Samsung/Android/phone lineup and guide.
- First tune of a converted channel may take a few seconds longer. The HLS player's cold-start budget becomes 15 s
  when the watch answer says `converted: true` (10 s otherwise).

### Console (IPTV & radio)
- **Plays on** column: "All screens (converted)" with a tooltip naming the encoder ("hardware" / "software").
- Channel editor: switch **Convert for Samsung, Android TV and phones** (default on), shown only for TV channels.
- Streaming settings: **Converted channels at once**: Automatic (shows the number it resolved to) or a number.
- Status line: "Streaming X of Y channels to N viewers. Converting C of M (hardware)." (or "(software)").
- Changes are audited (existing audit hook).

### Appliance image
- Packages: `intel-media-va-driver-non-free`, `i965-va-driver`, `mesa-va-drivers`, `vainfo`.
- iptv-hls unit: the service runs as root without `PrivateDevices`, so `/dev/dri` is reachable; keep that explicit
  (`PrivateDevices=no`) and add `SupplementaryGroups=render video`. Conversions use more memory (~150–250 MB each in
  software); MemoryMax and TasksMax are re-sized from measurement.

## Data

- `IptvChannel.convert Boolean @default(true)` (migration).
- IPTV settings payload gains `maxConversions: "auto" | 0..32` (default "auto").
- iptv-hls PUT body: each source gains `video: "copy" | "convert"`; body gains `maxConversions: number | "auto"`.
- iptv-hls `/status` gains `encoder: "hardware" | "software"`, `encoderReason?: string`, `converting`,
  `maxConversions` (resolved number), and per channel `converted: boolean`, `encoder`.

## Verification

- Unit tests for the ffmpeg argument builders (software and VAAPI), source ordering, `playsOn`, capacity counting,
  hardware→software fallback, the console texts.
- Real software conversion: in the Linux Docker test (Debian ffmpeg 5.1), convert a generated MPEG-2 interlaced
  test stream (lavfi → mpeg2video, `-flags +ilme+ildct`) and an H.265 one, play the HLS output, and measure CPU and
  memory per channel for the unit sizing.
- Hardware conversion cannot be tested on the development Mac. The QEMU test checks that the packages install and
  that the service reports `software` with a reason when no render node exists. Real-hardware check is listed as
  not verified.

## Decisions from the builder check (Claude's calls)

1. **Hardware fault vs dead source.** A hardware fault is an ffmpeg exit on a hardware run whose stderr matches
   the encoder/device (`/vaapi|hwupload|hw_?device|renderD|Failed to (initiali[sz]e|create).*(device|encoder|filter)/i`).
   On a hardware fault the runner restarts the *same* source in software at once (no second hardware try) and keeps
   that channel id on software until the service restarts. Any other exit or first-segment timeout is a source
   problem and fails over to the next source as today, keeping the channel's current encoder. The start-time probe
   catches most hardware faults before any guest is affected.
2. **Timing.** A conversion's first-segment limit is 12 s (copy stays 10 s); hardware faults surface in about a second
   (device init), so a software restart still fits. The player's cold-start budget for a converted channel is 20 s.
3. **Who decides "converted".** The backend: the health module's source order puts directly qualifying (H.264)
   sources first, then convertible ones, and tags each `copy`/`convert`. `/api/iptv/watch` answers
   `{ url, converted }`, where `converted` is true when the first source in that order converts.
4. **Changes while a channel runs.** A PUT for a running channel stays "running" (no re-evaluation). Setting and
   switch changes apply to new starts. A lowered cap blocks new conversions only; it never stops running ones.
   Turning a channel's switch off removes it from the non-LG lineup, and its playlist check (`index.m3u8`, as today)
   ends current viewers. A mid-stream failover to a converting backup is never refused for capacity (it would cut a
   guest off); it counts toward the cap from then on.
5. **"Automatic".** Stored as `"auto"` and sent as `"auto"` on every channel PUT (like `maxChannels`); iptv-hls
   resolves the number and reports it in `/status`. The console shows "Automatic (N)" when `/status` answers, and
   "Automatic" when it doesn't.
6. **Cores.** The unit uses `CPUWeight` with no CPU quota, so `os.availableParallelism()` is the CPU count.
7. **Cap 0.** `maxConversions = 0` means conversion is off hotel-wide: the backend treats every convertible channel
   as LG-only ("LG only (MPEG-2 video, conversion off)") so guests never see a channel that can only say "busy".
8. **Lineup.** Everywhere the non-LG path checks `playsOn === "all"` (channel list, guide, watch, playlist
   re-check), it accepts `"all"` and `"all-converted"` through one helper. The `PlaysOn` type and the console's
   labels gain the new value.

## Left to the builder

- Exact ffmpeg filter chains for the VAAPI path (decode location, `hwupload` format) as long as the behaviour above
  holds.
- How CPU count is read (`os.availableParallelism()` is fine).
- Test layout.
