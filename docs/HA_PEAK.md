# Guest continuity on a shared gateway

## What the virtual test demonstrated

Two independent Linux ARM64 gateways each had 3 virtual CPUs and 4,608 MiB. A third VM with 1,536 MiB supplied guests and upstream services on isolated virtual networks. Each trial started on A, cut its power after B synchronized, restarted A as the spare, cut power to B after A synchronized, then restarted B and verified synchronization. Four hard power cuts across two accepted runs.

| Workload | Guest NAT flows verified on each owner | Other local UDP streams | Restore stage on B / A | Longest gap between successful media checks | Minimum simulated buffer |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1,500 guests × (1 TCP + 100 UDP) | 151,500 | 43,200 | 816 / 807 ms | 6.944 s | 6.033 s |
| 1,500 guests × (1 TCP + 140 UDP) | 211,500 | 43,200 | 1,081 / 1,076 ms | 7.923 s | 4.966 s |

Restoration timing includes firewall setup and checks. Detection and election add time. At peak, 209,860 UDP flows used remapped ports. Each client verified the original socket and external port across both transfers. The client saw 17 retries in the combined casting and media check. All 56 completed sets returned the expected discovery response, denied invalid credentials and supplied a valid synthetic segment. The 12-second buffer model survived. Shorter buffers could stall. These measurements cover concurrent state, not line rate, connections per second or a worst-case outage bound.

The test used signed heartbeats over two paths, WireGuard replication, ownership probes and gratuitous ARP. No manual neighbour flush was needed. The production portal firewall generator consumed the copied allowlist. Successors allowed established forwarding only, with loose TCP pickup disabled. An unapproved address remained blocked. The spare received the plan and lease file. A lease copy alone does not establish DHCP renewal or wireless roaming behaviour.

Guests used distinct IPs behind one client MAC. A further 5,400 endpoint addresses modelled 700 TVs, 700 cast devices and 4,000 IoT devices. Each resumed eight local UDP exchanges on the new owner. These local streams were re-established separately from the replicated NAT flows. The production casting proxy used a simulated authorization server and the same session credentials. The production stream reader checked one-second MPEG-TS samples. There were no physical receivers, live headend, wireless clients or independent PMS databases. The fixture substitutes gateway startup and database readiness. It exercises the updated application code on prepared Debian disks, separate from release-image testing.

An earlier run appeared to pass despite an asynchronous HTTP client failure after handover. We discarded it, drained all response bodies including denials, made background failures fatal and required ten successful checks in the final term. The table contains only reruns with these checks.

## Multi-WAN appliance failure drill

The v3 run uses the same three-VM fixture and failure sequence. The two ISP namespaces present the same destination behind different next hops. A native link and VLAN 44 carry the test networks. The initial firewall assigns even and odd guest addresses to different lines. After takeover it allows established forwarding only and uses the replicated mark to select the original route. Each transfer requires the original guest sockets and public ports to keep working. An additional test verifies that an unauthorised address stays blocked.

Each run used 1,500 client IPs with one TCP and 140 UDP sessions each, plus 43,200 local exchanges from 5,400 other endpoint addresses. Both multi-WAN runs verified 105,750 guest connections on port 1 and 105,750 on port 4. In each, 209,720 UDP ports were remapped. All three runs below verified 211,500 guest connections on the initial owner, the promoted spare and the recovered first gateway. Both disks restarted and the spare synchronised.

| Final test | Restore stage on B / A | Longest interval between successful media checks | Minimum simulated buffer |
|---|---:|---:|---:|
| Two WANs, run 1 | 1,084 / 1,121 ms | 5.942 s | 7.047 s |
| Two WANs, run 2 | 1,099 / 1,080 ms | 7.281 s | 3.295 s |
| Single WAN regression | 1,043 / 1,075 ms | 5.262 s | 6.769 s |

An earlier experimental run with concurrent testing exhausted the simulated 12-second buffer during the second transfer. Its cause remains unconfirmed. After changes to ownership announcements and stronger per-line assertions, the two final isolated dual-WAN runs stayed above zero. The tests exercise gateway failure with both ISP paths available. They establish neither continuous low-latency playback nor provider migration with a different public IP. The single-WAN numbers in this document are individual observations under varying host load. Use real devices and realistic session churn to qualify an installation.

