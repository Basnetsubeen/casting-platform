# Aurora enterprise review · 22 December 2026

**Release recommendation**  Keep this build in local validation. Before inviting hotel guests, demonstrate receiver cleanup with two physical rooms and confirm that a newly published screen is actually showing on each target TV. The gateway can switch upstream paths independently of the 30-second staff monitor. A passing service check alone cannot prove what a guest can see or hear.

The [guest reliability follow-up](REFERENCE_REVIEW.md) covers thirteen reference recordings, the local test results and the remaining checks on hotel equipment.

The comparison uses public product documentation and Aurora's tracked code. It assesses specific capabilities. Vendor uptime, size and latency were not independently tested. The [previous walkthrough notes](PRODUCT_REVIEW.md) cover the supplied ElevenOS reference recording, including branded portals, hierarchy, network policies and reports.

## What the local hotel reported

In the same synthetic hotel, the [gateway selection logic](../network-config-service/src/uplinks.ts) received controlled probe results. Route writes were stubbed. The real property collector read loopback HTTP responses and sent the resulting service states through the [fleet scoring function](../backend/src/fleet/health.ts). Only the test condition changed. The fixture starts at 91 because four of seven services have no observation. Production scores depend on inventory and incident history.

| Observation | Previous | Updated | Score before → after |
|---|---|---|---|
| Active primary and healthy standby | Online | Online | 91 → 91 |
| Primary probe failed, backup active | Online | Degraded | 91 → 83 |
| Both probes failed, Ethernet carrier present | Online | Failed | 91 → 66 |
| Last WAN sample two minutes old | Online | Unverified | 91 → 89 |
| All reported HLS streams failed | Degraded | Failed | 83 → 66 |
| Ten discovery authorisation errors with a responsive proxy | Online | Degraded | 91 → 83 |

The score is an operator aid. Always inspect failed and unverified services alongside it. A high score with missing evidence cannot authorize an update. See [operator guidance](MONITORING.md) and [regression cases](../backend/test/service-health.test.ts).

## Compare by capability

