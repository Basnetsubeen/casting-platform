# Guest service quality and appliance readiness

## Where to look

- [Fleet → Service quality](http://localhost:3080/fleet#quality) shows up to 25 hotels per page across the operator's authorized scope. Search by hotel name, ID, brand or region. Select a workflow to rank affected hotels first and then by its failure count. Choose a hotel name for the existing checks and action history.
- [Property → Operations → Service monitor](http://localhost:3000/management?section=monitor) shows the same outcomes for one property with its local alerts. Requires system viewing permission.
- **Compare OS releases** groups the selected workflow across current search matches with known versions, before status and release filters. Each version has separate live and simulated groups. Select one to inspect those hotels. The comparison shows the 25 largest groups. This is observational. Comparing similar hotels and traffic levels helps distinguish software changes from differing hardware and network conditions.
- In a mixed fleet, use **Live only** before reporting operational performance. Simulations participate in the default combined rates. A missing sample never contributes a zero or a passing score.

## What each measure establishes

| Measure | Counted event | Follow-up |
|---|---|---|
| Wi-Fi sign-in | Portal session request | Verify gateway reconciliation and actual internet access |
| Cast pairing | Guest pairing API response after proxy registration | Verify discovery, room isolation, playback and checkout with the receiver broker |
| Stream requests | HLS watch API responses | Compare with player starts and check conversion capacity |
| Player starts | Accepted started and unavailable events from guest players | Inspect the channel and alternate inputs. A player can submit more than one report. Intermediate source errors and fallback notices are excluded |
| iPad actions | Room tablet action responses | Verify physical room state and staff fulfillment |
| TV actions | TV room action responses | Check the room's stay and request settings |

Rates are weighted by reported events. A refused request contributes to the denominator and appears separately from a service failure. API responses in 2xx count as accepted, 5xx as failed and other statuses as refused. The slow count overlaps these outcomes and starts at two seconds of backend response time. It excludes playback reports. Requests lost before reaching the API are invisible. Counts do not measure unique guests, complete sessions, internet reachability, actual picture quality or contractual uptime.

Each property process holds 30 one-minute buckets in memory. The current period includes the partial minute and 14 preceding buckets. The previous 15 are shown after a 30-minute warm-up. Restarting starts a new window. Fleet refresh replaces the snapshot. The hub rejects stale quality readings for display and excludes disconnected and revoked properties from rates. The quality payload contains counts, observation time, warm-up and fixed host fields only. No room IDs, stream addresses, user agents, MAC addresses, codes or guest identities are collected by this meter.

## Alerts and deployment

A workflow needs at least ten observations. Failure rates of 10% or more or slow responses of 25% or more trigger review. A refused credential alone cannot page staff. Less than 10% available disk or memory warns, below 5% is critical. The property alert engine requires two independent readings to open or clear. Missing data and low volume suspend evaluation. Existing notification settings apply. These observations never authorize repairs, change access or trigger updates. The fleet view highlights a pending boot independently.

Deploy the hub and dashboard first, then property services. The hub negotiates the optional report via `x-fleet-quality`. This uses existing JSON storage and requires no new database migration. The OS monitor reads the release from `/etc/casting-release`, the active RAUC slot, boot confirmation marker, uptime, available memory and free blocks on the monitor state filesystem (shared appliance storage in A/B installations). Distribute the updated monitor in the next signed OS image. Older appliances lack these fields. Keep those readings unknown. Test free-space pressure and an unconfirmed boot in an isolated appliance before rollout.

## Market comparison and remaining tests

Reviewed December 2026 against published vendor capabilities. This is a capability comparison. Vendor scale and reliability claims were not independently benchmarked.

| Area | Benchmark | Current gap and next acceptance test |
|---|---|---|
| Wi-Fi and identity | [ElevenOS](https://www.elevensoftware.com/) describes portfolio Wi-Fi, loyalty and group access. [Nonius](https://noniussolutions.com/en-uk/guest-wifi/) describes private guest networks and integration with TV and casting. | Portal plans and sign-in outcomes are visible. Verify a managed guest network across access points with two simultaneous stays. Scope loyalty integration to explicit guest consent. |
| Casting | [Nonius Cast](https://noniussolutions.com/it/2023/01/19/track-streaming-services-usage-with-the-new-nonius-cast-cloud-managed-solution/) describes streaming usage analytics. | The proxy can confirm registration. Gate a pilot on actual Cast and AirPlay discovery, receiver cleanup and negative cross-room tests. Collect aggregate receiver start and stop receipts with no viewing histories. |
| IPTV, signage and TV landing | [Samsung LYNK Cloud](https://www.samsung.com/us/business/solutions/industries/hospitality/lynk-cloud/) supports multi-property TV monitoring and channel map and guide changes. | Validate live playback on real LG, Samsung and Android hardware. Require a rendered content revision from each screen after publication and measure time to first frame and failover interruption. |
| Gateway and OS | [Nomadix gateway documentation](https://nomadix.com/wp-content/uploads/library/latest-documentation/eg6000/User-Guide_8.15.pdf#page=37) describes a secondary gateway taking over when the primary fails. | The [virtual appliance supervisor](SITE_CONTINUITY.md) supports cold takeover. A/B recovery alone still depends on one appliance. Before enabling takeover, isolate two nodes and verify peer ownership, lease continuity, firewall state, active Wi-Fi sessions and split-brain prevention under link and power loss. |
| PMS, iPads and room services | Existing FIAS and OHIP adapters, stay revocation and managed tablet shell | Replay duplicate, delayed and out-of-order room moves with a real PMS test tenant. Verify device lock, guest data cleanup and independent hardware acknowledgements. |
| Fleet, media and backups | Existing publishing receipts, undo, incident response and restore tests | Require a small canary group before broad rollout. Stop expansion on regression, stale reports or unconfirmed boots. Test signed releases and a restore with isolated hotel data, then verify tenant separation and guest retention policy. |

## Evidence and launch sequence

1. **Before a guest trial**, check room boundaries. [Pairing](../backend/src/cast-pairing.ts) rechecks the stay and receiver after proxy registration. [The proxy](../casting-proxy/src/app.ts) still requires an approved room-aware broker and network integration for the real receiver path. Record receiver-side cleanup evidence before reusing a room. The [iPad deployment instructions](../ipad/README.md) require managed devices and a separate trusted guest origin.
2. **Before unattended operation**, test loss of hardware separately from loss of a process. [Network changes](../network-config-service/src/apply.ts) and [signed slot recovery](../os-image/ab/README.md) protect a single node. For a redundant pair, first prove that a peer cut cannot leave both nodes issuing leases. Verify handback and recovery of queued PMS events after a power cut. The [PMS adapters](../pms-service/src/index.ts) support FIAS and OHIP. Validate both with the target PMS version.
3. **Before a broad publication**, compare the [hotel action receipts](../backend/src/fleet/execute.ts) with what guests actually see. [TV playback reports](../tv-landing/src/views/IptvView.tsx) exclude preview tuners. Use real receiver models and a real headend to verify displayed playlist revisions, guide content and audio continuity. Test [media usage](../backend/src/media/usage.ts) during rollback so assets referenced by a previous release stay available.
4. **Before fleet expansion**, stage groups across brands and regions. Track failures, missing reporters, active OS slots, backup freshness and capacity with a stop decision between groups. The current comparison does not initiate an update or enforce this gate.

Local verification covered the service meter, synthetic host samples, alert transitions, role scoping, release grouping, simulated hotel reporters and browser workflows. The synthetic 2,000-property summary query exercises a single read under test conditions. It does not certify concurrent traffic, fault storms or hardware capacity.

### Local verification on 18 December 2026

- The backend suite passed 647 checks against isolated databases. The final synthetic service quality request returned 25 hotels plus summary data across 2,000 properties in 279 ms on the development machine.
- The TV landing, casting proxy, device manager, network configuration, signal probe, portal and PMS suites passed. FFmpeg generated loopback streams for TV source loss, a frozen worker, radio startup on backup and MPEG-2 and HEVC conversion.
- 58 OS tests passed using local fixtures and a temporary HTTPS receiver. These checks cover monitoring, recovery logic, backup checks, startup and rollback evidence. They do not replace a signed image boot test.
- Browser checks covered both localhost dashboards, responsive width at 390 pixels, search, OS release groups, service metrics, hotel links, low capacity and simulation exclusion. The two simulated properties are Test Hotel Perth and Test Hotel Sydney. The local management console counts its own requests separately.
