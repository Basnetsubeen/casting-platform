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
