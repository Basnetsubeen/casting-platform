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
