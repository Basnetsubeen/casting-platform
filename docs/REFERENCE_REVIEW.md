# Aurora guest reliability review

## What hotel staff can check

Start in [Fleet guest experience](http://localhost:3080/fleet#journeys). Choose **Outcome → Timed out**, open the hotel and check the room, deadline and next diagnostic step. Select **Auto-recovered** to see requests confirmed after a retry. The [hotel monitor](http://localhost:3000/system/monitor) explains dependencies. [Monitoring](MONITORING.md#missing-confirmations) describes thresholds, evidence, rollout and limits.

The investigation used nine sampled frames from each of thirteen local screen recordings. Times are approximate. Audio, unobserved screens and vendor infrastructure were outside the review. No recordings or property identifiers are included. These observations describe interface patterns. They do not prove performance or security.

| Reference and approximate time | Observed workflow | Aurora coverage and change |
|---|---|---|
| fortigate 00:33–00:46, mx 00:01–00:08 | Interface inventory, editing, ports and DHCP | [Gateway](GATEWAY_COMPARISON.md) handles interface assignment, DHCP, WAN selection and policies. Fleet now distinguishes stale checks, routing errors, no active route and out-of-limit lines. |
| meraki-mx-for-reference 00:33 and 03:06, unifi 00:10–00:31, winbox-mikrotik 00:19–00:29 | Fault summaries, history, topology and device lists | [Device monitoring](DEVICE_STATUS.md) and [gateway diagnostics](../backend/src/fleet/diagnose.ts) provide the supporting evidence. New threat-rule warnings consider both central and local policy. |
| network-feature 00:14, new-11-reference 00:16, 02:25 and 04:01, platform-for-reference 03:28, reiver-gateway 00:10 | Gateway configuration, management views, services, activity charts and DHCP settings | [Guest Wi-Fi](../backend/src/wifi-reconcile.ts) reloads grants before retry. Replaced, blocked and displaced guest sessions cannot receive credit for another device's access. |
| casting 03:15, backend-analytics 00:26 and 01:19 | Branded QR preview, usage breakdown and device inventory | [Pairing](../backend/src/cast-pairing.ts) is measured separately from discovery and optional launch. The client can recheck discovery using its existing session, without pairing again. |
| iptv-headend 00:31–00:38, iptv 00:19 and 02:11 | RF inputs, service lists, output mapping and status indicators | [Headend](../headend-service/src/engine.ts) monitors inputs. [TV player](../tv-landing/src/tuner/hls.ts) also checks whether playback begins. A stalled decoder gets a bounded refresh. Switching channels cancels pending observations when the cancellation arrives. |

## Public product comparison

The sources below are vendor descriptions. No vendor received a test score.

* [Eleven](https://www.elevensoftware.com/platform) describes multi-property Wi-Fi management and property system integrations. [Nomadix](https://nomadix.com/hotel-internet/) describes branded guest enrollment. Aurora's [hotel publishing and administration](FLEET.md) should be evaluated by whether guests on each network can authenticate and actually use the purchased service.
* [Fortinet](https://docs.fortinet.com/document/fortigate/latest/administration-guide/943037/monitoring-performance-sla) uses latency, loss and jitter for link monitoring. [Cisco Meraki](https://documentation.meraki.com/SASE_and_SD-WAN/MX/Design_and_Configure/Configuration_Guides/Firewall_and_Traffic_Shaping/SD-WAN_and_Traffic_Shaping) documents ongoing checks to custom destinations. Aurora already samples line quality. A new fleet check suppresses incomplete or stale line summaries. This does not alter forwarding policy.
* [Fortinet's update documentation](https://docs.fortinet.com/document/fortigate/7.2.6/administration-guide/655726/scheduled-updates) describes scheduled inspection definition updates. Aurora's inspector retries daily updates. The new local and fleet checks flag missing rules and invalid or stale refresh times. The 48-hour limit is an Aurora default.
* [Nonius Cast](https://noniussolutions.com/2020/03/11/nonius-cast-frictionless-and-compatible-with-any-wi-fi-infrastructure-and-any-tv-system/) describes room casting, usage and alarms. [Nonius TV](https://noniussolutions.com/en-us/tv-packages/) describes channel management, device management, analytics and interactive services. Aurora now highlights when a healthy service has a missing guest confirmation.

## How to qualify the next release

1. **Physical room isolation and checkout.** Use the commissioned broker and two rooms. Verify that each phone sees only the assigned receiver, that a guest leaving the room cannot discover it again after checkout, and that the TV and receiver clear the previous stay. Test Cast and AirPlay separately. Optional receiver launches are weak evidence in isolation.
2. **Guest internet from each actual network.** Compare sign-in acceptance with an independent DHCP, DNS and HTTPS probe on each guest VLAN and AP. Record an isolated portal failure, a DPI policy mismatch and an upstream outage separately. Require independent recovery evidence before closing a network incident.
3. **TV output verification.** Cut a primary feed with the backup live, then introduce a downstream decoder stall with both feeds live. Record time to first audio and moving picture on each target TV type. A start receipt is client evidence and cannot prove what appeared on the physical panel.
4. **Security coverage.** Verify the effective rule set on the engine after reload and compare it with the approved version. Test a failed download and an appliance clock fault in a staging network. Keep rule age separate from malware detections and do not isolate guests on a stale-rule warning.
5. **Rollout.** Stage one property, compare guest timeouts and confirmed outcomes with a comparable group, and hold expansion if evidence goes stale. Run the signed OS upgrade and rollback suite before designating a release for hotel equipment.

## Local evidence

A disposable PostgreSQL fixture exercised 2,000 hotels, 40,000 service checks and 96,000 hourly rows. In one local run the guest comparison took 33 ms, history took 44 ms and service quality took 54 ms. Those are in-process request timings, not multi-region latency or a concurrency guarantee.

The Linux headend test used generated multicast on two private interfaces. It exercised service discovery, programme data, channel continuity, feed loss and restart. The browser test matched a local TV playback receipt to the hotel monitor. A separate MFA-enabled fleet used generated timeouts and confirmed retries for two test properties. No external staff email was sent.

The fleet API compiler exited with status 137 during simultaneous startup. The new Docker targets compile the fleet API and console when building their images. Both HTTP endpoints were ready after four seconds and five seconds in two consecutive local recreations. The disposable database stayed running between tests.

## Aurora 1.4.0 acceptance criteria

These changes follow the workflows sampled above. The sources below describe product capabilities and APIs. They provide comparison points, without establishing comparative performance.

| Workflow | What the operator should expect | Remaining field check |
| --- | --- | --- |
| Inspection status on the security dashboard | [Suricata live reload](https://docs.suricata.io/en/latest/rule-management/rule-reload.html) allows rule changes without stopping packet processing. Aurora now checks the running engine after a change, retries a missed confirmation once and surfaces rejected rules separately. | Compare production traffic counters and campaign-specific rule coverage with the approved policy. A changed reload time alone cannot attest to every rule. |
| Link health and gateway inventory | [Fortinet performance SLA](https://docs.fortinet.com/document/fortigate/latest/administration-guide/943037/monitoring-performance-sla) uses measured path health. Aurora also compares the active default route against the expected interfaces, gateways and traffic weights. | Check independent carrier incidents and real application continuity. Changing public IP can interrupt a transport session. |
| Pairing and checkout | [Nonius Interactive TV](https://noniussolutions.com/en-us/interactive-tv/) describes guest casting and checkout cleanup. Aurora's updated web client acknowledges the actual room mapping returned to the phone. A mismatched receiver or expired stay cannot complete that check. | Test receiver discovery, playback and teardown on Cast and AirPlay hardware. A client receipt is diagnostic evidence only. |
| Headend and TV status | The TV player uses [video frame callbacks](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) where supported. A measured HLS TV tune needs both playback and a frame submitted to the compositor. | Test black frames, panel output and audible radio on representative televisions. A decoded black frame can still satisfy the callback. |

For a mixed-version estate, upgrade Fleet before sites, then refresh the guest pairing and TV web apps. Older Fleet servers receive compatible rule statuses. Older pairing clients retain proxy-level confirmation. Radio and older HLS players continue to use the playback event. Compare like clients when investigating score changes after rollout.

## Follow-up checks after 1.4.2

The follow-up used selected frames from the same local recordings. The timings below identify the workflow that prompted each check. The tests exercise Aurora only.

| Reference | Gap addressed in Aurora | How to verify |
| --- | --- | --- |
| meraki-mx-for-reference 03:06 and [Meraki threat protection](https://documentation.meraki.com/SASE_and_SD-WAN/MX/Operate_and_Maintain/Content_Filtering_and_Threat_Protection/Threat_Protection) | A running inspector can have too few signatures loaded. | Two consecutive short reports raise a count warning locally and in Fleet. A complete report before the next check cancels the pending reload. A persistent shortfall allows one reload per incident. The approved threat count is a minimum because the engine also includes helper signatures. Matching totals cannot prove every signature is present. |
| fortigate 00:42 and [Fortinet link monitoring](https://docs.fortinet.com/document/fortigate/latest/administration-guide/943037/monitoring-performance-sla) | Responsive links can still have incorrect traffic steering. | Change the lookup table of a managed rule without changing the number of rules. Check gateway history for **WAN routing repaired**. The monitor compares priority, source, mark, mask and table. The reserved IPv4 priorities are 12300, 12311–12316 and 12321–12326 under protocol 196. |
| casting 03:15, backend-analytics 01:19 and [Nonius Interactive TV](https://noniussolutions.com/en-us/interactive-tv/) | Guests need a way to withdraw room discovery access during a stay. | On an enrolled, occupied room TV, open **Reset casting**. Cancel leaves access unchanged. Confirm expires the displayed code and ends this room’s active Aurora sessions in one audited transaction. A new code is fetched. A delayed confirmation for an old code is rejected. Stop existing media in the streaming app. Verify receiver behaviour separately with the approved broker. |
| iptv-headend 00:34, iptv 02:11 and [MediaLive input loss](https://docs.aws.amazon.com/medialive/latest/ug/feature-input-loss.html) | A healthy input can still leave a guest watching a stuck player. | A compatible TV checks [frame presentation](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) after startup with or without analytics. Ten consecutive active samples without a callback trigger bounded recovery. Radio, hidden tabs and intentional pauses are exempt from the picture check. A delivered frame can still be black or repeat the previous image. Headend monitoring remains necessary. |

Upgrade Fleet first for detailed count warnings. Older hubs that support inspection reports receive the reload warning until upgraded. Roll out the API before the TV client so that unmeasured streams include channel type and eligible televisions receive the reset capability.

### Local evidence

* The PostgreSQL tests covered simultaneous reset requests and a second room. The Chrome test used an enrolled TV in room 201 opened with room 999 in the URL. Cancel and confirm produced one successful audit event in total. Room 999 received no room-data request. Separate app tests covered casting, home and meeting views with room 101.
* Chrome played a generated HLS test pattern while the harness suppressed a presentation callback. Playback time and decoder counters continued. The player requested one replacement ticket about 12 seconds after playback began, then received fresh frames without emitting a second start. A static playlist with no new segment stayed on hold during the observation. This test simulated callback loss on a moving live playlist, without a physical TV or headend.
* The [Linux routing fixture](../network-config-service/test/steering-drift.mjs) used two dummy interfaces and supplied probe readings. It exercised wrong-table and duplicate repairs, WAN loss and recovery, and removal of the WAN plan. Built-in rules, a foreign rule sharing a priority and another sharing a protocol survived. The tested iproute2 returned unrelated rows for a protocol-filtered listing, so the service checks ownership explicitly.

To repeat the routing test, build network-config-service with npm ci and npm run build. Use an offline disposable Docker container with Node, iproute2 and dummy link support. From network-config-service, use the local appliance image and mount only the compiled service, package metadata, Zod and the fixture.

```sh
docker run --rm --pull never --network none --read-only --cap-drop ALL --cap-add NET_ADMIN \
  -e AURORA_ROUTING_FIXTURE=isolated \
  -v "$PWD/dist:/fixture/dist:ro" -v "$PWD/package.json:/fixture/package.json:ro" \
  -v "$PWD/node_modules/zod:/fixture/node_modules/zod:ro" \
  -v "$PWD/test/steering-drift.mjs:/fixture/test/steering-drift.mjs:ro" \
  --entrypoint node casting-appliance-local:dev /fixture/test/steering-drift.mjs
```

## Checkout and automatic responses

### What changes between guests

Apply the [room turnover migration](../backend/prisma/migrations/20270102100000_room_turnover/migration.sql) first. Deploy the regenerated backend and device manager with the updated TV app and management console. Older TV builds do not send reset confirmations, so stage the rollout before enabling staff notifications. Enrol each room TV, connect PMS checkout or use front desk checkout, and enable stop on checkout for managed Cast receivers. Validate two consecutive stays in one room and keep a second occupied room as a control.

* On a stay change the database terminates the old cast and expires its pairing code. Checkout drops room-bound IPTV tickets. Enrolled live and catch-up playback checks the room, TV and stay on subsequent requests. Room-code phone playback checks for revoked access. The next stay needs its own PIN unlock.
* The enrolled TV polls every 20 seconds and refreshes on reconnect or return to the foreground. A changed stay remounts the screen, stops the player, clears the audio selection and PIN grant, and returns to the room welcome. The vacant guest screen hides the name and pairing code. The hotel keeps its TV enrolment, configuration and audit history.
* A known Cast session can receive up to three stop attempts within ten minutes. **Checkout stop pending** means the receiver has yet to confirm. A changed device, address, room, app or session cancels the retry. The manager saves pending stops before acknowledging them. After a restart it compares a fingerprint with a fresh receiver status. Once the retry window closes it stops sending commands and keeps the warning until it sees idle playback or a different session. A checkout that never reached the manager still needs a manual check.
* Do a physical acceptance test for each receiver and TV model. A running enrolled TV hides private content after 60 seconds without a valid room refresh. A frozen player or suspended browser can retain its last picture. After the server rejects its enrolment, a TV must be paired again before it can show guest details. Legacy screens without room enrolment, third-party app accounts, AirPlay receiver state and access independent of a room code need separate verification.

### Confirm checkout before the next arrival

The product comparison covered [SONIFI automatic disconnection and monitoring](https://www.sonifi.com/streaming/), [Nonius pairing and alarms](https://noniussolutions.com/2020/03/11/nonius-cast-frictionless-and-compatible-with-any-wi-fi-infrastructure-and-any-tv-system/), [Eleven central Wi-Fi management](https://www.elevensoftware.com/platform) and [LG credential clearing on compatible TVs](https://www.lg.com/au/about-lg/press-and-media/lg-expands-hospitality-technology-portfolio-with-pro-centric-hub/). These are published capabilities. Aurora can verify what its own app reports. Verification of native app logout requires an integration with the TV vendor.

1. Open **Casting → Quality and tests → TV checkout confirmations**. Search by room. The default list includes outstanding screens. **Include confirmed** adds the latest confirmation per screen within 24 hours. A receipt confirms the app reset only. Check the receiver status separately.
2. A lost receipt is retried at the next room refresh. A late receipt cannot clear another screen or a newer reset. A new arrival retains any outstanding reset. After two minutes the monitor flags a warning. It escalates to critical for an occupied room and clears through the normal alert checks. Fleet receives aggregate service status. Room labels and confirmation tokens stay local.
3. If overdue, check power, connectivity and app version. Inspect the welcome screen and receiver before handing over the room. If the property system missed checkout, correct the stay there first.
4. Stay changes revoke room Wi-Fi credentials in the same database transaction. A delayed room login cannot obtain the next guest’s access. The gateway receives refreshed keys and allowlists through the reconciler. Physical disconnection depends on the gateway and access points accepting the updates.

### How to use the controls

* **Security** supports an earlier containment decision when blocking and automatic isolation are enabled. Two different high-confidence outbound signatures must link command and control to critical exfiltration or impact within ten minutes on the same network, MAC and IP. Exceptions and isolation limits still apply. Review pending enforcement, containment, release and expiry in the console. The service retries a failed firewall apply after a 30-second delay.
* **WAN steering** projects delay from three consecutive groups of eight probes. A prediction must cross the configured latency limit (200 ms by default) and a comparable healthy alternative must win three consecutive checks. The forecast affects new connections on best-line policies. Explicit pins and default routes retain their policy.
* **Casting quality** lists empty rooms with repeated drops, a drop with weak Wi-Fi, or a stalled test with slow responses under **Check before arrival**. Enable proactive testing within hotel-approved hours. A clip may wake the TV. Pending checkout, active casts, occupied rooms and meeting rooms are excluded. Rechecks run at most once daily per receiver.
* **IPTV recovery** now requests a second frame callback to check a suspected stall. When the clock advances, five missed one-second checks can start recovery. Ordinary buffering keeps the longer threshold. In the local Chrome test the replacement request moved from about 12 to 7 seconds after playback began, including initial healthy playback. This measures detection and retry initiation under simulated callback loss. Actual picture restoration also depends on the feed and player.

### Local checkout evidence

PostgreSQL tests covered two stays, termination of the original cast, expiry of its code, rejection of old IPTV access and a fresh PIN unlock. A Chrome fixture used live room and casting endpoints with a sample TV home and greeting. It confirmed that the welcome changed, the old audio preference disappeared and enrolment survived. Simulated receivers confirmed that reconnecting to the old session stops it while a different session in the same app continues.

The follow-up migration tests covered two rooms and three screens, replayed confirmations, direct reservation replacement, expired login attempts and a new guest signing in. A simulated gateway delayed its old key list until checkout. The final list excluded the old key. Receiver tests restarted the manager with three pending stops. The Chrome fixture dropped the first reset receipt and verified the retry in PostgreSQL. A separate console fixture checked the room filter, pagination and confirmation toggle with synthetic data.
