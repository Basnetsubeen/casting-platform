# Live IPTV channels (native LG Pro:Centric) — design

Project 2 of the media/IPTV work. Project 1 (media library) is PR #5. This branch (`live-iptv`) stacks on `media-library`.

## Intent

Guests watch live TV and radio on the room TVs. The channels come from the hotel's existing headend (decoders such as Ikusi) as **UDP multicast**. The hotel manages the lineup in **our console**, not on each TV. The first hotel has **LG Pro:Centric** TVs. These TVs can tune multicast themselves in hardware, so our TV app shows the channel list and guide, then hands the chosen channel to the TV's own tuner. The picture never passes through the appliance.

Success: staff import or type the lineup once, and every TV in a class gets it. A guest opens Live TV, picks a channel with the remote and watches it full screen. Back returns them to our home screen. Staff can see in the console which channels are actually arriving from the headend.

## Goals

- **Channel lineup in the console.** Each channel has:
  - a number, a name, and TV or Radio;
  - a **primary multicast source** (`udp://` or `rtp://`, group 224.0.0.0–239.255.255.255, port 1–65535);
  - an optional **backup source**;
  - an optional guide id;
  - an active switch.
- **M3U import** of the lineup from the headend's export. Show a preview before saving. Channels whose numbers already exist are updated; new numbers are added. Nothing is deleted by an import.
- **Health per source.** The appliance briefly joins each multicast group and checks that MPEG-TS packets are arriving. The console shows Healthy / Unhealthy / Not checked, with the time of the last check.
- **Per-class "Live TV playback" setting** on the TV class: `lg-native` or `off`. The appliance HLS mode will be added as a third value later, and nothing here may make that harder.
- **Live TV tile** (tile type `iptv`, no items, like Wi-Fi and Weather):
  - Our screen lists the channels with "now / next" from the guide.
  - Enter tunes the TV's own player through an adapter around LG's hospitality API (HCAP).
  - Channel up/down and number keys work while watching.
  - Back stops the tuned channel and returns to our home screen.
- **Backup source.** If the primary is Unhealthy and a backup exists, the TV tunes the backup. If the TV reports that a tune failed, it tries the other source once, then shows "This channel isn't available right now."
- **Programme guide.** Staff upload an **XMLTV** file in the console. Its programmes are mapped to channels by guide id and drive the "now / next" lines.
- **Playback reports.** The TV reports tune success and failure, which feeds a per-channel summary in the console.

## Non-goals (this project)

- Appliance HLS conversion, and playback in a browser, on phones or on non-LG TVs. This is deferred, but the class setting leaves room for it.
- Other TV brands' native APIs (Samsung LYNK and others).
- Recording, catch-up or timeshift. Conditional access or DRM.
- Fetching the EPG automatically from a provider. Only manual XMLTV upload is in scope.
- Managed receivers and casting cleanup. They are in the saved branch, but they are a different feature.

## Anti-goals

- A channel list on the TV that looks fine but shows a black screen with no message when a channel is down.
- Multicast addresses reaching guest phones on the Wi-Fi.
- A lineup that has to be edited on every TV or in LG's own server.
- Copying any competitor's screens. Nonius is only a feature checklist.

## Constraints

- Guest screens are English only. The TV is driven by the remote only: arrows, Enter, Back, CH+/CH−, digits.
- The backend runs in Docker on a bridge network, so it can't join hotel multicast groups. The **health probe runs on the appliance host**, like `pms-service` and the device manager. The backend reads its results over a localhost-only HTTP port.
- HCAP exists only on the TV. A **browser stand-in** for the adapter is needed for dev and tests. It logs the tune and shows a placeholder frame.
- HCAP is documented in LG's Pro:Centric SDK, not publicly. The exact calls (IP channel change with address, port and UDP/RTP; stop; channel events) must be confirmed from that SDK. A real Pro:Centric TV check is required before handover.
- Staff routes need `content.manage`. On a write, check the permission in `onRequest`, as on the upload route, so bodies aren't read before auth.
- The public channel and guide routes refuse requests that come from guest Wi-Fi (`fromGuestWifi`), so multicast addresses aren't handed to guest devices.
- Version numbers on every channel write, with a 409 on a stale write. This is the existing pattern.

## Approaches considered

1. **Port and adapt the saved IPTV work** (branch `wip-dec7-8-outside-work`, commit 3850071) — **chosen.**
   - It already has the channel model, version conflicts, backup sources, the guide table and import, the playback-report endpoint with rate limits, the console panel and the TV channel-list view.
   - The parts that only work over HTTP are replaced: URL sources become multicast; the HTTP playlist monitor becomes the host multicast probe; the `<video>` player becomes the HCAP adapter; the JSON guide import becomes an XMLTV upload.
   - That code was never reviewed, so each piece is reviewed as it comes over.
