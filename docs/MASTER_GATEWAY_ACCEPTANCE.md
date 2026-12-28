# Master gateway acceptance record

28 December 2026 · Local engineering evaluation · Branch `adaptive-bfd`

**Decision — supervised pilot alongside existing providers.** Keep a working fallback for each property. This run closed specific availability gaps. A worldwide equipment replacement still needs hardware, security, interoperability and sustained load evidence.

## What changed for operators

* [Firewall policies](http://localhost:3000/security/policies) reads the kernel connection count and limit every ten seconds while visible. Expand the reading for guidance. Gateway monitoring warns staff at 80% and calls out risk to new sessions at 95%. A read failure produces an unavailable reading. The local simulator explicitly identifies itself. An existing WAN outage keeps priority.
* Dedicated appliances opt into startup sizing via `AURORA_SIZE_CONNTRACK=1` in the gateway service. The calculation runs once after applying the startup rules. The revised calculation keeps higher limits and caps increases at the smallest of twice the verified kernel bucket count, 262,144 entries, total KiB / 16 and available KiB / 8. See the [updated peak drill](HA_PEAK.md) for sizing. One KiB per flow is a planning assumption. Measure memory on target kernels. Sites with a custom ceiling should use a systemd override setting the variable to 0 before starting. This feature never flushes connections. Disabling it leaves the current kernel limit in effect until a site setting or reboot changes it.
* [WAN links](http://localhost:3000/network/lines) can withdraw a silent upstream even during the gateway's own speed test. The gateway applies changes to traffic classification chains in one nftables transaction and retries a failed batch. Routes and packet marks are separate kernel operations.
* [Casting](http://localhost:3000/casting/live) checks receiver state after a missing checkout reply. A scheduled retry requests a fresh session snapshot before another stop. Randomised reconnect delays reduce simultaneous retries. Discovery uses fresh connections on path loss and honours checkout, expiration and denials. It never falls back to a previous successful authorization.
* [IPTV lineup](http://localhost:3000/iptv/channels) shows active two-feed HLS protection separately from source checks. Expand a row to see switches and replacement worker starts since tuning. Select **Standby not ready** to investigate, or enable **Refresh every 10 seconds**. A missed read flags stale data. Background reloads pause during channel editing and review. A single feed or cold fallback does not receive a warm-standby badge.
* After a failed feed, the worker waits for the old process and private files to be gone before rebuilding redundancy. Restart delays back off to two minutes. A healthy feed continues serving the same public playlist. Live switching requires advancing segments. Conversion jobs and standby slots remain separately limited.

## Measurements and limits

The router fixture used private virtual links, an ARM64 Debian gateway with two virtual CPUs and 768 MiB, and two local peers. No home lab equipment, external receivers or signed Aurora image were used. The wireless client was represented by a network namespace. The traffic fixture runs on the same VM as the forwarding kernel, so host scheduling and application overhead affect results.

| Test | Observed result | Interpretation |
|---|---|---|
| Stateful firewall and source NAT | 49 guest segments, 128 deny policies. Generated rules shrank from 189,883 to 75,017 bytes. Before, three six-second received UDP rates were 357, 348 and 345 Mbps. After, they were 4,545, 4,679 and 4,440 Mbps. | Median 13.1× improvement on one established flow with 1,200-byte payloads. These are unpaced bursts with loss at saturation. They do not establish rated throughput, deep inspection performance or lossless capacity. |
| Guest isolation | Both active guest segments reached their simulated upstream. Both cross-segment attempts, a wrong source prefix and the last explicit deny were blocked. Drop counters advanced. | The lab used a veth endpoint named for the second VLAN. Physical switch tagging and AP isolation still need separate validation. |
| Connection churn | Initial failure filled 6,144 of 6,144 tracked entries. Startup sizing selected 12,288. Two successive runs each completed 8,000 new HTTP/TCP connections from 64 addresses behind NAT. The 99th percentile was 28 ms on both. | The server checked the translated source and echoed each unique request. The burst measures end-to-end request time, including the client and server. Each guest stayed under its connection limiter. |
| Sustained UDP | The first 60-second 240 Mbps run lost 0.0439%. An additional run after connection churn lost 0.1045%, missing the 0.1% goal. | Follow-up trials below distinguish local receive-queue drops from other losses. Neither original run collected that breakdown. |
| Dual WAN | The primary's carrier remained up but its upstream went silent during the speed-test hold. The alternate served a guest ping after six consecutive missed rounds in 2,179 ms including the ping. Actual link-down took one check. Three good rounds restored the primary. | Real Linux TCP probes, route changes and packet marks with two private upstream namespaces. The test exercised the hold flag. No ISP capacity test ran. |
| Repeated routing failover | Initial stress run timed out on casting discovery at cut eight. After the fix, two runs of ten cuts passed at 100% reported CPU with 65 ms delay, 35 ms jitter and 1% configured loss. Packet gaps ranged from 519 to 706 ms. Longest primary return was 5,546 ms with backup serving. | BGP over WireGuard with adaptive BFD. Both runs recovered nominal timers, raised one instability alert each and passed wrong-room and unauthorized guest checks. This was path failure, not physical appliance loss. |
| Guest continuity | 488 successful discovery checks, maximum 1,134 ms. 231 synthetic transport segments, 22 retries, zero modelled stalls and a low point of 694 ms remaining in the player buffer. | Real proxy against simulated authorization and a three-second playback buffer model. Actual Cast, AirPlay and TV firmware may behave differently. |
| Media recovery | In a two-CPU Linux container with FFmpeg, a second frozen worker switched in 1.80 s for TV and 1.40 s for radio. The localhost guest API separately decoded channels 1, 2, 3 and radio 10. TV 1 went primary → backup → primary on one ticket in 3.16 s and 1.70 s. | Synthetic multicast and audio tones. The decoder check distinguishes the two headends by audio frequency. Timings measure availability of a switched segment, not screen blackout duration. |

### Final instrumented run

The third burst completed all 8,000 connections from 64 guest addresses at 12,338 requests per second. Median request latency was 3 ms, p95 was 14 ms, p99 was 26 ms and the maximum was 48 ms.

We added Linux socket drop counters and let the test sender drain its last batch before closing. The final unpaced runs delivered 4,599, 4,810 and 4,482 Mbps. The receiving socket accounted for all 53,864, 97,376 and 45,519 missing datagrams respectively. Two more 60-second runs at 240 Mbps compared receive buffers on the disposable test endpoint.

| Linux reported receive buffer | Sent | Received | Socket drops | Other missing | Total loss |
|---|---:|---:|---:|---:|---:|
| 212,992 bytes (default) | 1,500,006 | 1,499,491 | 515 | 0 | 0.0343% |
| 4,194,304 bytes (2 MiB requested) | 1,500,016 | 1,500,016 | 0 | 0 | 0% |

Both final runs passed the 0.1% goal. This single buffered run cannot establish a lossless service guarantee. The buffer change was confined to the lab. Check receiver queues alongside forwarding counters before tuning a production gateway.

### Application checks

784 distinct tests passed across targeted suites covering gateway configuration (343), backend services (196), device management (89), casting proxy (9), IPTV probes (32) and HLS playback (115). The count excludes duplicate runs. Backend integration tests used a disposable PostgreSQL database. Chromium checks covered firewall capacity states, WAN and interface pages, casting and troubleshooting, IPTV standby filtering, refresh failure and recovery. Capacity readings were injected in the browser because the local simulator has no appliance counters.

## Repeating the checks

Prepare fresh disposable disks as described in [Live routing](LIVE_ROUTING.md). Rebuild the lab fixture with full Python 3 for the production sampler. Save each run's `edge.log` before the next run. The firewall mode raises a receive buffer ceiling only inside the disposable guest.

```text
bash network-config-service/lab/test.sh "$disk" firewall
bash network-config-service/lab/test.sh "$disk" wan
AURORA_LAB_SATURATE=1 AURORA_LAB_IMPAIR=1 bash network-config-service/lab/test.sh "$disk" adaptive
python3 deployment/iptv-local/check.py
```

The last command requires the isolated Compose headend and local FFmpeg tools. It temporarily pauses each test source for ten seconds. Use a fresh, empty PostgreSQL database called `fleet_scope_test` on 127.0.0.1 for the backend opt-in suites. Never point those tests at a hotel or a live controller.

## Before replacing equipment

1. Benchmark target ports with mixed packet sizes, independent traffic generators and all intended inspection, logging, VPN and QoS features enabled. Measure sustained loss, latency, connection setup rate and headroom at the contracted peak.
2. Power off one member of a physical HA pair at peak occupancy. Verify DHCP, guest access, established applications, casting and video through takeover and failback. The [two-appliance peak drill](HA_PEAK.md) supersedes the old 4,096-flow trial. Physical validation and coverage of additional WAN policies remain open.
3. Repeat checkout, room moves and receiver outages with licensed Cast and AirPlay hardware, hotel PMS and real headends. Verify isolation from adjacent occupied rooms and decoded output on every supported TV family.
4. Require independent security testing, signed release and rollback evidence, plus a representative multi-property pilot with agreed incident and support targets. Retain the previous providers until each gate has a named owner and measured acceptance result.
