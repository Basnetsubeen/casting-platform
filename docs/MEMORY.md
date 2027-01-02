# Project memory

Current state and lessons for the next session. Keep it short and replace stale lines.

Last updated: 2027-01-02

## Current state

- Branch `gaps-11` (not merged), migration `20270115090000_floor_plans`. Who someone is, before any root shell on the hub: `backend/src/fleet/proof.ts`, one limiter for the hotels' shells and the hub's own (`hub-shell.ts`). Wi-Fi coverage: the sums are in `cms/app/lib/coverage.ts`, tested from `backend/test/floor-plans.test.ts`. Prisma here is 5.22, so use `select`, not `omit`
- `gaps-10` (PR #65, merged), no migration. Wi-Fi codes by text: `backend/src/text-codes.ts` is the one place that talks to Twilio and holds codes and limits, in memory. `app.texts` must be registered before the portal's routes. Passkey for the hub's shell: `app.provesKey` in `user-routes.ts`. A browser sends no `Origin` with a GET to its own address, so the hub returns every key with its origin and the page picks.
- `gaps-9` (PR #64, merged), no migration. Wi-Fi radio: `device-manager/src/controllers.ts` talks to Meraki and UniFi, `air.ts` decides and undoes, and its state is in `air.json` (backed up). A channel trial is on disk before it is sent. `deployment/appliance-local/wifi.mjs` is a pretend Meraki. Hub shell: `isShell` requests cross in `backend/src/fleet/remote.ts` only after `POST /api/fleet/hotels/:id/shell` with a fresh code or passkey, and only when the hotel has `FLEET_SHELL_ENABLED=1`. Through the hub the output is asked for piece by piece instead of streamed. `Dock.tsx` is the one window for every command line.
- `gaps-8` (PR #62, merged), no migration. Downloaded programs: `security-service/src/programs.ts` makes the rules, and the engine puts the SHA-256 in the alert because the rule has `filesha256`. That needs whole downloads, so `engine-config.ts` lifts its limits while `programs` is set. `GET /api/security/used-apps` says what a network used in 30 days.
- `gaps-7` (PR #61, merged), no migration. Staff phones: `backend/src/staff-devices.ts` is the hotel's side and `backend/src/fleet/staff-devices.ts` the hub's. They reuse the hub's one sign-in callback. `who` on an account in `device-access` is the person, and is never sent to the gateway. Samsung standby: `guest-services/tv-standby.ts` leaves an order that the TV's page picks up. Files the console gives a person go through `cms/app/lib/save-file.ts`.
- `gaps-6` (PR #60, merged), no migration. `aurora-own-secrets.service` runs before the platform and skips servers whose `.env` is a link (made for one hotel). The sign-in settings for SSH name two files in `/var/lib/casting-backup` that exist only after someone agreed. `casting-monitor accept FILE…` approves only those files. The hub's `/metrics` is `backend/src/fleet/metrics.ts`, and both it and the hotel's use `registerMetrics`.
- `aurora-command` (PR #59, merged). `aurora` in `/usr/local/sbin` shares its pairing and requests with `aurora-enroll`. The hub signs S3 links itself (`backend/src/fleet/bucket.ts`), and `copies.ts` has one route for everything a gateway does with its copies. New report routes must be in the pattern in `fleet/transport.ts`, or the public listener answers 404. `record-keeping.ts` clears old sessions and audit records. The hub clears its own with `FLEET_AUDIT_DAYS`.
- Branch `gaps-5` (on PR #56), no migration. Socket timetables: `backend/src/socket-hours.ts` keeps them in `SiteConfig` (`socket-hours`), because only the backend knows the hotel's time zone, and tells `device-manager` every minute what should be off (`rest` in `equipment.ts`). Without word for 15 minutes the service switches every socket on again. In a stub area `routing.ts` makes shared networks passive OSPF interfaces instead of redistributing them. An emailed chart is a `chart` on a `Section` in `reports.ts`.
- Branch `gaps-4` (PR #56). Passpoint: `portal-service/src/radius.ts` turns guests' codes into names for FreeRADIUS, `backend/src/passpoint.ts` writes the Apple and Android files. FreeRADIUS reloads on SIGHUP only when `radiusd.conf` itself changed, and not within five seconds of its start or last reload (`sign-in.ts` waits for that and starts anew if the reload didn't happen). Reports: wrap a download in `cms/app/components/Report.tsx`, which prints from a page of its own, with `LineChart`, `Columns` and `Ranked`.
- Branch `gaps-3` (on PR #54). Subtitles: FFmpeg writes a second stream to its output, `iptv-hls/src/subtitle.ts` keeps `segN.json` beside each `segN.ts`, and `tv-landing/src/tuner/subtitles.ts` draws it by the time of the piece in hls.js. The styles are imported by that file because the phone page doesn't load `app.css`. The three test pictures in `dvb-pictures.json` and the teletext letters were checked against FFmpeg's and libzvbi's decoders. "Ready to open" is `backend/src/opening.ts`: a pure `opening(facts)` and one route. A source that does not answer gives null, which shows as Not checked, never as Done.
- Branch `gaps-2` (on PR #53, which merged everything up to `os-shell`) has no migration. A hotel's place travels in its report (`backend/src/fleet/place.ts`, rounded to two decimals). Phone settings live in `SiteConfig` (`phones`, `phone-room:<id>`): a room's code is tied to `stayId`. `shell-tools.list.chroot` feeds both the image and the practice shell.
- 3D views use `three` (exact version). In `scene/stage.ts` always ask for a picture through `draw()`: the camera asks from inside a picture too, and two requests each time made it 13 times slower. Movement worked out by rules is in `scene/motion.ts`, without drawing, so it is tested. Something that moves by itself goes through `stage.moves()`, or its blur follows the camera only. The ACES curve keeps most of the hue, because alone it turns the state colours white.
- Branch `joined` merges `network-form` with the second line `adaptive-bfd`. Where both had built the same thing, one was kept: zones, service groups and hours as objects (`objects.ts` turns a saved `securityZones` or `window` into them when it reads one), announcements in `campaigns.ts` (with the second line's TV receipts), and one [containers page](SERVICE_CONTAINERS.md). There are two routing engines, `routing` and `dynamic`, and the plan check refuses both at once.
- A new route that a TV calls must be in `DEVICE_ROUTES` (`backend/src/shield.ts`), or a hotel refuses it as a staff route. `console-audit.test.ts` checks this for `/api/tv/`.
- A TV belongs to nobody between two guests (`RoomTv.resetId`): it counts no views and shows nothing personal until it has been wiped.
- Branch `device-certificates` (on PR #49) adds [device certificates](PROPERTY_NETWORK_AND_CASTING.md#devices-that-sign-in-with-a-name-8021x) (accepted by number in `portal-service/src/sign-in.ts`, so there is no revocation list), [learned routes over IPsec](PROPERTY_NETWORK_AND_CASTING.md#over-an-ipsec-link) (`inside` on a link; `behind()` in `objects.ts` says what is at its other end), the iPad's languages (`cms/app/tablet/words.ts`: phrases it shares with the TV must say the same, or a test fails) and room status to Oracle (`pms-service/src/ohip`). No migration.
- In a network drill, taking an interface down also removes the routes through it. Put them back, or "it never recovers" is the test's own fault.
- PR #48 (`finish-gaps`, merged) adds the [TV's languages](GUEST_SERVICES.md#the-tv-in-the-guests-language) (`tv-landing/src/i18n`: wrap a new guest-facing phrase in `t()` and add its line to `words.ts`, or a test fails) and [writing to reception](GUEST_SERVICES.md#writing-to-reception) (`RoomRequest.note`). Property systems send FIAS codes such as `GE`; read a guest's language only through `languageOf`. Room orders go to a till in `guest-services/till.ts`; `RoomOrder.printed` holds `?till`, `till` and `xtill`. 802.1X is FreeRADIUS behind our own RADIUS server (`portal-service/src/sign-in.ts`), started only while there are names. OSPF and BGP are FRR (`network-config-service/src/routing.ts`); its keys are kept with the IPsec ones. Run their drills with `docker run --init`, or FRR never stops. Before ordering a packaged service after one of ours, read its own unit: `frr.service` runs before `network.target`, so waiting for `network-config-service` made a loop and systemd left our service out on some boots. `systemd-analyze verify` shows it in seconds.
- `close-gaps` (PR #47, merged) adds [kitchen printers](GUEST_SERVICES.md#kitchen-printers) (`kitchen.ts`), [housekeeping and a speed test on the TV](GUEST_SERVICES.md#housekeeping) (`housekeeping.ts`), [photos for a group](GUEST_SERVICES.md#photos-for-a-group), [news](GUEST_SERVICES.md#news) (`local-info/news.ts`) and [names, VPNs and protection in policies](SECURITY_GATEWAY.md#names-vpns-and-protection-in-a-policy). Migrate first (`20270103100000_kitchen_tickets`, `20270103110000_housekeeping`). It needs a new appliance image. No real printer, TV or property system was tried.
- On a TV, anything laid over a screen needs `role="dialog"`, or the row navigation takes the remote's focus back. Don't disable a button while it works: the remote loses its place. Test with key presses, not clicks.
- PR #46 (`guest-bill`, merged) adds [the bill and check-out on the TV](GUEST_SERVICES.md#the-bill-and-check-out-on-the-tv) (`backend/src/guest-services/bill.ts`, `pms-service` `bill` and `checkOut`), minibar, answerable and automatic messages, warranties (`assets.ts`) and a handover page. Migrate first (`20270102100000_guest_stay`, `20270102110000_assets`). It needs a new appliance image, because `pms-service` changed. Tried from TV to a stand-in FIAS system, never with a real one.
- The property system sends departure dates without a time. They were read as midnight UTC, so TV services closed on the guest's last day, or the evening before in the Americas. They now last through that day at the hotel (`backend/src/pms/apply.ts`).
- PR #45 (`policy-objects`, merged) adds [zones, service groups, hours and temporary access](SECURITY_GATEWAY.md#zones-hours-and-temporary-access) to firewall policies (`network-config-service/src/objects.ts`) and [offers on the TV with counts](CONSOLE.md#announcements-and-offers) (`backend/src/campaigns.ts`). Migrate first (`20270101100000_campaigns`). It needs a new appliance image. Guest details reach a campaign only through a TV's own key, because the room number in a TV's address proves nothing.
- PR #44 (`self-checking`, merged) finds and adds [a network missing on a switch](PROPERTY_NETWORK_AND_CASTING.md#a-network-missing-on-a-switch) (`path-care.ts`, `device-manager/src/vlans.ts`), and says [what fills up next](CONSOLE.md#what-fills-up-next) (`capacity.ts`). No migration. It needs a new appliance image. Tried on the pretend switches and a real SNMP agent, never on a real switch.
- PR #43 (`safe-changes`, merged) [watches every network change and can undo it](PROPERTY_NETWORK_AND_CASTING.md#watched-changes) (`change-watch.ts`), and lets the pretend guest [try to break in](PROPERTY_NETWORK_AND_CASTING.md#break-in-attempts). No migration.
- PR #42 (`proactive-care`, merged) [lowers guest speeds while an internet line is full](CONSOLE.md#speeds-that-tune-themselves) and [counts what was fixed without anyone](CONSOLE.md#fixed-by-itself), at each hotel and across the hub. A repair counts only when its `Past` entry has `fixed`. No migration.
- PR #41 (`next-automation`, merged) [finds a guest's own router and switches off its socket](PROPERTY_NETWORK_AND_CASTING.md#a-guests-own-router), [gets rooms ready for the next guest](CONSOLE.md#ready-for-guests) and [offers to switch off or limit firewall policies](SECURITY_GATEWAY.md). Everything automatic starts off. No migration. It needs a new appliance image. Not tried with a real switch, router, TV or Chromecast.
- PR #40 (`self-healing`, merged) adds [a pretend guest that tests every guest network each hour](PROPERTY_NETWORK_AND_CASTING.md#a-pretend-guest), [restart by a switch socket's power](CONSOLE.md#restart-by-the-socket) and TVs off in empty rooms. No migration. It needs a new appliance image. Update the hub before the hotels, because an older hub refuses the new `guest-check` reading. Socket power was tried on a real `snmpd`, never on a real switch.
- Branch `steady-rollout` (part of PR #40, merged) adds [system updates from the hub](FLEET.md#system-updates), to a few hotels first and with a way back, and [a warning for a TV in the wrong room](DEVICE_SETUP.md#a-tv-in-the-wrong-room). Migrate the hub first. It needs a new appliance image. No whole release has been sent to a real appliance.
- PR #39 (`any-line`, merged) adds [PPPoE and automatic internet lines that back each other up](PROPERTY_NETWORK_AND_CASTING.md#automatic-wan-selection), [earlier network versions](PROPERTY_NETWORK_AND_CASTING.md#go-back-to-an-earlier-version), [restart after a freeze](DEVICE_STATUS.md#power-cuts-freezes-and-crashes), and on the hub [a chosen version for each TV model](FLEET.md) and threats per hotel. One hub migration. It needs a new appliance image.
- Branch `linked-services` (part of PR #39, merged) adds [switches on each network, and a check that follows a network to its area, page and codes](PROPERTY_NETWORK_AND_CASTING.md#switches-on-each-network), [a brand's own sign-in page](PROPERTY_NETWORK_AND_CASTING.md#a-sign-in-page-run-by-the-hotel-brand), [a hotel's whole controller opened from the hub](FLEET.md#open-a-hotels-controller-from-the-hub) and [settings that survive a power cut](SITE_CONTINUITY.md#power-cuts). Migrate hotel databases first. Remote access is off until the hotel sets `FLEET_CONSOLE_ENABLED=1`, and the hub and hotel need the same version. It needs a new appliance image.
- PR #38 (`live-operations`, merged) rebuilt the first page of both consoles around [causes](CONSOLE.md#overview): the hotel traces faults to a line, switch, version or floor, and [the hub joins them across hotels](FLEET.md#what-is-wrong-across-hotels). It adds a command bar that answers questions, a side panel with the path to each room, and an optional Claude assistant (`ASSISTANT_KEY`), which has never run with a real key. No migration. Update the hub before the hotels.
- PR #37 (`paired-devices`, merged) added [a spare device that takes over by itself](SITE_CONTINUITY.md#a-spare-device), [sound languages](CONSOLE.md#sound-languages) and [passkeys for the hub](FLEET.md#passkeys). Migrate databases first. It needs a new appliance image. The takeover was tried on two containers, never on two real devices.
- PR #36 (`auto-defence`, merged) added [Review](CONSOLE.md#review): the platform cuts off attackers, holds new devices and unknown staff browsers, repairs casting and hides dead channels, and a person decides. All of it starts off. Migrate hotel databases first, and update the hub before giving hotel staff the new right. It needs a new appliance image.
- PR #35 (`pro-platform`, merged) added [IPsec links](PROPERTY_NETWORK_AND_CASTING.md#ipsec-links-to-other-makers-firewalls), [device behaviour and own signatures](SECURITY_GATEWAY.md#device-behaviour-and-your-own-signatures), [films on the room bill](CONSOLE.md#films), [casting in meeting rooms](PROPERTY_NETWORK_AND_CASTING.md#meeting-rooms) and backups that carry keys and settings. Migrate hotel databases first. IPsec needs a new appliance image.
- PR #34 (`deep-platform`, merged) added [security incidents, categories and lists](SECURITY_GATEWAY.md#incidents-lists-and-hidden-data), [a Wi-Fi password for each room](PROPERTY_NETWORK_AND_CASTING.md#a-wi-fi-password-for-each-room), and [casting tests, earlier programmes and an emergency message](CONSOLE.md#casting-quality-and-tests). No migration. The hub and the hotels can be updated in any order except that hub standards with categories need the new hotels. Nothing was tried on real TVs, Chromecasts or access points.
- PR #33 (`lag-igmp`, merged) added [joined ports](PROPERTY_NETWORK_AND_CASTING.md#joined-ports-lag) and [TV multicast](PROPERTY_NETWORK_AND_CASTING.md#tv-multicast-igmp). No migration, but it needs a new appliance image for `hotel-multicast`. Tested on real Linux kernels in containers, not with a real switch or TV.
- PR #32 (`network-equipment`, merged) added [switches and access points, meetings and events, availability and scheduled reports](CONSOLE.md#switches-and-access-points), [availability across hotels](FLEET.md#availability-across-hotels) and a line per app. It adds the `net-snmp` package to `device-manager`. Migrate hotel databases first, and update the hub before the hotels.
- PR #31 (`one-platform`, merged) joins the products: [one line of time, automations, a live network map](CONSOLE.md#what-happened), and a [security rating, policy review and 90 days of stored traffic](SECURITY_GATEWAY.md#rating-review-and-stored-traffic). Migrate hotel databases first, and update the hub before the hotels: an older hub refuses reports that carry a rating.
- PR #28 (`console-design`, merged) rebuilt the console menu and added the [TV headend](HEADEND.md), service areas, sign-in page designer, room billing, [SSL inspection](SECURITY_GATEWAY.md#ssl-inspection), signatures, log export, and [orders, messages and lobby screens](GUEST_SERVICES.md). Two migrations. No appliance image has been built from it, and no real tuner has been connected.
- PR #30 (`advanced-platform`, merged) added [history, a live casting wall, casting rules, live TV pause and a monthly report](CONSOLE.md#history-on-every-overview), and one-to-one addresses. Migrate hotel and hub databases first. Deploy the hub before the hotels.
- PR #29 (`fleet-organisation`, merged) added the hub's [tree, standards, device search and alert rules](FLEET.md#regions-clients-brands-and-hotels), and at the hotel [data allowances, busy hours, countries, safe search, line history, connected devices, channel packages and viewing figures](CONSOLE.md#speed-and-data-for-guests). Migrate hub and hotels. Update the hub first. The new TV app is needed for the PIN and viewing figures.
- PR #27 added a [local appliance simulator](RUNNING_AND_TESTING.md#local-appliance-simulator-on-docker-desktop), so TVs, Chromecasts, guest Wi-Fi, security and ports can be tried on a laptop. It is not part of the appliance.
- `product-console` (PR #26, merged) groups [both consoles by product](CONSOLE.md) and adds policies, source NAT, SD-WAN, WireGuard VPN, DHCP options and private VLANs. An image built from it at `ed2b7ba` passed all 65 checks on 2026-12-24.
- PRs #1 to #22, #24 (security gateway), #25 (fleet gateways and front panel), #26 and #27 are merged, including all four stages of [hub site access](superpowers/specs/2026-12-18-hub-site-access-design.md). Its last stage added the guest Wi-Fi allowed-device list (printers, VoIP phones and scanners). Migrate hotel databases first. PR #17 lets site staff upload images from the hub. The upgraded TV app is needed to show uploaded casting and TV images.
- `device-setup` adds [automatic device setup](DEVICE_SETUP.md) and floors, rooms and devices under each hotel. Migrate hotel databases and deploy the hub first.
- PR #19 (`security-hardening`) added [protection layers](SECURITY_REVIEW.md#protection-layers) that block hostile devices and close staff routes to guests. An image built from `main` at `71f2421` (PRs #1 to #22) passed all 45 emulator boot checks. A device on its guest port also failed to reach staff controls, was blocked for scanning, and a planted job and remote shell were reported.
- [Security](SECURITY_REVIEW.md) adds property security signals and optional local advisory triage. [Hot DB](SITE_CONTINUITY.md#live-database-standby-experiment) is a separate disposable database drill. Whole-appliance recovery remains cold.
- [Site directory](FLEET.md#site-directory-and-access) uses region, group, brand and site limits. Migrate hub and site databases before enabling the new console. New reporters share bounded staff metadata unless FLEET_SHARE_DIRECTORY=0.
- PR #18 (`staged-rollout`, on top of `combine-staff-alerts`) added [staged publishing](FLEET.md#send-to-a-few-hotels-first), [casting across hotels](FLEET.md#casting-across-hotels), [website names before sign-in and hotel DNS](PROPERTY_NETWORK_AND_CASTING.md) sandboxed host services, container log limits, weak Wi-Fi status, gateway settings export and import, and a gateway connection test.
- [Site continuity](SITE_CONTINUITY.md) adds cold VM takeover with an external owner, signed management licenses and per-hotel WireGuard support grants. My VPN lists personal grants. Resend preserves the term. The optional --mirror drill checks recovery on a second disk on one host. Apply both database migrations before upgrades. No relay or production credentials are provisioned by default.
- [Service quality](SERVICE_QUALITY.md) compares guest outcomes and reported OS releases. Metrics are per-process, rolling and anonymous. Updated appliance readings need a new image.
- [Fleet automation](FLEET.md#automated-incident-response) defaults to dashboard alerts. SMTP delivery and four bounded repair actions are opt-in. Upgrade the hub and migrate databases first.
- [Fleet health](FLEET.md) scores each reporting property and highlights deteriorating service checks. Upgrade the hub before hotel reporters. Repeated readings do not extend the forecast history.
- [Service monitor](MONITORING.md) now tracks standby feed loss and minute history. Deploy the CMS and backend together for incident acknowledgments. External scrapes are opt-in.
- One of nine emulated reboots of a `combine-staff-alerts` image with the `staged-rollout` host services installed by hand never came back. The next eight were clean and the cause is unknown. Older images had timeouts like it.
- Branch `security-gateway` (on top of `device-setup`) adds the [security gateway](SECURITY_GATEWAY.md): app control, threat blocking and isolation. It is off by default. [HARDWARE.md](HARDWARE.md) lists the first test unit. Nothing is ordered.
- Branch `front-panel` (on top of `security-gateway`) adds the [status light, port checks, console menu, management port and reset button](DEVICE_STATUS.md). The first try on a real computer is from a USB drive: [USB_TEST.md](USB_TEST.md).
- Branch `fleet-ai` (on top of `front-panel`) adds port forwarding, gateway checks and the hub's [Gateways page with an optional assistant](FLEET.md#gateways-and-the-assistant). No migration. Update the hub before the hotels. It also makes the image start on UEFI computers, so build images from this branch, not `front-panel`. The image built at `7a29cd9` passed all 65 checks on 2026-12-23. The build took 17 minutes and the tests 13. [How we compare](GATEWAY_COMPARISON.md).
- Next steps are in [TASKS.md](TASKS.md).

## Decisions

| Decision | Reason |
|---|---|
| An automatic hold lasts until a person decides, but at most 10 an hour and 3 for one cause a day | The owner wants to review, and one wrong signature must not cut off a whole hotel |
| Held staff sign-ins can't be approved from the hub | One stolen hub account would otherwise open every hotel |
| Channel packages use the channel group and sit in site settings, not in the TV class | One screen for every class, and no new publish step |
| Viewing is counted per channel and day only | Nobody needs to know what a room watched |
| HTTP discovery instead of multicast | The multicast responder exposed guest session IDs |
| New devices are matched at the hotel, never by the hub | Works offline, and hardware numbers stay at the hotel |
| One quiet TV never raises an alert | Guests switch TVs off |
| Hotel staff sign in centrally on the hub, with an authenticator code every time | One place to manage access; hotels stay outbound-only |
| zod 4 in every service | zod 3 used too much memory on oversized lists |
| Next.js 16 console | Security updates. Needs Safari 16.4+ and Node 20.9+ |
| No attack-signature rules for SQL and similar | Queries are parameterised, and such rules block real guests by mistake |
| Monitoring runs outside the API | It must still work when the API is down |

Longer reasoning is in [superpowers/specs](superpowers/specs).

## Gotchas

- Rule numbers in `security-service` decide how an alert is read, by range. A new range must not fall inside another one in `onEvent`.
- Automations run one after another and skip what is older than a few minutes. An action that waits for a slow device would make the answer to a threat late or lost, so leave an order and return.
- The console's root shell runs through the backend. A command that stops the backend must do it with `systemd-run`, or it ends halfway with the shell.
- `docker-compose exec` reads the keyboard even with `-T`. A command that asks a question afterwards must start it without (`stdio: ["ignore", …]`), or an answer typed early is lost and it waits forever.
- A reset or new gateway makes backups too, and they are empty. `awaiting-restore` in `/var/lib/casting-backup` keeps them from being copied.
- A switch's current VLAN list and its saved one are separate SNMP tables. Read the current one, write the saved one, and keep every other socket's bit as it was, because one write replaces the whole list.
- Saved network versions are not always what was in force: a restored backup, the first start and `PUT /ports` don't make one. To undo a change, use the `config` read just before it (`known` in `change-watch.ts`).
- The pretend guest may ask for a staff route only once in a visit. The API's shield counts each refusal, and blocks its address after ten.
- The hub refuses usage readings older than ten minutes. A test that stamps them at the start of the hour fails for most of every hour.
- `hotel-update` runs in a sandbox that lets it write only to `/run`, `/boot/efi`, `/srv/casting` and its own folder. If `casting-install-update` needs another place, change `hotel-update.service` and run `os-image/tests/update/run.sh`.
- A settings file deleted by hand comes back from its `.old` copy. Delete both.
- The cause rules are in `backend/src/investigate.ts`. Only kinds listed in `SHARED` in `fleet/causes.ts` are joined across hotels, so add a new kind there if two hotels can share it.
- FFmpeg waits up to ten seconds for a sound track that falls silent, and the picture stops with it. `iptv-hls` limits that with `-max_interleave_delta`, and only maps tracks the channel check really heard.
- Passkeys store the address they were made on. Changing the hub's public name means adding them again.
- Only the firewall and `hotel-pair` itself keep the hotel network away from the pair's database. A Linux device answers on every one of its addresses from every cable, so `169.254.213.x` needs its own rule.
- The `inet hotelgw_security` table never sees ARP. The check for a false gateway lives in its own table, `arp hotelgw_arp`, loaded from a second file.
- A device that is cut off still gets DHCP answers, so its address stays known and staff can find it.
- `app.addHook` throws once the server is listening. Register the hook with the routes, never inside a `start()` that `index.ts` calls after `listen`. Unit tests miss it unless they call `start()` after a request.
- A meeting room's `stayId` is `event:` plus the event's id. Check-in code must not treat it as a guest's stay.
- A new settings or key file kept by a host service must be added to `SETTINGS` in `casting-backup`, or a replacement device comes back without it.
- After joined ports change, systemd-networkd must restart. With a reload it keeps a pointer to the deleted link and the ports never join.
- Only one program can hold the kernel's multicast routing. `igmpproxy` or `smcroute` on the same machine stops `hotel-multicast` with "Address already in use".
- `igmpproxy` passed channels outside its list and ignored channels sent by the device itself, so `hotel-multicast` replaces it and the firewall enforces the list.
- Anything new that staff should see in **What happened**, or start an automation with, goes in `backend/src/events.ts` with the permission it needs, and gets its name in `cms/app/lib/events.ts`. A test compares the two.
- New readings go at the end of `METRICS` in `backend/src/trends.ts`. Its order is the order in the database.
- `month.ts` must not import `trends.ts`. Whether that loop breaks the start depends on the import order, and no test noticed it.
- A PPPoE line's `interfaceName` is `pppoeN`, while its cable is still `portN`. Use `portId` for anything about the socket (link, speed, light) and `interfaceName` for addresses, routes and firewall rules.
- Replies from a line's own address need their own rule before the first line check, or the kernel drops them. `network-config-service/test/auto-lines.sh` covers it.
- After changing the gateway rules run `network-config-service/test/enterprise.sh`. It checks them on a real kernel in 30 seconds.
- `portal-service` and `security-service` share `/var/lib/guest-names`. Safe search on guest networks needs that folder in both.
- After changing guest speed rules run `portal-service/test/shaping.sh`. After changing the firewall run `security-service/test/packets.sh` with each of `fence`, `apps`, `threats`, `tls` and `files`, one at a time. On a Mac set `DOCKER_DEFAULT_PLATFORM=linux/arm64`.
- Never run `networkctl reload` and then `networkctl reconfigure` on an internet line. With networkd 252, in a virtual machine whose DHCP server answers at once, the line had no address after 6 of 15 tries. Reload alone starts every port whose file changed.
- `port7` is the phone or modem on USB. It comes and goes, so never count it with the six ports, and keep its line in the plan while it is unplugged. Whatever compares or counts ports must leave it out.
- `casting-backup` checks each port's interface by itself. A new kind of interface has to be added there too, or every backup at that hotel fails.
- Never build or run the security engine drill on a laptop with 4 GB for Docker: it stopped other containers on 2026-12-30. Push to a `drill/…` branch and `.github/workflows/drills.yml` runs it on GitHub. It counts only when the last line is `ALL-PASS`.
- Alert rules send from the automation loop, so they stay silent while Automation is off.
- A test database that stands in for Prisma needs `siteConfig` for any channel route, because channel packages are read there.
- Open Live TV in a browser with `?view=iptv&room=101&tile=<tile id>`. Without the tile you get the home screen.
- `cms/Dockerfile` runs the development server, so building it proves nothing about `next build`. `Dockerfile.appliance` is the shipped console: 47 MB instead of 800 MB. The appliance simulator overlay uses it.
- SSL inspection must stay impossible on guest and TV networks. The service refuses it, not only the console.
- A new staff route that changes something needs a plain name in `cms/app/lib/audit.ts`, or `console-audit.test.ts` fails.
- systemd-networkd 252 crashes on `SendOption=43`. Vendor data goes through `SendVendorOption`.
- A new device that shows fewer than three ports runs on a stand-in layout (`ports.json.stand-in`). It sets itself up on the first start that shows three, unless somebody changed the layout. `network-config-service/test/first-start.sh` covers it.
- `network-config-service/test/enterprise.sh` and `dhcp-options.sh` check the generated rules against a real kernel in a container. Unit tests alone missed faults there.
- Packages in a developer's home folder (`~/node_modules`) hide a missing dependency from `tsc`. Only a clean image build or CI shows it.
- `next build` and `tsc` must not run at the same time in `cms`. The build rewrites types that `tsc` reads.
- The console's site settings still hold a `modules` list. Nothing reads it, so its page was removed.
- The hotel website (`websiteUrl` on the landing settings) opens on phones after TV pairing and after a new Wi-Fi sign-in. Migrate hotel databases before upgrading. A guest can pair without internet, so list the website under **Websites guests can open before sign-in** if guests pair before signing in.
- The casting QR code uses the saved **Pairing site host**, not the page address. After a laptop changes network the old address stays there and phones open nothing.
- Containers run without root's file powers. A socket owned by another user then fails with EACCES while `/health` stays green. Run `deployment/services/check.sh --disposable` after changing container powers.
- A new guest, TV or tablet route must be added to `DEVICE_ROUTES` in `backend/src/shield.ts`, or those devices get 403.
- The API judges visitors by address. `cms/client-address.cjs` stamps the real one, so keep it preloaded wherever the console runs.
- Hub actions for site staff run through the hotel's own routes using single-use in-process relay tokens (`relayTokens` in `auth.ts`). Add a new action in `fleet/site-actions.ts` and `fleet/delegate.ts`.
- Every session carries `version` (from the password hash). Hub sessions also need `mfa: true`, and recovery operators need `factor`. Tests that sign a hub token directly also set `mfaSecret` on the user, or get 401.
- `visibility()` does not limit site staff. Every fleet route must use the shared `guard` in `fleet/routes.ts`, which refuses them.
- The Linux network table keeps dead entries. `follow()` in `device-manager/src/setup.ts` keeps the present address until its entry goes, or a moved TV would flip back.
- A TV can report its Wi-Fi MAC while using its cable. Only a MAC read from the network (`macSeen`) proves another device took its address.
- `hotelId` lives in `fleet/access.ts`. Importing it from `report.ts` there causes a load-time import loop.
- Build the appliance from a clean `git archive HEAD` export. Stray ` 2` files get compiled and break the build.
- Compose frontends copy source at build time. Rebuild with `docker compose up -d --no-deps --build cms tv-landing`.
- Run Prisma inside the backend container, because Postgres is not published.
- macOS cannot bind-mount host service sockets. Use the `*_URL` settings.
- Images build and boot-test on GitHub's Intel machines from a branch named `image-test/*`. On this Mac the same work takes hours, and Docker's 4 GB of memory ran out and froze the test on 2026-12-23.
- Record a saved image's ID with `os-image/image-id.sh`, never `docker image inspect`. New Docker installs report another ID, and the appliance then refuses to start its containers.
- live-build can't add GRUB to an `hdd` image. `os-image/add-uefi.sh` adds it to the finished image instead, and copies the start options from the BIOS menu.
- An appliance built with `.env.example` boots, but its backend refuses the placeholder admin password. Build with real values, even for a test.
- Fastify refuses `addHook` once the server listens, and the whole backend stops. Modules whose `start()` runs after that must add their `onClose` hook when they are registered.
- Packets of a guest network with a speed limit never pass nftables' `ingress` hook, because the limit takes them aside first. Listen at `prerouting`. Docker Desktop's kernel has no speed limits and hides this, so trust the drill on GitHub.
- `/reach` in network-config-service stays outside `serial()`. Waiting for ping replies inside it would delay internet failover.
- The `os-image/tests` scripts need Python 3.11+. On a Mac with 3.9, two of them fail, so run them in a Linux container.
- dnsmasq applies only the closest matching `nftset` line to a name. List every set on each name's line, including the sets of its parent names.
- `registerMonitor` runs its last argument after every round. Service records, alert email and scheduled reports all hang on it, so a slow or throwing step there delays the others.
- `nameSet` exists in both `network-config-service` and `portal-service`, because one makes the firewall set and the other fills it. Both tests pin the same name.
- `cms/app/lib/app-catalog.json` must match `security-service/src/catalog.ts`, names included. `standard.test.ts` checks it.
- Reading a switch twice within ten seconds keeps the last speed. A shorter gap gave speeds above the socket's own.
- Pages that refresh add a `v=` field to the address. A new GET route must not refuse unknown fields.
- zod 4 times need seconds, and offsets need a colon (`+11:00`).

- Test containers that run systemd with `--privileged` can remove Docker's emulator for other processors, for every container. Intel databases then show as unhealthy and can't restart. Installing `qemu-user-static` in a privileged Debian container and registering `/usr/lib/binfmt.d/qemu-x86_64.conf` brings it back. `security-service/engine/Dockerfile` masks the units that do it.
- Allow-only networks must not hand a QUIC flow back to the kernel before its name is known, or hidden traffic gets through. `test/packets.sh` covers it.
- Rust's compiler crashes in Docker's emulator, so `security-service/engine/Dockerfile` cross-builds the Intel engine. `libhyperscan5` also needs `DEBIAN_FRONTEND=noninteractive` there.
- A new network space copies `rp_filter` from the machine. With it on, a device without an address drops the DHCP offer, so `hotel-guest-check` turns it off in its own space. Docker Desktop has it off and GitHub's Ubuntu has it on, so only CI shows this fault.
- Never wait on `/dev/input` with a normal read in Node. Each waiting read takes one of four worker threads and stops other file reads. `device-status/src/button.ts` opens it non-blocking.
- UEFI computers start the USB image through GRUB, not Syslinux. Live-build's GRUB menu waits forever unless `build.sh` adds a timeout.
- systemd restarts the computer at the first touch of a restart key. `reset-button.conf` turns that off, so `device-status` can time the hold.
- Host services save settings with `keep` and read them with `kept` (`src/kept.ts`, the same file in six services). Delete one with `forget`: with a plain delete the save before it comes back, which once undid a confirmed network change.
- After undoing a network change, save the good settings twice. The copy kept beside them must not be the rejected change.
- A new route that must never be reached from the hub goes in `mayCross` in `backend/src/fleet/remote.ts`.
- `tsc` can pass here and fail in the image, because `~/node_modules` hides missing types. Build the image from a clean export before pushing to `image-test/*`.

- Firewall counters go back to zero with each network change, so `policy-use.ts` adds them up. A policy is known there by what it matches, not by its name or place.
- A loop of cables brings this device's own address answers back in. `hotel-guest-check` and `security-service` both leave out its own hardware addresses, or it would cut itself off.

- Many devices ignore an ICMP refusal for TCP and wait. Refuse IPv6 with a TCP reset first (`REFUSE_SIX`), so they go back to IPv4 at once.
- A counter in an nftables `inet` table counts both families, but `ip saddr` in the same rule matches IPv4 only. Name the family with `meta nfproto`.
- hostapd 2.12 takes a WPA3 password from RADIUS only without hash-to-element (`sae_pwe=0`). With it, sign-in fails with "No PT available". So 6 GHz doesn't work there.
- GitHub's kernel has no simulated Wi-Fi radios. `portal-service/test/wpa3.sh` runs as the first program of a small virtual machine.
- Docker's macvlan networks don't survive a start in which their parent interface is missing: Docker gives up on the containers and forgets the network until it is made again. `casting-workloads` does that once at each start.
- Docker allows one macvlan network for each parent interface, so containers on a VLAN whose addresses changed have to move together.

- `in` is a reserved word in bash, so it can't name a function in a drill.
- A VLAN that is native on a port leaves it without a number in both directions. A device behind that port that sends the number is then not heard.
- With `br_netfilter` loaded, what passes between two ports of a bridge goes through our firewall as `iifname sw3 oifname sw3`. It needs its own accept rule.
- networkd 252 gives its DHCP leases only over D-Bus (`DHCPServer.Leases`, with the end in microseconds since boot), and forgets the list when it restarts. The DHCP page adds devices the gateway has heard from.
- networkd's DHCP server hands out the internet line's name servers when none are set, not its own address.
- The console sends back what a route gave it. A route that checks bodies strictly must not return a field it refuses: `createdAt` made every service area impossible to edit.

## Change log

- 2027-01-01: Programs are followed by fingerprint instead of in a sandbox (`gaps-8`). Running unknown files on the hotel's gateway would be a risk of its own, and sending them outside would share the hotel's files.
- 2027-01-01: The hotel checks a staff member's Microsoft or Google sign-in itself, although they sign in at the hub (`gaps-7`). Those companies answer only one fixed public address, but a stolen hub must not be able to let people into a hotel.
- 2027-01-01: Engineers get SSH keys signed for one hotel and a few hours (`gaps-6`). The hub only passes on the public half, and a person at the gateway has to agree, so a stolen hub can't open a gateway.
- 2027-01-01: Copies of backups go to the company's bucket through links from the hub (`aurora-command`). The bucket's key never reaches a hotel, and the hub never has the key that opens a backup, so neither one is enough to read a hotel's data.
- 2027-01-01: Looked at GraphQL because of worries about PostgreSQL's speed. Measured first: [a hotel after a year](FLEET_LOAD.md#one-hotel-after-a-year) answers in milliseconds, so REST and PostgreSQL stay (`shared-helpers`). Repeated helpers were merged at the same time.
- 2027-01-01: Timetables never touch access points or the hotel's TVs, so a planned night off can't look like a fault or start a repair (`gaps-5`).
- 2027-01-01: A report with charts is saved as a PDF from the browser's print window (`gaps-4`). It needs no new library, and CSV files stay plain for spreadsheets.
- 2026-12-31: Subtitles in Live TV are drawn by the TV, not burnt into the picture (`gaps-3`). One picture then serves every guest, whatever they chose, and the appliance doesn't have to convert channels it only copies today.
- 2026-12-31: One form for each network, a list of DHCP servers and leases, and one table of every route (`network-form`). Extra ports join a network through a VLAN-aware bridge that exists only while it is used, so other hotels' ports don't change.
- 2026-12-31: The owner asked for a full root shell in the console after all (`os-shell`). A stolen administrator sign-in then gives root, so the guide says who should have the role. It uses plain requests instead of a WebSocket, so the shield, the permission check and the audit log cover it like any other route. It never crosses from the hub.
- 2026-12-31: Added a command line to the console (`command-line`). It runs in the browser and uses the pages' own routes, so there is no second set of permissions or checks. A root shell was left out on purpose: one stolen password would own the operating system. New host routes give services, processes and logs, and restart one service.
- 2026-12-31: Containers can join a gateway network chosen in the console (`container-networks`). They use a virtual port and macvlan instead of a Docker bridge, because the firewall lets Docker's own bridges through unfiltered. The suggested addresses for a new network no longer overlap a larger one.
- 2026-12-31: Added backup internet over USB, fixed backups at hotels with a PPPoE line, and stopped network changes from restarting every internet line (`usb-backup`).
- 2026-12-31: SSL inspection can use a certificate signed by the company's own authority, and Apple devices get one setup file for their certificate (`own-ca`). A company signs a request instead of uploading its key, because a stolen authority key would let anyone imitate any website to its computers. The issuer's name is copied byte for byte: devices compare bytes, not text.
- 2026-12-30: Added device certificates, routes over IPsec, the iPad's languages and room status to Oracle (`device-certificates`).
- 2026-12-30: Added IPv6 and WPA3 for device passwords (`ipv6-wpa3`).
- 2026-12-26: Added networks missing on switches and the capacity forecast.
- 2026-12-26: Added the search for a guest's own router, rooms ready for guests and firewall advice.
- 2026-12-26: Added the pretend guest, restart by socket power and TVs off after check-out.
- 2026-12-26: Linked networks, areas, codes and pages, opened a hotel's controller from the hub, and tested power cuts (`linked-services`).
- 2026-12-25: Rebuilt the first page of both consoles around causes, with questions, a building view and a side panel (`live-operations`).
- 2026-12-25: Added Review, automatic holds, approval of new devices and browsers, casting repairs and channel care (`auto-defence`).
- 2026-12-25: Added incidents, website categories, threat lists, room Wi-Fi passwords, earlier programmes, the emergency message and casting tests.
- 2026-12-25: Added switch monitoring, events, availability targets, scheduled reports and app line rules.
- 2026-12-24: Merged PRs #28 to #30. Added the rating, timeline, automations, traffic history and live map.
- 2026-12-24: Added the hub tree, standards, device search and alert rules, and hotel channel packages, line history and connected devices.
- 2026-12-24: Added the TV headend, service areas, SSL inspection, room orders and lobby screens (`console-design`).
- 2026-12-24: Added the local appliance simulator.
- 2026-12-24: Grouped both consoles by product and gave hotel staff device checks on the hub.
- 2026-12-23: Combined `staff-alerts` with main, with one code screen for all hub accounts.
- 2026-12-17 Added casting, IPTV, temporary database, monitoring rule and appliance script checks to CI.
- 2026-12-17: Added PRD, ARCHITECTURE, RULES, DESIGN, TASKS and MEMORY.