2. **Fresh build with the saved work as reference only.** Cleanest fit, but about a third more work and it re-decides settled things.
3. **Read the lineup already stored on each LG TV.** Least work, but the lineup isn't managed in our console and there's no health check or backup. It goes against the request.

## Decided

- Native LG first. The appliance stream is deferred.
- Approach 1: port and adapt.
- Multicast sources. M3U import. Health probe on the host. Per-class playback setting with `lg-native` / `off`.
- **One hotel-wide lineup.** Every class with Live TV on gets the same channels. A TV class only switches Live TV on or off; it has no channel list of its own. Channel numbers stay unique across the hotel.

## Left to the builder (with my calls)

- **Probe design:** a small host service that probes each source on a schedule (my call: every 5 minutes, about 3 s per group, one group at a time).
  - It counts TS sync bytes (0x47 every 188 bytes, or behind the RTP header) and treats "≥ 1 valid packet in the window" as Healthy.
  - It listens on 127.0.0.1 only, and the backend polls it.
  - Unit file, hook and image wiring follow `pms-service`.
- **XMLTV parsing:** use a maintained XML parser dependency rather than hand-written parsing. The upload is size-capped (8 MB) and parsing is bounded. Keep the existing 7-day window and replace-all import semantics.
- **Removing outside code:** delete the HTTP-URL validation, `streamUrl` naming and the `<video>` player. Migrate the column names to `source` / `backupSource`. There's no production data to keep.
- **Duplicates:** the " 2" sync-copy files on the saved branch are ignored.
- **Console placement:** the existing "IPTV and radio" entry under Operations.
- **TV view:** reuse the saved `IptvView` list-and-guide layout. Restyle it to the class theme.

## Calls made after the builder check (mine, correct me)

- **TV adapter interface:**
  - The adapter exposes `tune(source)`, `stop()`, and an event stream (tune ok or failed, plus channel and key events from the TV).
  - It works whether remote keys reach our page during native playback or arrive only as HCAP events.
  - The browser stand-in implements the same interface.
- **Primary or backup:**
  - The TV's channel list carries both sources and a `preferred` flag, which the backend sets from probe health. `preferred` is `backup` only when the primary is Unhealthy, the backup exists and the backup is not Unhealthy.
  - Not checked or stale counts as "try the primary".
  - "Try the other source once" applies to each tune attempt and isn't remembered.
- **Playback reports:**
  - The browser-player reasons become `tune_failed` and `no_signal`.
  - The started event drops `startupMs` unless HCAP provides a timing.
  - Storage stays in memory for 1 hour, so the summary resets when the appliance restarts.
- **A class with Live TV off:** its `iptv` tile is not shown on that class's TVs. The channel route itself doesn't filter by class.
- **Guest Wi-Fi vs TVs:** guest Wi-Fi is its own subnet (10.10.20.0/24, the hotspot role), so `fromGuestWifi` refuses phones without affecting TVs on other subnets.
- **Probe down or stale:** sources whose last check is older than 15 minutes show "Not checked". When the probe service hasn't answered for 15 minutes, the console shows one warning: "Channel health checks aren't running."
- **M3U import update rule:** when an imported number matches an existing channel, it overwrites the name, kind, sources and guide id, keeps the channel's active switch, and bumps the version. New channels arrive inactive, so staff can review them before guests see them.

- **Probe network:**
  - In the hotel, the appliance reaches the headend's multicast through the **core switch**. The probe joins groups on the interface facing the core switch, which is a console setting (an appliance port or VLAN, chosen from the existing network config).
  - When nothing is set, or no multicast arrives, sources show "Not checked" or "Unhealthy". Nothing crashes.
  - The dev Mac has no headend. Probe tests use a local multicast sender on the loopback interface.
- **M3U format (no sample yet):**
  - Import parses the common headend form: `#EXTINF:-1 tvg-chno="5" tvg-id="bbc1.uk" group-title="Radio",Name` followed by a `udp://@239.1.1.5:1234` or `rtp://…` line.
  - The number comes from `tvg-chno`, otherwise from the line's position. The guide id comes from `tvg-id`. A `group-title` containing "radio" (any case) marks a channel as Radio.
  - Lines the import can't use appear in the preview with the reason, never silently dropped.
  - Check this against the real export before handover.

## Open (to confirm on site)

- The exact HCAP calls and events on the hotel's TV models and firmware.
- Whether radio channels (audio-only multicast) play through the same IP channel change.
- How the TVs load our app: Pro:Centric server portal settings versus a URL pointed at the appliance.
