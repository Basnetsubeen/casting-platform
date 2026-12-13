# Live TV on Samsung, Android TV and guests' phones (appliance HLS)

Project 3 of the media/IPTV work. Project 2 (live IPTV on LG Pro:Centric TVs, branch `live-iptv`, PR #6) left
"appliance HLS conversion, and playback in a browser, on phones or on non-LG TVs" as a non-goal, with room
for it in the TV class setting. This project fills that gap. It stacks on `live-iptv`.

## Why

Some rooms have Samsung Tizen or Android TV sets instead of LG Pro:Centric. They show the guest TV app in their
built-in browsers, which can't join multicast. Guests also want to watch the hotel lineup on their own phones.
Both need the channels as HLS, an HTTP format their browsers can play, served by the appliance.

## Goals

- **Repackaging on the appliance.** The appliance turns a headend multicast channel into HLS on demand, without
  re-encoding the video.
- **Samsung and Android TV.** A TV class can use a new Live TV playback mode, `appliance-hls`, so those TVs get the
  same Live TV screen LG TVs have: the list, now/next, CH±, number keys, the banner, and primary-to-backup fallback.
- **Phones.** Guests' phones on the hotel guest Wi-Fi can open a phone-sized Live TV page from the guest Wi-Fi
  portal and watch.
- **Format detection.** The health probe detects each channel's video and audio format, and the console shows which
  channels can play on Samsung, Android TV and phones ("Plays on: all screens" or "LG only", with the reason).

## Non-goals

- Re-encoding video. MPEG-2, H.265 and any other non-H.264 channels stay LG-only. Re-encoding may come later for
  a few channels, behind a cap.
- Watching off the premises: over the internet, through VPN, or from staff networks.
- Recording, pause or rewind (timeshift), catch-up, DRM, subtitles.
- Casting Live TV to a Chromecast.
- Changing how LG Pro:Centric TVs play (they stay on `lg-native`).

## Anti-goals (a failure even if it "works")

- Multicast addresses reaching guest devices. A guest must never learn a headend `udp://` address.
- A stream that can be fetched by anything other than the device it was issued to, or kept working forever by
  sharing a link.
- One guest, or a few, starving the appliance so other rooms' TVs stop.
- Guest Wi-Fi gaining any route to the headend multicast, which stays blocked on guest Wi-Fi as Project 2 set it.
- Running an outside binary we must patch by hand. ffmpeg comes from Debian.

## Decisions taken with the user

- **Screens:** Samsung Tizen and Android TV, using their built-in browsers, plus guests' phones.
- **Formats:** repackage only, with no video re-encoding. Channels in other formats stay LG-only, and detection
  shows which ones qualify.
- **Repackaging:** Debian's ffmpeg, started and stopped by a small service of ours.
- **Phones:** watch only on the hotel guest Wi-Fi. *(This was proposed, with hotel TV licensing as the reason, and
  not objected to.)*
- **Which phones:** only devices signed in to guest Wi-Fi with an access code, not with the free terms-only plan.
- **Speed limits:** hotel TV is exempt from Wi-Fi plan speed limits.

## Approaches considered (repackaging)

1. **Debian ffmpeg run by our own service (chosen).** ffmpeg copies H.264 video into HLS. Our service decides when to
   start and stop, enforces caps, and checks access. Debian keeps ffmpeg patched. The service follows the
   iptv-probe pattern.
2. **MediaMTX.** Less of our code, but it's an outside binary that Debian doesn't package, and it brings its own config
   and auth model to keep in line with ours.
3. **Our own TS-to-HLS splitter in Node.** No new dependency, but cutting video by hand risks stalls, audio drift and
   keyframe edge cases. It's the most code and the most risk.

## Design

### 1. Format detection (iptv-probe)

The probe already joins each source and checks for MPEG-TS. During the same window it also reads the PAT and PMT
and records the first program's stream types:

- **Video:**
  - `0x1B` → `h264`
  - `0x24` → `h265`
  - `0x02` → `mpeg2`
  - anything else → `other`
  - no video stream → `none` (radio)
- **Audio:**
  - `0x0F`/`0x11` → `aac`
  - `0x03`/`0x04` → `mp2`
  - `0x81` → `ac3`
  - `0x87` → `eac3`
  - `0x06` with an AC-3 or E-AC-3 descriptor → `ac3`/`eac3`
  - anything else → `other`

Each `/results` entry gains `video` and `audio` (null until the PMT is seen). For RTP sources, parsing starts after the
RTP header, as the existing TS check does.

**Playable outside LG** means:
- **TV channels:** the video is `h264`.
- **Radio channels:** the audio is anything ffmpeg can turn into AAC (every value except `other`).
- **Audio:** never blocks playback. It's copied when already AAC and converted to AAC otherwise, which costs little
  CPU (see 2).

The backend keeps the last known format per source next to its health. A primary and a backup can differ: each is
judged on its own, and a channel plays outside LG when at least one of its sources qualifies.

### 2. Repackaging service (`iptv-hls`, new, on the appliance host)

- **Packaging:**
  - A Node service in its own top-level folder, built like `iptv-probe`: Fastify, a systemd unit, hardening, a
    `RuntimeDirectory`, and a unix socket.
  - It runs on the host because it must join multicast on the probe's interface.
  - ffmpeg comes from Debian's `ffmpeg` package, added to the image package list.
- **Starting a channel:**
  - The first viewer of a channel starts one ffmpeg for that channel:
    - input is the multicast source (`udp://@group:port` with the interface address set);
    - video is copied (`-c:v copy`);
    - audio is copied when AAC and otherwise encoded to AAC (`-c:a aac -b:a 128k`, stereo);
    - radio gets audio only;
    - output is HLS MPEG-TS segments of about 4 s, a rolling playlist of about 6 segments, and old segments deleted.
  - Output goes to a per-channel folder under a tmpfs in the runtime directory. Nothing is written to disk.
- **Stopping:** a channel stops 60 s after its playlist was last fetched.
- **Caps:**
  - At most `maxChannels` channels run at once. The default is 16, and the console can change it from 1 to 64.
  - When the cap is reached, a new channel answers "busy". Channels already running keep serving any number of viewers.
- **Source choice:**
  - Use the primary if its last health reading was healthy and its format qualifies, otherwise the backup.
  - If ffmpeg exits or produces no segment within 10 s, try the other source once, then report the channel unavailable.
  - The TV and phone apps show the same "This channel isn't available right now." as LG.
- **Isolation:**
  - Each ffmpeg runs with no shell and an argument list built only from a validated multicast address.
  - Each has CPU and memory limits through the unit's cgroup and is killed with its child processes when stopped.
  - Each logs to the journal, rate limited.
- **No lineup push:** the service never reads the database and holds no lineup. The backend tells it what to run:
  - `PUT /channels/:id` with an ordered source list, the kind and the interface (the backend has the health and
    format readings, so it picks the order);
  - `DELETE /channels/:id` to stop a channel;
  - `GET /status` for what is running.
  The "stop after 60 s idle" timer runs inside the service, reset by each playlist fetch the backend forwards.
- **Socket:** the service listens on a unix socket mounted into the backend container, as the probe's is. Nothing on the
  network can reach it directly.

### 3. Access: watch tickets (all checks in the backend)

- **Route:** all `/live/` traffic goes through the backend on port 4000. That port is already open to the TV networks
  and to guest Wi-Fi, and the backend already sees the real client address (Project 2's guest-Wi-Fi checks rely on
  it).
- **Proxying:** the backend streams each playlist and segment from the `iptv-hls` socket. No new firewall port is
  needed. *(Builder call: one hop instead of a second published port, and all access rules in one place.)*
- **Issuing:** `POST /api/iptv/watch {channelId}`:
  - The backend checks the device may watch (see 5) and that the channel plays outside LG.
  - It issues an opaque random ticket, kept in backend memory as {channel, client IP, kind of client, expiry}, and
    returns the playlist URL `/live/<ticket>/index.m3u8`.
  - The same request asks `iptv-hls` to start the channel with the backend's chosen source order, so ffmpeg is
    warming up while the player loads.
- **Checking:** every playlist and segment fetch is checked against the ticket in memory: it must exist, be unexpired,
  match the client IP, and, for phones, belong to a device whose Wi-Fi session is still active (cached for 30 s). A
  shared link fails from any other device, and a phone stops within about 30 s of its session ending.
- **Starting up:** until the first segment exists, the playlist answers 503 with `Retry-After: 1`. Players retry for up to
  10 s, then report `no_signal`.
- **Lifetime:** tickets last 6 h for TVs and 2 h for phones. The apps fetch a new one near expiry or on a 403.
- **Limits:**
  - At most 2 live tickets per client IP; a third replaces the oldest, which stops working at once.
  - Ticket requests are rate limited per IP, in the same style as playback reports.
- **Restarts:** a backend restart forgets every ticket. Players get a 403 and fetch a new ticket, so playback blinks but
  carries on.
- **No addresses exposed:** guest-facing lists for `appliance-hls` TVs and phones never contain `source` or
  `backupSource`. They carry only id, number, name, kind and whether the channel plays here.

### 4. Samsung and Android TV (tv-landing)

- **Class setting:** `liveTv` gains `appliance-hls`. The class editor offers three options:
  - "LG Pro:Centric player"
  - "Stream from the appliance (Samsung, Android TV)"
  - "Off"
- **Same screen:** `IptvView` stays the screen for both modes and gets a third tuner beside hcap and the stand-in. The
  HLS tuner keeps the existing Tuner interface (`tune(source)`, `stop()`, events with source) so the view logic,
  fallback and reports are shared.
  - For appliance HLS the "source" the view tunes is the channel's ticket URL.
  - Fallback between primary and backup happens on the appliance, so the view sees one source per channel and treats
    "unavailable" as final.
- **Playback:**
  - A `<video>` element plays the playlist.
  - Samsung Tizen plays HLS natively.
  - Android TV uses hls.js, bundled (no CDN), loaded only when the browser can't play HLS natively.
  - A stall or error with no new segments within 10 s fails with `no_signal`; a 403 gets a fresh ticket once.
- **Lineup:** the list shows only channels that play outside LG. If none do, it shows "Live TV isn't available on this
  TV yet."

### 5. Guests' phones

- **Entry point:**
  - A phone page, `?view=live` in tv-landing with a phone layout, is linked from the guest Wi-Fi portal's signed-in
    page ("Watch hotel TV") when Live TV for phones is on.
  - Using the portal keeps a single way in that guests already know.
- **Console switch:** a hotel-wide setting, "Live TV on guests' phones", off by default.
- **Who may watch:**
  - The device must be on guest Wi-Fi with an active guest Wi-Fi session that was started with an access code
    (`WifiSession.method = CODE`). The backend checks this by IP in the Wi-Fi session store, the same records the
    portal uses.
  - Sessions from accepting the terms (the free plan open to lobby and conference visitors) don't qualify. Hotel TV
    licences usually cover staying guests. *(User decision.)*
  - No session gets 403 "Sign in to the hotel Wi-Fi to watch TV." A terms-only session gets 403 "Live TV is for hotel
    guests. Ask the front desk for a Wi-Fi code."
  - The portal shows the "Watch hotel TV" link only to code sessions.
  - TVs on the TV network don't need a session.
- **Speed limits:** hotel TV doesn't count against a guest's Wi-Fi plan. *(User decision.)*
  - Plans shape a device's downloads on the guest interface by destination address, so today appliance video would
    be squeezed into a 2 Mbit/s free plan, or a slow paid one, and stutter.
  - The shaping setup (portal-service `generators.ts`) gains a filter ahead of the per-device classes: traffic from the
    appliance's own guest-side address and source port 4000 goes to the unshaped default class.
  - That port also carries small API answers to the same devices, which is harmless.
  - Only hotel traffic from inside the appliance is exempt. Internet traffic stays limited by the plan.
- **Project 2's guest-Wi-Fi refusal:** it stays on every existing address-bearing IPTV route. Phones, and the
  `appliance-hls` TVs, use their own routes under `/api/iptv/hls/`:
  - the channel list, without addresses, limited to channels that play outside LG;
  - the guide for those channels;
  - watch tickets;
  - playback reports.
  From guest Wi-Fi they need an active code session and "Live TV on guests' phones" turned on. From any other
  network they're allowed, as Project 2's TV routes are.
  *(Builder call: separate routes mean the TV routes' address-bearing answers can never leak to a phone by mistake.)*
- **Finding the session:** guest Wi-Fi sessions already store the device's IP (`WifiSession.ip`, with `endedAt` null
  while active), and the backend finds a device's session by IP the same way the portal does.
- **The page:**
  - the lineup with now/next;
  - tap to play in the browser's own player (iPhone native, Android through hls.js);
  - one stream at a time;
  - English only, like the other guest screens.
- **Firewall:** no change. Phones and TVs reach `/live/` on port 4000, which is already open to them. Multicast stays
  blocked on guest Wi-Fi.
- **Multicast on the appliance:** ffmpeg joins on the same interface as the probe. Project 2's firewall rule matches by
  interface, so it covers both, and the kernel keeps one membership per group however many sockets join.

### 6. Console

- **Lineup table:** a "Plays on" column shows "All screens", "LG only (MPEG-2 video)" and similar, or "Not checked yet"
  until the probe has seen the stream.
- **IPTV settings:**
  - "Channels streaming at once" (`maxChannels`, 1–64, default 16);
  - "Live TV on guests' phones" (on or off).
  Both are stored in the existing IPTV settings record (`SiteConfig` id `iptv`, a JSON payload) next to the probe
  interface, so no database migration is needed.
- **Status line:** how many channels are streaming now, out of the cap, and how many devices are watching.
- **Playback table:** reports from HLS TVs and phones are counted like LG reports, with no new columns.

## Constraints

- **Stack:**
  - backend: Fastify 4, zod, Prisma;
  - iptv-probe: Fastify 5 on a unix socket;
  - tv-landing: React/Vite;
  - cms: Next.js 14;
  - appliance: a Debian live-build image;
  - firewall: generated by network-config-service.
- **Wording:** guest screens are English only. Copy is plain and short, in the existing style.
- **Testing:**
  - Unit tests for the PMT parser, ticket checks (expiry, IP, per-IP limit, ended session), the lineup filter and
    session gating.
  - The ffmpeg command line is built by a pure function with tests.
  - The QEMU boot test checks that `iptv-hls` is active and that ffmpeg is installed.
  - A Linux test plays a looping test stream (ffmpeg-generated H.264/AAC to loopback multicast) through the service
    and fetches its playlist.
- **Dev on macOS:** the dev stack has no multicast. A stand-in serves a short looping HLS sample so the TV and phone
  screens can be exercised in a browser, the same way the LG stand-in fakes playback.

## Left to the builder

- Exact ffmpeg flags beyond those above (for example `-fflags +genpts`, `-hls_flags delete_segments+omit_endlist`,
  udp buffer sizes), within "copy video, AAC audio, ~4 s segments, ~6 in the playlist".
- Route names other than `POST /api/iptv/watch` and `/live/<ticket>/…`.
- Where the HLS lineup and status are stored and how they're pushed, following the probe-targets pattern.
- hls.js version and configuration. It is bundled, MIT-licensed, and loaded only when native HLS isn't available.
- Precise systemd limits for `iptv-hls` and its ffmpeg children.
