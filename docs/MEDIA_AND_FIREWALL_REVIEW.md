# Media, Fleet and firewall acceptance review

This review maps the supplied 78-page *Nonius TV+* presentation and the visible configuration steps sampled from *fortigate-detail.MOV* to this checkout. The vendor presentation includes a roadmap on pages 14–16. Neither an illustration nor a roadmap establishes that a feature ships, has certification, or will work on a particular TV. The source files and their site details stay outside Git.

## Operator walkthrough

### Add the second administrator once

1. On the trusted Fleet host, verify the person's identity and agree on a new lowercase username. On the local Docker installation run `docker exec casting-fleet-local-fleet-api-1 node dist/fleet/invite-second.js colleague.username`. Replace the last argument. Only the host can issue this invitation. It requires exactly one administrator with an active authenticator and no separate host authority restriction. No additional login is created at this step.
2. Give the single-use code privately to the intended administrator. Never put it in a URL, chat log or ticket. On localhost, open [Join Fleet](http://localhost:3080/fleet#join-admin) in a separate browser profile. For a hosted installation use the configured HTTPS Fleet origin. The recipient sets their own password of at least 16 characters, enrols an authenticator and saves their private recovery codes.
3. Compare the receipt directly with the recipient over a separate trusted channel. In [Admin centre](http://localhost:3080/fleet#admin-centre) open Administrators, refresh and verify the username. Confirm the receipt and enter a fresh authenticator code. Cancel if anything differs. Only approval creates the second account. The whole process expires after 15 minutes. Five invalid factor or receipt attempts invalidate the invitation.
4. Test both identities in separate browser profiles. Use ordinary user administration for later changes. This flow does not designate emergency recovery or privilege-change authorities. Those require separate host configuration. Revoking an invitation cannot revoke an account already activated.

### Manage compliance and investigate an incident

1. Open Equipment. Choose TVs, Casting devices or Gateways and a scope. The closest enabled unit policy wins. Retiring a unit policy exposes any inherited policy. Set the maximum reading age and optional firmware matching, OS target or redundancy requirement. Submit a reason.
2. A different eligible administrator reviews the change under Approvals. Inspect reporting age, actual version, target version and findings per hotel and room. Unassigned, unverified and out of policy mean different things. A missing sample cannot prove compliance. Setting a firmware or OS target does not install software.
3. Open a device with a current fault. Request supported diagnostics, an Android TV or Chromecast restart, or recovery of the guest portal. Each requires a separate review. The controller must opt into remote changes and advertise the necessary capabilities. Approval can become invalid if assignment, authorisation, policy or evidence changes. An unconfirmed action warrants a fresh diagnostic check before another request.
4. An acknowledgement records what the adapter accepted. Verify the next fresh report before closing the incident. Keep support on hold while investigating a compromised site. Never reboot an appliance to resolve an unverified reading.
5. Open Media insights, select live or simulation, and filter by hotel, ID or region. Expand a service to see incomplete outcomes, retries that recovered, missing telemetry and thresholds. The report refreshes every five minutes. Existing guest alerts and their delivery schedules remain separate.

### Review access before committing a gateway change

1. Configure the parent port and tagged networks in Interfaces. Check the subnet and intended service for each VLAN. In Firewall policies open Security zones. Select named inside interfaces or VLANs, keeping guest and private networks separate. Each member can belong to one zone.
2. Choose a source, destination, TCP or UDP port and Block or Allow. Internet covers every WAN. Review every concrete path. A broader previous rule blocks a redundant addition. Earlier address-list matches produce warnings. The draft has a maximum of 128 policies. The generated rules are a snapshot. Changing a zone later leaves those rules unchanged. Review the ordered list and the existing policy finder.
3. Under NAT open Virtual IPs and choose the incoming WAN, public address, protocol, outside port, destination network or VLAN, internal address and port. Prefer a specific public IP and a narrow source list. A blank public IP matches local addresses on the chosen ingress. A blank source list allows any source if enabled. New port forwards start blocked. A blocked VIP drops the entire selected inbound service before translation, including packets for existing translations. It retains the address reservation. One-to-one NAT is managed separately.
4. Review the generated configuration and firewall diff from the gateway draft. Validate management reachability and an independent recovery path. Test changes in the simulator before a maintenance window. Confirm only after testing permitted and denied paths. The existing apply workflow reverts an unconfirmed change after two minutes. Keep the controller and network service versions together. Older validators may reject the new fields.

### Plan hotel capacity and reuse trusted addresses

In [Firewall policies](http://localhost:3000/security/policies), expand **Hotel capacity planner**. Enter peak device counts, connections per device and a free capacity target. For example, 194,700 estimated connections require 259,600 entries per appliance at a 25% reserve. This is a sizing estimate. Changing inputs or pressing Reset leaves the deployed firewall untouched.

Under [Address lists](http://localhost:3000/security/addresses) create a list of trusted source addresses. Select it on [NAT and port forwarding](http://localhost:3000/security/nat) for a VIP or a one-to-one mapping. The list supplies both the translation and forwarding rules. A list edit affects all linked paths on the next gateway apply. The editor lists dependencies and blocks deletion while referenced. Replacing a linked list with individual addresses blocks a VIP or clears the open ports on a one-to-one mapping. Verify the intended sources before reopening inbound access.

### Assign a guest portal

In [Sign-in pages](http://localhost:3000/gateway/portals), the large preview opens the default hotel design. Choose a template to prefill the new page dialog or duplicate an existing page. Creating a page does not assign it to a network. Use **Service areas** to choose where it appears. Search custom pages by page or area name.

### Schedule and verify firewall policies

In [Firewall policies](http://localhost:3000/security/policies) add or edit a policy, select **Limit to weekly hours**, and choose the starting days. The day and clock are UTC. A Saturday 22:00–02:00 window starts Saturday night and stops before 02:00 Sunday. Enter a time in **Which policy decides?** to check both sides of the boundary before applying anything.

The first active match decides new connections. Outside the window the next policy or network default applies. Add an explicit fallback block if the network would otherwise allow the service. Established sessions can continue. A schedule on a forwarding policy does not schedule a VIP. Keep the gateway clock synchronised. Schedule changes reset the policy’s usage history, and both halves of an overnight rule share its counter.

### Investigate casting across rooms

[Quality and tests](http://localhost:3000/casting/quality) groups the last failed receiver tests by stage over a rolling 30 minutes. Three distinct rooms at the same stage trigger a shared warning and hold new automatic restarts for that stage. A receiver failing to answer, a player failing to open, a clip failing to load and a stalled clip have different suggested checks. Recheck the rooms after investigating the common path. A warning can age out without a successful test. Busy and interrupted tests do not count.

The controller checks again before sending a test clip. It requires a live, assigned receiver with a recent inventory reading, an active non-meeting room without guest or reservation details, no active casting session, no current playback or pending receiver cleanup in the room, and no enrolled TV awaiting a reset. It cannot detect an unrecorded occupancy or guarantee what happens after dispatch. Automatic testing still requires an enabled schedule. The clip test covers managed Cast receivers. Separate physical checks are required for AirPlay, broker revocation and sign-out inside native apps.

### Plan a TV announcement

In [Announcements](http://localhost:3000/iptv/announcements) use a content editor account to preview the banner, enter UTC times and inspect the repeat dates. One-time messages may start immediately or stay available indefinitely. Daily and weekly series require both endpoints, with two to twelve non-overlapping occurrences. The first start is also shown in the browser’s time zone. Repeats stay on UTC through daylight saving changes.

Each occurrence is an independent record. Search the calendar to pause, resume, edit or remove a single occurrence. Refresh and reopen after a conflicting edit. The controller records the actor, action and outcome in its existing audit trail. Public responses, TV home content and the tablet feed all use the same start-inclusive, end-exclusive window. TV classes can disable announcements. Live means eligible for delivery. Online devices depend on their refresh cycle and offline devices can retain a previously fetched view.

The calendar counts enrolled TVs reporting the current message revision. The TV app waits for at least half the banner to be in a foreground viewport for one second. Editor previews do not send receipts. The controller checks the TV token and active room, rejects pending resets, and records each TV once per revision. Editing, pausing or resuming starts a new revision. Deleting an announcement or TV deletes the corresponding receipts. Older clients, missing browser support and offline screens can leave gaps. These are application reports, without proof that a person read the message or that an external panel was powered on.

## Guide comparison

| Pages | Available evidence in this project | Further acceptance work |
| --- | --- | --- |
| 1–6, 12–13 | Fleet, controller and TV clients, local media, TV classes and room assignment | Test the exact TV, set-top box and firmware matrix, offline cache misses, regional OTT rights and failover |
| 7–11, 19–21, 33–35, 53–58, 70–71 | Theme, scene, class and assignment editors under `cms/app/components/tv`, previews and remote navigation | Validate each carousel, mosaic, grid and slide variant on remotes, including overscan, contrast and long translations |
| 14–18 | Roadmap and packaging material | Track commercial commitments separately from acceptance criteria |
| 22–25 | Fleet sign-in, sessions, audit, admin reviews, device commands and new equipment rules | Verify vendor maintenance menus, supported remote actions and boot confirmation for each hardware adapter |
| 26 | Hotel casting starts, app usage, TV/radio minutes, guest journeys, new engagement and regression analysis | Add verified impression, click and booking attribution for campaigns. Validate report retention and delivery with hotel staff |
| 27–30 | Headend import, TV/radio lineup, XMLTV sync, HLS, catch-up, information tiles and pairing | Verify coax tuner control, licensed OTT lineups, all requested languages and QR web-app coverage on target devices |
| 31–40 | TV home, service messages, stay-aware guest controls, turnover, wake requests | Verify protected OTT sign-out after offline checkout, folio accuracy, express checkout and timed good-night messaging with each PMS |
| 41–44 | Pairing views, guest access, weather and local information | Verify signed room isolation for every QR destination, live flight data and maps with property providers |
| 45–49 | Cast and AirPlay workflows, discovery, checkout, room-aware test controls and shared Cast failure detection | Require receiver certification evidence and two-room tests on real TVs with an approved broker |
| 50–52, 59–63 | Dining, local library, playlists, video, music, pages and galleries | Exercise offline playback, purge/version consistency, cache capacity and accessible directory navigation |
| 64–66 | Guest orders, staff requests, survey and room messaging interfaces | Verify POS posting, reversals, duplicate prevention and HotSOS delivery with partner test environments |
| 67 | Films, playback tickets and position tracking | Validate DRM, content rights, purchases, refunds and PMS reconciliation before selling movies |
| 68–76 | Scheduled TV announcements, repeating series, media galleries, property targeting and bulk content releases | Physical TV delivery, audited click-through attribution and private group albums with timed erasure need separate acceptance tests |
| 77–78 | Vendor contacts and invitation | No product control to implement |

## Firewall video comparison

| Approximate position | Implemented area | Remaining limits |
| --- | --- | --- |
| 00:57 | Interface, parent port, VLAN ID, service, subnet, DHCP, zone selection | Verify per-interface management protocol restrictions and VRF separation independently |
| 02:13 | Public address, WAN, source ranges, TCP/UDP translation, destination binding, blocked default and explicit service drop | FQDN-backed VIPs, dynamic VIP groups, hairpin and IPv6 behaviour need separate tests |
| 03:29 | Signature categories, custom signatures and security events under `cms/app/components/security` | Establish signed feed provenance, false-positive rates, encrypted traffic limits and inspection throughput |
| 05:23 | Interface and zone selection, concrete allow/block previews, rule order, named address lists, Shared source lists on VIPs and one-to-one NAT, weekly UTC policies, time simulation and counters | Live zone references and unified VIP object references remain gaps |
| 06:01 | Security rating, inspection settings, incidents and log export | Validate certificate lifecycle, per-rule inspection profiles, retention, tamper resistance and SIEM delivery |
| 07:00 | Line selection and traffic controls | Measure fairness, packet loss, CPU and throughput under traffic shaping, inspection and HA together |

## How the measurements work

- The Fleet query aggregates scoped hourly counters into the last 24 complete UTC hours and the preceding 168 hours. Timeouts are already included in unconfirmed counts. Recovered attempts belong to confirmed outcomes. Neither is counted twice. Missing reports and periods with zero outcomes stay distinct. Legacy data without timeout counters cannot establish a regression.
- A regression needs 20 recent outcomes, at least three incomplete outcomes, the hotel's baseline sample minimum, its minimum percentage-point change, at least 3 recent and 12 previous hours of data and non-overlapping 95% Wilson intervals. These heuristics prioritise investigation. They cannot establish causality. Other flags use hotel failure, timeout and slowness thresholds. App launches get their own timeout threshold because guests can stop after pairing.
- The controller compares complete seven-day periods for casting apps and TV/radio channels. A review requires at least 20 starts over three active days in each period and a drop of half or more from at least five minutes per start. IPTV viewing uses complete five-minute intervals. Programme mix, short visits and reporting gaps can all change this measure.
- No new guest identifier, guest-level tracking script, physical remediation, packet inspection service or background polling daemon is required. See [gateway limits](SECURITY_GATEWAY.md#limits) before assessing suitability for a site.

## Release gates

Keep rollout limited to testing until the property hardware matrix, isolation, checkout erasure, licensed integrations, throughput and HA under load have passed. Linux ruleset loading, simulated adapter responses and browser tests exercise specific paths. They provide no assurance of hardware throughput, vendor certification or product-wide feature parity.
