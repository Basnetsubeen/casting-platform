# Dual-ISP continuity test

Two independent runs of the local two-VM test used the Controller gateway service, the portal service, the casting proxy and a separate WireGuard site tunnel. Each run used fresh keys and new VM disks. Both ISP routers performed NAT independently. The relay had its own egress, separate from both ISP addresses.

| Measurement | Run 1 | Run 2 |
| --- | ---: | ---: |
| Gateway CPU busy, rounded | 100% | 100% |
| Primary loss and return cycles | 4 | 4 |
| Secondary loss and return cycles | 1 | 1 |
| Original guest TCP sockets still transferring | 256/256 | 256/256 |
| Longest guest TCP delivery gap | 258 ms | 321 ms |
| Original TCP sockets inside the site VPN | 64/64 | 64/64 |
| Longest site VPN TCP delivery gap | 166 ms | 142 ms |
| UDP echo responses | 2,883/2,883 | 2,848/2,848 |
| Longest UDP delivery gap | 135 ms | 76 ms |
| Successful room discovery requests | 154 | 151 |
| Slowest discovery request | 65 ms | 57 ms |
| Validated one-second TV segments | 62 | 61 |
| TV retries and modeled buffer stalls | 0 | 0 |
| Continuous receiver download | 61 seconds | 60 seconds |
| Minimum modeled receiver buffer | 2,975 ms | 2,984 ms |

The worst guest TCP delivery gap decreased by 90.9% from the earlier 3,522 ms measurement. The tests include 100 ms of normal sender pacing. The earlier test used a provider-routed address, while these tests use independent NATs and add unequal delay and jitter. This is a comparison of observed gaps across two configurations. Real latency depends on each path, relay capacity and traffic mix.

The monitor took up to 1,382 ms to report a primary failure. Protected connections could continue before detection because both transports carried data. The test checked that all original sockets progressed after each outage and return. It also verified missing relay refusal, policy rule repair, portal sign-in enforcement, wrong-room denial, unchanged VPN handshake timestamps and direct access denial after stopping the relay.

## Scope

One synthetic guest identity and one site VPN carried the socket groups. The receiver and MPEG-TS playback checks used generated content. There were no physical radios, consumer casting devices, real hotel ISP links or encrypted commercial TV channels. These results do not establish hotel capacity, sustained throughput, performance during relay failure or compatibility with every VPN client.

See the [relay commissioning and reproduction instructions](../../README.md#independent-isp-continuity-with-an-encrypted-relay).

## Paired relay stress test

The isolated paired run, before the final slow-probe confirmation adjustment, used four fresh Debian VMs on private virtual cables. One VM ran the hotel gateway, a second simulated the two separately NATed ISPs, the provider network and content origin, and two more ran the encrypted relays. Both relays had the same external provider and an operator-controlled upstream TCP target. The original single-relay control ran on two VMs.

The hypervisor cut power to each active relay separately and restarted it. The test waited for both legs of each recovered relay to answer and checked that the recovered relay did not take over. It then dropped the active relay's traffic to the origin for four seconds while both ISP probes and both relay transports could still work. The test continued through four primary ISP cuts and returns, alternating packet loss and carrier loss, then removed and restored the other ISP.

| Measurement | Mirrored control | Paired relays |
|---|---:|---:|
| IP bytes on the WANs for 16 MiB of payload | 41,178,104 | 19,327,276 |
| Gateway CPU busy, rounded | 99% | 100% |
| Guest sockets still transferring | 256/256 | 256/256 |
| Longest guest TCP delivery gap | 442 ms | 341 ms |
| VPN sockets still transferring | 64/64 | 64/64 |
| Longest VPN TCP delivery gap | 293 ms | 230 ms |
| UDP echoes received / sent | 2,784 / 2,784 | 4,846 / 4,876 |
| Longest UDP delivery gap | 182 ms | 181 ms |
| Successful Cast discovery checks | 149 | 252 |
| Slowest discovery | 236 ms | 883 ms |
| Validated TV segments | 62 | 102 |
| TV retries / stalls | 0 / 0 | 0 / 0 |
| Lowest receiver buffer | 2,824 ms | 2,562 ms |

The fixed-size echo sent 8 MiB each way before the CPU stress phase. IP counters include tunnel overhead, ACKs, health packets and retries on both WANs. Paired mode reduced measured WAN bytes by 53.1%. This comparison excludes Ethernet framing, relay-provider costs and idle periods. The subsequent fault sequences differ in duration and include extra failures for paired mode. Gap measurements are observations, not service guarantees.

Single-copy mode trades duplicate delivery for brief packet loss during switchover. The paired run lost 30 UDP echoes (0.62%). Its lab target requires at least 97% delivery and gaps below 500 ms. Mirrored mode retains the original 99.9% target. In both modes the guest and VPN TCP limits are below one second. The TV test requires zero retries and stalls. Both runs retained the same site VPN handshake.

After the live-flow checks the paired test disabled every relay path, verified no guest packets escaped via direct ISP access, restored relay access without a restart, then stopped continuity and confirmed the guest was still blocked. Complete loss of both relays interrupts protected access. The full outage is a separate isolation test, outside the delivery measurements.

### Simultaneous stress repeat

With both benchmarks running together on the same host, scheduling delays initially caused rapid switches and a false upstream outage during a relay restart. In one early run the longest guest socket gap was 2,383 ms. The edge now requires fresh alternatives and tolerates correlated pauses, and the relay extends a confirmation probe when recent scheduling or TCP checks have been slow.

The final six-VM repeat used the adjusted confirmation deadline. Both suites passed. Both gateways reported 100% CPU busy, rounded. In paired mode all 256 guest and 64 VPN sockets continued to transfer, with worst gaps of 727 ms and 698 ms. All 249 casting discovery checks succeeded. All 102 TV segments played without a retry or stall, and the receiver buffer stayed above 2.3 seconds. UDP delivered 4,736 of 4,786 replies with a longest gap of 292 ms. The mirrored control delivered 2,809 of 2,809. The fixed transfer used 19,310,604 WAN IP bytes in paired mode versus 41,174,784 in mirrored mode, a 53.1% reduction. The mirrored control included ISP outages only.

These tests cover a synthetic guest, a site tunnel, casting proxy discovery and generated MPEG-TS streams. They do not validate a physical Wi-Fi radio, commercial receiver, cloud provider floating-address support, arbitrary network partitions or simultaneous failure of the provider and hotel edge.