| Area | Published reference | Aurora evidence | Next acceptance test |
|---|---|---|---|
| Room casting | [SONIFI](https://www.sonifi.com/streaming/) describes checkout disconnection. [Nonius](https://noniussolutions.com/chromecast-hotel/) describes usage analytics and monitoring. | [Room-bound discovery](../backend/test/cast-http.integration.ts) passed with two rooms and a proxy restart. The proxy rechecks its database authorisation. An active TV session is a separate boundary. | Start Cast and AirPlay in adjacent rooms, check out one stay, verify receiver-side stop and credential removal, and ensure the second room continues. Block the next pairing until cleanup is confirmed. |
| TV and radio | [AWS MediaLive](https://docs.aws.amazon.com/medialive/latest/ug/automatic-input-failover.html) distinguishes signal loss, black video and audio silence. | [Linux playback tests](../iptv-hls/test/linux.test.ts) exercised live failover, frozen worker recovery, radio backup and isolation of groups sharing a port. The monitor distinguishes partial failure from failure of all reported streams. | On a licensed test feed, compare the last decoded frame or audio sample with the first from backup. Record p50 and p95 gaps for TV and radio separately. Include intentional silence and fades to black. |
| TV home and publishing | [Samsung LYNK Cloud](https://www.samsung.com/uk/business/display-solutions/lynk-cloud/) covers remote TV management, channel maps and guide changes. | [Bulk jobs](../backend/src/fleet/batches.ts) manage property changes. Guest services and media now share a [TV frame](../tv-landing/src/components/TileFrame.tsx) independent of the list views. | [Screen confirmation](TV_DELIVERY.md) now holds staged expansion. The two-screen Chrome test covers disconnection and rollback. Repeat on physical TVs and measure a full hotel rollout. |
| Gateway | [Cisco Meraki](https://documentation.meraki.com/SASE_and_SD-WAN/MX/Integrations/MI_-_Meraki_Insight/User_Guides/MI_WAN_Health_Overview) separates uplink failure from performance loss. | The [gateway monitor](../backend/src/alerts/gateway.ts) reads the routing service's existing observations. A single unmonitored WAN only reports link state. A failed target may indicate a target fault. | Disable one probe destination while ordinary internet traffic still works. Compare multiple independent destinations before changing automatic routing policy. Check that neither provider can mask the other's failed probe. |
| Guest Wi-Fi | [ElevenOS](https://www.elevensoftware.com/hospitality/it-teams) describes access-point health and connected-device diagnostics. [Nomadix](https://nomadix.com/nomadix-hotel-portal/) describes multi-property reporting and sign-in plans. | [Portal publishing](../backend/src/fleet/wireless.ts), guest policies and [Wi-Fi session accounting](../backend/test/wifi-store.test.ts) cover separate parts of the guest journey. | Correlate sign-in, DHCP, DNS and AP association in one limited-retention diagnostic record. Roam between two APs during a WAN outage and check access and counters. Test two guest networks with distinct portal policies. |
| iPads and PMS | [Apple App Lock](https://support.apple.com/guide/deployment/app-lock-payload-settings-dep80a981/1/web/1.0) documents single-app enforcement on managed devices. | [Room iPad kit](../ipad/README.md), device actions and PMS adapters are present. Local adapter tests used fixtures. | Reboot a supervised iPad, replay a late room move and check out during an alarm. Confirm the old alarm, messages and room permissions disappear, and verify physical device acknowledgements. |
| OS and fleet | [Mender](https://docs.mender.io/overview/deployment) supports phased deployment to groups of devices. | [Fleet quality](../backend/src/fleet/quality.ts) groups releases and separates simulations. [OS tests](../os-image/tests) exercise recovery helpers and signing. [Prior failover trials](SITE_CONTINUITY.md) used virtual machines on one host. | Roll out to a small representative group first. Stop on missing reports, unconfirmed boots or worsening guest outcomes. Verify the previous slot, leases, sessions and data after rollback. Test exclusive storage ownership and fencing on independent hosts. |

## Local verification and limits

- Ran the [database-backed checks](../.github/backend-test.sh) against disposable PostgreSQL 16 databases. Applying migrations installs the checkout triggers. Schema-only setup omitted those triggers and failed the checkout test. CI now covers two-room HTTP discovery, concurrent launch counters and delayed Wi-Fi session replacement.
- The [fleet size test](../backend/test/fleet-health-scale.test.ts) used 2,000 synthetic properties with 38,000 service observations. Ten consecutive in-process summary calls returned 25-row pages below 20,000 characters. These timings exclude real network latency and concurrent operators.
- Built the appliance CMS and TV frontend locally. Vite warns about the HLS and PDF chunks. Both libraries already load on demand. Test first use on low-memory TVs before introducing further splitting.
- The OS catalogue check now verifies startup dependencies and CPU shares independently. Linux and macOS ran the same 107 fixture tests. The Node signature test used throwaway keys. This review included no new signed image, VM reboot, hardware commissioning, production changes or hosted CI run.

### Results for this snapshot

| Local suite | Passed |
|---|---:|
| Backend, including property, fleet, guest journeys and PostgreSQL | 702 |
| Separate two-room HTTP integration and casting proxy | 4 |
| IPTV HLS on Linux and signal probe | 117 |
| Gateway and guest portal | 148 |
| Property management interfaces and device manager | 73 |
| Guest TV frontend | 200 |
| OS Python fixtures and release signature | 108 |
| **Total, counting each test once** | **1,352** |

Prometheus rule fixtures passed separately. Fleet summary requests took 136–177 ms with a median of 137 ms across ten serial requests. The quality query took 261 ms in that run. Repeat under concurrent load on deployment hardware before setting a service target.

The follow-up Archify scan covered 330 TypeScript and JavaScript files in a source snapshot. Preparation took 2.74 seconds. The reverse dependency from guest services into the TV views is gone. Three package-level cycles remain in the backend, device manager and gateway. Review shared contracts before moving code. A folder-level cycle alone does not show a runtime failure.