## Sizing and operational limits

For a 600-room site, measure simultaneous connections per device during busy periods. At the first workload, 194,700 modelled flows require at least 259,600 entries **on each appliance** to keep 25% free. At the second workload, 254,700 modelled flows consume about 97% of a 262,144-entry table before other overhead. Keeping 25% free would need 339,600 entries per appliance. Split that load or qualify higher limits and hardware before rollout. Do not add the capacities of an active and standby gateway together.

* The [firewall calculator](http://localhost:3000/security/policies) estimates demand. Startup sizing with ``AURORA_SIZE_CONNTRACK=1`` attempts to grow hash buckets before raising the limit, bounded by measured memory, confirmed bucket count and 262,144 entries. Higher existing limits are preserved. Both VMs already had 262,144 entries available. The resize paths were exercised in service tests.
* [Standby status](http://localhost:3000/network/spare) tracks age and eligible session count on a paired appliance. The [replication scope](SITE_CONTINUITY.md#guest-session-handover) is restricted to admitted public IPv4 guest SNAT on one or more static WANs. The copy limit is 262,144 eligible flows regardless of the kernel ceiling. Recent changes can miss a snapshot. Dynamic WAN addresses and custom routing are excluded.
* The portal admits up to 4,096 device records in its allowlist. Keep infrastructure and IoT on dedicated networks. A larger firewall state table does not increase that portal limit.
* Before production, test a real pair under churn, unplanned failure during synchronization, DHCP renewal, independent database fencing, AP reassociation, real receiver sessions and low-buffer TV and radio playback.

## Reproduce the local drill

On Apple Silicon, prepare a disposable Debian ARM64 [routing fixture](LIVE_ROUTING.md) with ``root.ext4``, ``kernel``, ``initrd-apple``, full Python 3.11, Node and the routing utilities. Supply a second directory containing Debian Bookworm ARM64 ``conntrack`` 1.4.7, ``libmnl.so.0``, ``libnfnetlink.so.0`` and ``libnetfilter_conntrack.so.3``. Use absolute paths and a new private output directory for each run. The host needs Apple Virtualization, Swift, codesign, OpenSSL, FFmpeg and installed Node dependencies including esbuild under network-config-service.

```sh
bash os-image/tests/ha-peak/run.sh "$absoluteDiskDir" "$absoluteToolDir" "$unusedRunDir" 1500 100
bash os-image/tests/ha-peak/run.sh "$absoluteDiskDir" "$absoluteToolDir" "$unusedPeakDir" 1500 140
bash os-image/tests/ha-peak/run.sh "$absoluteDiskDir" "$absoluteToolDir" "$unusedDualDir" 1500 140 dual
```

Require exit zero, HA PASS, HA VERIFIED for terms 7, 8 and 9 in clients.log, the full submission counts on both gateways and final standby sync in b.log. Check a.log, b.log and clients.log for errors. Keep test artifacts private. Do not supply production disks or network credentials.

## Shared properties and asset records

1. Assign each property a separate guest network with captive sign-in and a non-overlapping subnet. Create signage and login designs in [Portals](http://localhost:3000/gateway/portals).
2. In [Hotels and service areas](http://localhost:3000/gateway/areas), add a **Hotel on a shared gateway** per property, select the matching network, page and sign-in settings, and choose an active free plan if offering free access.
3. Issue [codes](http://localhost:3000/gateway/codes) for exactly one property. The three-property tests use synthetic North, Lobby House and Elsewhere records. Wrong-property, unrestricted and multi-property codes must fail. Room sign-in is disabled for this mode pending property-specific PMS integration. Administration and currency remain shared. Separate guest experiences do not provide separate staff tenants.
4. In [Equipment](http://localhost:3000/network/equipment), filter devices by type, add asset records, installation notes and permanent HTTPS document links, then download the as-built CSV. Keep files in the hotel's own access-controlled repository. The controller stores links, not document contents. The [WAN report](http://localhost:3000/network/lines) exports completed samples from the last day with UTC timestamps, delay, loss and transfer totals.

Local regression runs passed 343 network, 38 pair, 147 backend and 90 device-manager tests. The CMS production build passed. Browser checks exercised the controller at desktop and tablet widths, including both CSV downloads and current and stale standby states with synthetic data. No real hotel records were changed.
