# Tasks

Updated 2027-01-02. Statuses come from GitHub and [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md).

## Waiting to merge

- [ ] `gaps-16`, on top of `gaps-15`: [parcels and lost property](GUEST_SERVICES.md#parcels-and-lost-property), and [bookings](GUEST_SERVICES.md#bookings) on the room iPad. Hotel and hub migration `20270119090000_kept_items`. No new package, no new appliance image. Also, from a first try with real devices: an idle Android TV no longer shows a fault, discovery asks again when Wi-Fi loses the question, and a screenshot works on TVs that print text before the picture
- [x] On `gaps-16`: [the hotel's page on an idle Chromecast](PROPERTY_NETWORK_AND_CASTING.md#the-hotels-page-on-an-idle-chromecast), with the room's code. New backend package `qrcode-generator`. Tried on one real Chromecast and one TV
- [ ] The hotel's page on a Chromecast: try it on TVs of other makes, translate "Room" and "Code", right-to-left text
- [ ] `gaps-15` (PR #70): [bookings for treatments, tables and courts](GUEST_SERVICES.md#bookings), and [larger text on the room TV](GUEST_SERVICES.md#larger-text-on-the-tv). Hotel and hub migration `20270118090000_bookings`. No new package, no new appliance image
- [x] `gaps-14` (PR #69, merged): [messages in the guest's language](GUEST_SERVICES.md#messages-in-the-guests-language), and [Wi-Fi through the ceiling](CONSOLE.md#wi-fi-coverage) on the coverage page. Hotel and hub migration `20270117090000_message_words_and_floors`. No new package, no new appliance image
- [x] `gaps-13` (PR #68, merged): [reception's messages as texts](GUEST_SERVICES.md#messages-as-texts), off until the hotel turns it on, and [walls drawn on the Wi-Fi coverage page](CONSOLE.md#wi-fi-coverage). Hotel and hub migration `20270116090000_guest_texts`. No new package, no new appliance image
- [x] `gaps-12` (PR #67, merged): [ordering from the guest's own phone](GUEST_SERVICES.md#ordering-from-the-guests-phone), off until the hotel turns it on, and [planning new access points](CONSOLE.md#wi-fi-coverage) on a floor. No migration, no new package, no new appliance image
- [x] `gaps-11` (PR #66, merged): [Wi-Fi coverage on a drawing of each floor](CONSOLE.md#wi-fi-coverage), and [a root shell on the hub's own server](FLEET.md#the-hubs-own-command-line), off unless it is added. Hotel and hub migration `20270115090000_floor_plans`. No new package, no new appliance image
- [x] `gaps-10` (PR #65, merged): [guest Wi-Fi codes by text message](CONSOLE.md#codes-by-text-message), and a passkey as well as a code for [a hotel's command line](FLEET.md#a-hotels-command-line-from-the-hub). No migration, no new package
- [x] `gaps-9` (PR #64, merged): the [Wi-Fi radio page](CONSOLE.md#wi-fi-radio) for Meraki and UniFi, and [a hotel's command line from the hub](FLEET.md#a-hotels-command-line-from-the-hub) for administrators. No migration, no new package. Needs a new appliance image. Update the hub first
- [x] `scene-physics` (PR #63, merged): a jointed lamp on the device (inverse kinematics), sparks with weight (particle simulation), light in the air with real shadows, blur for each moving thing, the ACES film curve and light scattering under the status light's cover, all in the [3D views](CONSOLE.md#3d-views). No migration, no new package
- [x] `gaps-8` (PR #62, merged): [downloaded programs known by their fingerprint](SECURITY_GATEWAY.md#downloaded-programs), and an offer to block apps a network never uses. No migration. Needs a new appliance image
- [x] `gaps-7` (PR #61, merged): [staff add their own phones with a work account](PROPERTY_NETWORK_AND_CASTING.md#staff-add-their-own-phones), and standby for Samsung hotel TVs in empty rooms. No migration. Needs a new appliance image. Update the hub first
- [x] `gaps-6` (PR #60, merged): [secrets of its own for each gateway, SSH keys signed for one hotel](AURORA_COMMAND.md#what-each-gateway-gets-for-itself), a warning for the first administrator password, [every hotel in Grafana](MONITORING.md#every-hotel-in-grafana), and a limit on how long the hub keeps its own audit log. No migration. Needs a new appliance image. Update the hub first
- [x] `aurora-command` (PR #59, merged): [one command to install, update, back up and restore a gateway](AURORA_COMMAND.md), copies in your own S3 bucket, and a limit on how long guest and staff records are kept. Hub and hotel migration `20270114090000_backup_copies`. Needs a new appliance image. Update the hub first
- [x] `shared-helpers` (PR #58, merged): repeated helpers merged, and an index for guest sessions. One migration
- [x] `gaps-5` (PR #57, merged): socket timetables, OSPF stub areas, charts in emailed reports and phone calls on the iPad. Needs a new appliance image
- [x] `gaps-2` (PR #54, merged): [IPv6 on a PPPoE line](PROPERTY_NETWORK_AND_CASTING.md#ipv6), [routes that block and more addresses on a network](PROPERTY_NETWORK_AND_CASTING.md#routes), the [network, globe and organisation in 3D](CONSOLE.md#3d-views) with each hotel's real place and weather, [alarms that switch the TV on](GUEST_SERVICES.md#alarms-that-switch-the-tv-on), [phone calls by code](GUEST_SERVICES.md#phone-calls), and the usual Linux tools in the [root shell](CONSOLE.md#system-shell). No migration. Needs a new appliance image. Update the hub first. Still to try: a real 3CX or 8x8 account, an alarm on real TVs, a provider with IPv6 over PPPoE
- [x] `joined` (merged with PR #53): brings in the second line of work, `adaptive-bfd` (58 commits: live routing with OSPF, BGP and BFD, reviewed container images, room turnover, fleet sessions and transfers, image monitoring, troubleshooting). 12 more migrations. Migrate the hub first. Needs a new appliance image
- [x] `network-form` (merged with PR #53): [one form for each network](PROPERTY_NETWORK_AND_CASTING.md#one-form-for-each-network) with its gateway address, bridge, DHCP, NAT and service area, plus [DHCP servers and leases](PROPERTY_NETWORK_AND_CASTING.md#dhcp-servers) and [every route](PROPERTY_NETWORK_AND_CASTING.md#routes). It also fixes saving a service area, which failed for every area. No migration. Needs a new appliance image
- [x] `os-shell` (merged with PR #53): a [root shell](CONSOLE.md#system-shell) in the console for administrators. No migration. Needs a new appliance image. Also [3D views](CONSOLE.md#3d-views) of the hotel, the device, its traffic and, on the hub, every hotel
- [x] `command-line` (merged with PR #53): a [command line](CONSOLE.md#command-line) in the console for status, processes, logs, tests, settings and restarts. No migration. Needs a new appliance image
- [x] `container-networks` (merged with PR #53): [networks for containers](PROPERTY_NETWORK_AND_CASTING.md#networks-for-containers), chosen and switched on in the console. No migration. Needs a new appliance image. Update the hub first
- [x] `own-ca` (merged with PR #53): [your company's own certificate authority](SECURITY_GATEWAY.md#your-companys-own-certificate-authority) for SSL inspection, a reminder before that certificate ends, and [one setup file for iPhone, iPad and Mac](PROPERTY_NETWORK_AND_CASTING.md#devices-that-sign-in-with-a-name-8021x). No migration. Needs a new appliance image
- [x] `usb-backup` (PR #51, merged; its image passed the boot test on 2026-12-31): [backup internet over USB](PROPERTY_NETWORK_AND_CASTING.md#backup-internet-over-usb) from an Android phone or a USB modem. It also fixes backups, which failed at every hotel with a PPPoE line, and network changes, which restarted every internet line and could leave one without an address. No migration. Needs a new appliance image. Update the hub first
- [x] `device-certificates` (PR #50, merged; its image passed the boot test on 2026-12-31): [a certificate for each device](PROPERTY_NETWORK_AND_CASTING.md#devices-that-sign-in-with-a-name-8021x), [learned routes over IPsec](PROPERTY_NETWORK_AND_CASTING.md#over-an-ipsec-link), the room iPad in nine languages, and room status to Oracle Hospitality. No migration. Needs a new appliance image
- [x] `ipv6-wpa3` (PR #49, merged): [IPv6](PROPERTY_NETWORK_AND_CASTING.md#ipv6) and WPA3 for device passwords
- [x] `finish-gaps` (PR #48, merged): [TV menus in the guest's language and writing to reception](GUEST_SERVICES.md#the-tv-in-the-guests-language), [orders sent to a till](GUEST_SERVICES.md#a-till), [802.1X](PROPERTY_NETWORK_AND_CASTING.md#devices-that-sign-in-with-a-name-8021x), and [OSPF and BGP](PROPERTY_NETWORK_AND_CASTING.md#routes-from-other-routers-ospf-and-bgp). Two migrations and a new appliance image
- [x] `close-gaps` (PR #47, merged; its image passed the boot test on 2026-12-30): [kitchen printers, housekeeping on the TV, photos for a group, news and a speed test from the TV](GUEST_SERVICES.md), and [names, VPNs and protection in firewall policies](SECURITY_GATEWAY.md#names-vpns-and-protection-in-a-policy). It also lets a locked film open with the remote. Two migrations. Needs a new appliance image. Still to try with a real receipt printer and property system
- [x] `guest-bill` (PR #46, merged; its image passed the boot test on 2026-12-30): [the bill and check-out on the TV, minibar, questions and automatic messages](GUEST_SERVICES.md), [warranties and a handover document](CONSOLE.md), and a world clock. It also fixes guests losing TV services on their last day. Two migrations. Needs a new appliance image. Still to try with a real property system
- [x] `policy-objects` (PR #45, merged; its image passed the boot test on 2026-12-30): [zones, service groups, hours and temporary access](SECURITY_GATEWAY.md#zones-hours-and-temporary-access) for firewall policies, and [offers on the TV with counts](CONSOLE.md#announcements-and-offers). One migration. Needs a new appliance image
- [x] `self-checking` (PR #44, merged): [networks that are missing on a switch](PROPERTY_NETWORK_AND_CASTING.md#a-network-missing-on-a-switch), found and added, and [what fills up next](CONSOLE.md#what-fills-up-next). No migration. Needs a new appliance image
- [x] `safe-changes` (PR #43, merged; its image passed the boot test on 2026-12-26): [network changes that are watched and undone](PROPERTY_NETWORK_AND_CASTING.md#watched-changes), and [hourly break-in attempts](PROPERTY_NETWORK_AND_CASTING.md#break-in-attempts) from every guest network. No migration. The attempts need a new appliance image
- [x] `proactive-care` (PR #42, merged): [guest speeds that follow the internet line](CONSOLE.md#speeds-that-tune-themselves), and [a count of what was fixed without anyone](CONSOLE.md#fixed-by-itself), also on the hub. No migration and no new image, but update the hub before the hotels
- [x] `next-automation` (PR #41, merged; its image passed the boot test on 2026-12-26): [a guest's own router found and its socket switched off](PROPERTY_NETWORK_AND_CASTING.md#a-guests-own-router), [rooms got ready for the next guest](CONSOLE.md#ready-for-guests), and firewall policies that are [switched off or limited to what they are used for](SECURITY_GATEWAY.md). No migration. Needs a new appliance image
- [x] `self-healing` (PR #40, merged): [a pretend guest](PROPERTY_NETWORK_AND_CASTING.md#a-pretend-guest), [restart by socket power](CONSOLE.md#restart-by-the-socket) and TVs off in empty rooms. No migration. Needs a new appliance image
- [x] `steady-rollout` (part of PR #40): [system updates from the hub](FLEET.md#system-updates) to a few hotels first, and [a warning for a TV in the wrong room](DEVICE_SETUP.md#a-tv-in-the-wrong-room). One hub migration, `20261231100000_releases`. Needs a new appliance image
- [x] `any-line` (PR #39, merged): [PPPoE and automatic lines that back each other up](PROPERTY_NETWORK_AND_CASTING.md#automatic-wan-selection), [earlier network versions](PROPERTY_NETWORK_AND_CASTING.md#go-back-to-an-earlier-version), [restart after a freeze or crash](DEVICE_STATUS.md#power-cuts-freezes-and-crashes), and on the hub a chosen version for each TV model and threats per hotel. Update the hub first (one migration)
- [x] `linked-services` (part of PR #39): [switches on each network](PROPERTY_NETWORK_AND_CASTING.md#switches-on-each-network), a check that follows each network to its area, page and codes, [a sign-in page run by the brand](PROPERTY_NETWORK_AND_CASTING.md#a-sign-in-page-run-by-the-hotel-brand), [a hotel's controller opened from the hub](FLEET.md#open-a-hotels-controller-from-the-hub) and [settings that survive a power cut](SITE_CONTINUITY.md#power-cuts). One migration and a new appliance image
- [x] `network-equipment` (PR #32, merged): [switches and access points](CONSOLE.md#switches-and-access-points), [meetings and events](CONSOLE.md#meetings-and-events), [availability and scheduled reports](CONSOLE.md#availability-and-scheduled-reports), [availability across hotels](FLEET.md#availability-across-hotels), and a line per app. Two migrations. Not tried on real switches, a real mail server or two real internet lines.
- [x] `lag-igmp` (PR #33, merged): joined ports with LACP or a spare cable, and an IGMP querier and proxy for TV channels. Needs a new appliance image. Its image passed the boot test on 2026-12-25
- [x] `deep-platform` (PR #34, merged; its image passed the boot test on 2026-12-25): [incidents, categories, threat lists, hidden data and floods](SECURITY_GATEWAY.md#incidents-lists-and-hidden-data), [a Wi-Fi password for each room](PROPERTY_NETWORK_AND_CASTING.md#a-wi-fi-password-for-each-room), lines chosen by quality, [earlier programmes](CONSOLE.md#earlier-programmes), [an emergency message](CONSOLE.md#emergency-message), and [casting quality and tests](CONSOLE.md#casting-quality-and-tests). No migration. Needs a new appliance image
- [x] `live-operations` (PR #38, merged; its image passed the boot test on 2026-12-25): [causes, the building, a day on one line, questions and the side panel](CONSOLE.md#overview), and [causes across hotels](FLEET.md#what-is-wrong-across-hotels)
- [x] `paired-devices` (PR #37, merged; its image passed the boot test on 2026-12-25): [a spare device that takes over by itself](SITE_CONTINUITY.md#a-spare-device), [sound languages for Live TV](CONSOLE.md#sound-languages) and [passkeys for the hub](FLEET.md#passkeys). One migration and a new appliance image
- [x] `auto-defence` (PR #36, merged; its image passed the boot test on 2026-12-25): [Review](CONSOLE.md#review), [automatic holds and approval of new devices](SECURITY_GATEWAY.md#automatic-holds-and-review), held staff sign-ins, casting repairs, and TV channels that hide themselves or refuse another sender. One migration and a new appliance image
- [x] `pro-platform` (PR #35, merged; its image passed the boot test on 2026-12-25): [IPsec links](PROPERTY_NETWORK_AND_CASTING.md#ipsec-links-to-other-makers-firewalls), [device behaviour and your own signatures](SECURITY_GATEWAY.md#device-behaviour-and-your-own-signatures), [films](CONSOLE.md#films), [casting in meeting rooms](PROPERTY_NETWORK_AND_CASTING.md#meeting-rooms) and [complete backups](SITE_CONTINUITY.md#a-spare-device). Two migrations and a new appliance image

PRs #1 to #43 are merged. Images built from PRs #29 and #30 passed the boot test and break-in attempts on 2026-12-24.

## Before deploying

- [ ] Connect one real Meraki and one real UniFi controller and compare the channels with the maker's own page. Then try a channel on one Meraki access point at a quiet hour, and put it back
- [ ] Send a Wi-Fi code through a real Twilio account to a real phone in each country you sell to, and sign in with it
- [ ] Get a [message as a text](GUEST_SERVICES.md#messages-as-texts) on a real phone, through a real Twilio account
- [ ] Scan the code on a real room TV with an iPhone and an Android phone, and [order](GUEST_SERVICES.md#ordering-from-the-guests-phone)
- [ ] Check in a guest with a language in a real property system, and see a message arrive in it
- [ ] Compare [Wi-Fi coverage](CONSOLE.md#wi-fi-coverage) with readings from a phone on a real floor
- [ ] Install [the hub's own command line](FLEET.md#the-hubs-own-command-line) on a real hub server
- [ ] Open a hotel's command line with a real passkey, on the hub's own web address
- [ ] Open a real hotel's command line from the hub over its usual line. Then run `aurora hub-shell off` there and see it refused
- [ ] Make the company's recovery key, store it in two places, and restore one hotel from the real bucket onto a spare gateway before you rely on it
- [ ] Check how long each country wants Wi-Fi records kept, and set it under **System → Audit log**
- [ ] Bridge an unused port onto a VLAN of the real switch port. See a laptop on it get an address, and the TVs on the same trunk stay up
- [ ] Print a test and a real order on each receipt printer model. Pull the paper out and see the order wait, then print
- [ ] Turn on room status for one FIAS and one Oracle hotel, mark one room, and see it change in the property system
- [ ] On each switch brand you use, take a guest VLAN off one access point's socket at a quiet hour. See it named under **Switches and access points**, then added back. If the switch shows **Not known**, it does not offer the standard VLAN list
- [ ] After four weeks at the first hotels, compare **What fills up next** with the provider's own graphs
- [ ] Make a harmless network change at one hotel and see **Nothing got worse** half an hour later. Then break guest Wi-Fi on purpose at a quiet hour, and see it put back
- [ ] Read the first **break-in attempts** of each hotel. Check that they set off no alarm in its own TVs, printers or security tools
- [ ] Turn on **Speeds that tune themselves** at one busy hotel for a week, and compare the delay in the evening with the week before. The limits (85% full, 2.5 times the usual delay) were never tried on a real line
- [ ] Plug a home router into a guest socket behind each switch brand you use, and check that only that socket goes dark and comes back
- [ ] Turn on **Get rooms ready automatically** on one floor's worth of check-outs, and compare it with what housekeeping finds
- [ ] Restart one real access point by its socket on each switch brand you use, and check that only that socket goes dark
- [ ] Compare **Network → Guest test** with a real phone on every guest network of one hotel
- [ ] Check a guest out and see that the room's Android TV goes to standby. Then the same with a Samsung hotel TV: its app needs Samsung's partner right `systemcontrol`, and the address `$WEBAPIS/webapis/webapis.js` has to open from a hosted page `[VERIFY]`
- [ ] Ask LG for its Pro:Centric guide and look up how a page puts the TV into standby. Nothing public says it
- [ ] Add a real iPhone, Android phone and Windows computer with a real Microsoft and a real Google work account
- [ ] Send one release from a hub to two real A/B appliances, then a broken one, and watch it go back
- [ ] Swap two TVs at a hotel whose switches are watched, and check that both are named
- [ ] Try a real PPPoE line and a real 4G router as backup, and pull each cable during a call
- [ ] Check that the chosen computer has a hardware watchdog (**System → Ports, light and console**)
- [ ] Pull the plug of a real appliance during a save, a few times, and check it starts by itself when power returns
- [ ] Open the controller of a real hotel from the hub over its own internet line, and lose that line in the middle of a network change
- [ ] Try a brand's real sign-in page, and turn NAT off with a real internet provider's route
- [ ] Try the assistant with a real `ASSISTANT_KEY`, and compare its answers with what an engineer finds
- [ ] Compare the causes with real faults at one hotel before relying on them. They were tried only on made-up faults
- [ ] Run **Automatic actions** at one hotel for two weeks before turning them on elsewhere, and count the devices cut off by mistake
- [ ] Try the sender check with a real headend and switch, and a hold with a real phone, TV and Chromecast
- [ ] Rebuild the containers and apply the new migrations
- [ ] Set `JWT_SECRET` to a random value of at least 32 characters if it is still the example value
- [ ] Check that the hub's HTTPS proxy sets `X-Forwarded-For`
- [ ] Update the fleet hub before the hotels
- [ ] Add `FLEET_MFA_KEY` to the hub's secret store and warn hub staff they will set up an authenticator at their next sign-in
- [ ] Confirm room iPads run iPadOS 16.4 or later
- [ ] Add any custom console hostname to `allowedDevOrigins` in `cms/next.config.js`
- [ ] Test a real printer and VoIP phone on the guest network with the new appliance image
- [ ] Test fleet email against a controlled relay and verify each opt-in repair on pilot equipment before enabling it across hotels
- [ ] Calibrate fleet health deductions and warning thresholds against recorded hotel incidents before using them for dispatch

## Service quality follow-up

- [ ] Commission a private relay, verify signed license delivery on deployed hardware and test HTTPS and SSH identities across two authorized properties. See [Site continuity](SITE_CONTINUITY.md).
- [ ] Exercise independent hypervisors and exclusive storage fencing, including loss of the management network. Record physical recovery time.
- [ ] Run [two-node gateway failover and receiver isolation tests](SERVICE_QUALITY.md#market-comparison-and-remaining-tests) before a multi-property rollout
- [ ] Validate disk and memory pressure and boot reporting in the next signed appliance build
- [x] Hold bulk publishing until the first hotels confirm and stay healthy (`staged-rollout`)
- [ ] Measure real TV first frame and display revision receipts, then add them to the staged publishing check

## Automatic device setup

- [x] Expected TVs and iPads, new device list, address following and the hotel, floor and room tree (`device-setup`). See [DEVICE_SETUP.md](DEVICE_SETUP.md)
- [ ] Check what each hotel TV model reports, and claim a room with a real iPad through device management
- [ ] Build the iPad app in Xcode. The new code was only checked for syntax
- [x] Add expected devices from the hub: [open the hotel's controller](FLEET.md#open-a-hotels-controller-from-the-hub) and add them there. `backend/test/fleet-remote.test.ts` keeps it open
- [x] Show the switch port of each device (`network-equipment`)
- [x] Warn when a TV is in the wrong room (`steady-rollout`)
- [x] Firmware targets for each model, with a list of devices that are behind (`any-line`)
- [x] Sign-in with a name (802.1X), so a copied MAC address is not enough

## Security gateway

- [x] App control, threat blocking and device isolation, with a console page and monitoring (`security-gateway`). See [SECURITY_GATEWAY.md](SECURITY_GATEWAY.md)
- [ ] Approve and order one test unit from [HARDWARE.md](HARDWARE.md), then measure real inspected speed
- [ ] Test a Xeon D server's 25 Gb ports. The image already includes `firmware-misc-nonfree` and `intel-microcode`
- [x] Country blocking, safe search and decoy addresses (`fleet-organisation`)
- [ ] Measure upload limits and fair sharing on the test unit. Docker on a Mac lacks the kernel parts
- [ ] Run a speed test on a gateway with two real internet lines
- [ ] Send an alert rule to a real Slack, Teams and mail server
- [x] Security totals for each hotel on the hub (`any-line`)
- [x] Send threat reports to a central log system (`console-design`)
- [ ] Try log export against a real TLS log server
- [ ] Measure SSL inspection on the test unit, and try it with real staff laptops and phones
- [x] The hotel's own certificate authority (`own-ca`). Still to try with Active Directory Certificate Services
- [x] Custom signatures
- [ ] Watch traffic between local devices through a mirrored switch port
- [ ] Adult content list, with a licence that allows commercial use

## Device status and hardware

- [x] Status light, port checks, console menu, management port and reset button (`front-panel`). See [DEVICE_STATUS.md](DEVICE_STATUS.md)
- [ ] Boot a spare computer from USB with [USB_TEST.md](USB_TEST.md)
- [ ] Try a real status light, serial cable and button
- [ ] Find a manufacturer with the list under [Our own case](HARDWARE.md#our-own-case)
- [x] Use a hardware watchdog, so a frozen device restarts by itself (`any-line`)
- [x] Show each hotel's status light on the hub (`fleet-ai`)

## Consoles by product

- [x] Both consoles grouped by product, with policies, source NAT, SD-WAN, VPN, DHCP options, private VLANs and a sign-in page for each network (`product-console`). See [CONSOLE.md](CONSOLE.md)
- [x] Hotel staff can check and restart their own devices from the hub
- [x] An image built from `product-console` (`ed2b7ba`) on GitHub passed all 65 checks on 2026-12-24, with emulated network hardware
- [ ] Try VPN, SD-WAN rules and VLANs on real network hardware and a real switch
- [ ] Connect a real phone and a laptop to the staff VPN

## TV headend and guest services

- [x] Tuner and network inputs, channel scan, backup sources and output to the TVs, tested on generated signals (`console-design`). See [HEADEND.md](HEADEND.md)
- [ ] Connect a real tuner, aerial, dish and decoder card
- [x] Channel groups for each TV class, a PIN lock and viewing figures (`fleet-organisation`)
- [ ] Try the PIN pad with real LG, Samsung and Android TV remotes
- [x] Pause and go back in live TV (`advanced-platform`), tried with FFmpeg and Chrome
- [ ] Try pausing with real Samsung and Android TV remotes, and measure memory with 16 busy channels
- [x] Watch earlier programmes and start again (`deep-platform`), tried with FFmpeg and Chrome
- [ ] Try earlier programmes on real LG, Samsung and Android TVs
- [ ] Try the emergency message on real TVs, with a real fire panel relay
- [ ] Order from a real room TV and iPad, and post the charge to a real property system
- [ ] Pair a real lobby screen
- [ ] Paid films, kitchen printers and card payments

## Not tested yet

- [ ] An IPsec link to another maker's real firewall, films on real TVs, casting from a laptop in a meeting room, and restoring a full backup onto a second real device
- [ ] An appliance image built from `console-design`, which adds DVBlast and two services
- [ ] Casting rules, volume and the live wall on real Chromecasts. They were tested against 120 pretend ones over the real protocol
- [ ] Casting tests on real Chromecasts, and whether they switch each TV on
- [ ] Room Wi-Fi passwords on real access points
- [ ] Lines chosen by quality on two real internet lines
- [ ] Real room TVs and iPads
- [x] An image built from `security-hardening` (`c2a6b28`) passed all 45 emulator boot checks on 2026-12-23, plus 12 checks of attacks from its guest port. The emulator had 1.5 GB of memory and no real network hardware
- [x] Images built from `main` passed the same 57 checks on 2026-12-23, at `48b42ab` (PRs #1 to #20) and `71f2421` (PRs #1 to #22). The second also passed a check that a hotel website saves, refuses unsafe addresses and reaches a guest device. Its emulator had 1.25 GB of memory
- [ ] An outside penetration test
- [ ] Real appliance hardware
- [x] An image built from `security-gateway` (`592ba21`) passed every emulator boot check on 2026-12-23, with the attack checks and the hotel website check. Real network hardware is still untested
- [x] An image built from `fleet-ai` (`7a29cd9`) on GitHub passed all 65 checks on 2026-12-23. It starts from a USB drive with UEFI, blocks the attack checks, restarts and resets from the button input, and starts the console menu. The light, button and serial port were emulated
- [x] An image that includes the `staged-rollout` host services, built from `main`
- [ ] An emulated reboot that hung once in nine. Watch for it on real hardware
- [ ] A real mail provider for alert emails
- [ ] Real Microsoft Entra and Google Workspace sign-in (needs test app registrations)
- [ ] Authenticator setup with a real phone app
- [ ] End-to-end integration against a real hotel PMS. On 2026-12-31 a stand-in that speaks FIAS connected, synced, checked a guest in and out, and the rooms followed
- [ ] The TV checkout against a real Stripe test account. On 2026-12-31 its requests passed Stripe's own mock server, which checks every field but keeps nothing
- [x] Going back to the version before `os-shell`, on copies of a console's and a hub's data (2026-12-31). Every table and every settings file came back
- [x] 3D views in Safari on a simulated iPhone 18 Pro (2026-12-31), with live TV signals. A real phone is still untested

## Feature gaps against other platforms

[FEATURE_COVERAGE.md](FEATURE_COVERAGE.md) lists every feature we compared on 2026-12-30, including what is missing.

Found on 2026-12-23 by comparing public product pages and recordings of other hotel systems. Most useful first.

- [x] Weak Wi-Fi status for cast devices. The field comes from unofficial documentation, so check it on a real device
- [x] Ping and traceroute from the gateway screen
- [x] Export and import of gateway settings
- [x] Port forwarding, name lookup, device and route tables, packet recording and a day of internet history (`fleet-ai`)
- [x] Gateway faults for all hotels on the hub, with an optional assistant. See [FLEET.md](FLEET.md#gateways-and-the-assistant)
- [ ] Try the assistant with a real Claude key. So far it was tested against a stand-in
- [x] A choice of line per app for guests (`network-equipment`)
- [x] A phone or USB modem as backup internet (`usb-backup`). Still to try with real ones. iPhones, modems that need commands to connect (QMI, MBIM), and a phone's Wi-Fi hotspot do not work
- [x] VPN between hotels and for staff, and a choice of line per network or service (`product-console`)
- [x] Port forwarding with more than one internet line (`product-console`)
- [x] One-to-one address mapping (`advanced-platform`)
- [x] IPsec for sites with other brands (`pro-platform`)
- [x] Log export to a hotel's own log server (`console-design`)
- [x] [Joined network ports](PROPERTY_NETWORK_AND_CASTING.md#joined-ports-lag) and [TV multicast](PROPERTY_NETWORK_AND_CASTING.md#tv-multicast-igmp) (`lag-igmp`)
- [ ] Try LACP with a real switch, and multicast with real TVs and a switch that uses IGMP snooping
- [x] [Passpoint for guests](PROPERTY_NETWORK_AND_CASTING.md#joining-by-itself-passpoint), and [charts in every report](CONSOLE.md#reports-with-charts) (`gaps-4`)
- [ ] Install the Passpoint file on a real iPhone and Android phone, with a real Hotspot 2.0 access point
- [x] [OSPF stub and NSSA areas](PROPERTY_NETWORK_AND_CASTING.md#routes-from-other-routers-ospf-and-bgp), [switch sockets on a timetable](PROPERTY_NETWORK_AND_CASTING.md#sockets-with-a-timetable), charts in emailed reports, and [phone calls on the room iPad](GUEST_SERVICES.md#phone-calls) (`gaps-5`)
- [ ] Try a socket timetable on a real switch, and look at an emailed report in Outlook, Gmail and Apple Mail
- [x] WPA3 for room passwords (`ipv6-wpa3`)
- [x] A certificate for each device (EAP-TLS), and routes learned over IPsec links (`device-certificates`)
- [ ] Install a device certificate on a real iPhone, Android phone and Windows computer, and swap routes with a real cloud over IPsec
- [ ] Try WPA3 room passwords on a real access point, and IPv6 with a real provider
- [ ] Try 802.1X on a real access point and switch, OSPF and BGP with another maker's router, and the till link with a real till
- [x] [A spare device that takes over by itself](SITE_CONTINUITY.md#a-spare-device) (`paired-devices`)
- [ ] Try the spare device on two real devices with a real switch, internet line and TVs. Pull each cable and the power
- [ ] Try sound languages with a real headend, and on real Samsung and Android TVs
- [x] [Subtitles in Live TV](CONSOLE.md#subtitles) (`gaps-3`)
- [x] One "ready to open" check per hotel (`gaps-3`), [described in the console guide](CONSOLE.md)
- [ ] Use the "ready to open" check at a real opening
- [ ] Try subtitles with a real headend, and on real Samsung and Android TVs
- [x] [IPv6](PROPERTY_NETWORK_AND_CASTING.md#ipv6) (`ipv6-wpa3`)
- [x] Own signatures and learned device behaviour (`pro-platform`)
- [ ] A sandbox that runs unknown files. Fingerprints are done
- [ ] Secure Boot on certified hardware

## Not started

- [ ] Upgrade the test tools (vitest 2 to 5). Their known holes affect developers' machines only, never a hotel
- [ ] Deploy [monitoring rules](MONITORING.md) to a test collector and verify Alertmanager delivery
- [x] Grafana fleet dashboard (`gaps-6`)
- [ ] Serial and HDMI console
- [x] Per-box SSH keys and secrets for a fleet (`gaps-6`)
- [ ] Certify appliance hardware. Candidates are in [HARDWARE.md](HARDWARE.md)

## Housekeeping

- [ ] Remove the stray ` 2` copies (65 in `git status` on 2026-12-17). Compare each with its original first
- [ ] Confirm the expanded CI jobs on the next pull request run
