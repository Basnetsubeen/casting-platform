# Live IPv4 routing and NAT

## Provisioning

Use a private transit LAN. Install wireguard-tools and enable kernel WireGuard support on every authenticated endpoint. The tested baseline is Debian 12, FRRouting 8.4.4, systemd, nftables and iproute2. The gateway owns its FRR instance. Do not enable this on a machine already managed by another routing service. The distribution's frr.service must be disabled and inactive. Install the package and the template from `network-config-service/deploy/aurora-route@.service` under /etc/systemd/system and reload systemd. The image recipe stages these for the next release. Do not enable the template at boot. The network service starts Zebra and the selected protocols from the saved gateway plan. Generated daemon files live only in /run/aurora-routing. VTY TCP listeners are disabled.

Upgrade the site and hub backends, network service and CMS together. Enable both `FLEET_REMOTE_ENABLED=1` and `FLEET_ROUTING_ENABLED=1` on the site backend only when the property's network addresses may be shared with the fleet administrator. Use the enrolled HTTPS reporting path. The additional switch defaults to off. Access to fresh reports and credentials must be protected. No incoming web management port is required.

## Local change

In **Network → Routes**, choose an active LAN without an address pool. The gateway uses the first usable address. Enter the other router's address, exact prefixes, and protocol-specific settings. Review and stage, then use the normal gateway preview and apply controls. The downloaded protocol candidate is a reference. The actual installation also includes a separate Zebra route filter and nftables controls.

The first import of each protocol serves as a required route for confirmation. It must exist in the IPv4 kernel table via the selected interface, next hop and protocol. Confirm within the displayed window (normally 120 seconds). Check actual application traffic and all additional prefixes manually. If the trial fails or no confirmation arrives, the gateway restores the previous plan. A restart with a pending trial also restores the previous plan. Inspect the local history and routing table after recovery.

## Authenticated peers

In **Network → Routes**, leave **Authenticate peers with WireGuard** enabled. **Get gateway public key** creates the site identity on first use. Verify both ends’ public keys through a separate trusted channel. Only the local appliance and its protected recovery copies should hold the private key. The routing identity lives in `/etc/network-config-service/routing.key` with mode 0600. Restoring it to a replacement appliance requires taking the old identity offline first.

Use one to eight routers on the same private LAN. Each protocol has its own import policy. Set `peer` to the first physical endpoint. Add `peers` to the dynamic object. Replace both placeholders with the respective base64 WireGuard public keys before validating.

```json
{
  "protocol": "bgp", "local": 64512, "remote": 64513,
  "link": "port4", "peer": "10.20.0.2",
  "imports": ["172.20.0.0/24"], "exports": [],
  "peers": [
    {"endpoint":"10.20.0.2","publicKey":"PRIMARY_PUBLIC_KEY"},
    {"endpoint":"10.20.0.3","publicKey":"SECOND_PUBLIC_KEY","remote":64514}
  ]
}
```

| Slot | Physical peer | UDP on both ends | Aurora tunnel IP | Remote tunnel IP |
| --- | --- | --- | --- | --- |
| 1 | 10.20.0.2 | 53101 | 10.254.250.1/30 | 10.254.250.2/30 |
| 2 | 10.20.0.3 | 53102 | 10.254.250.5/30 | 10.254.250.6/30 |

Each subsequent slot increments the port by one and both tunnel addresses by four. Reserve 10.254.250.0/27 per independent routing domain. Reordering peers changes the tunnel addresses. For a shared upstream hub, isolate overlapping sites in separate routing domains. Each peer needs its own tunnel, MTU 1400, multicast enabled, the gateway public key and the matching UDP port. Configure AllowedIPs on the peer for the gateway tunnel address /32, the authorised hotel source prefixes and routing multicast (224.0.0.0/4). Use the tunnel IPs as routing neighbours. Arrange return routes for all approved LANs. Never enter a private key in a fleet document.

Each tunnel authenticates its peer and carries the routing packets and permitted routed traffic. There is no automatic plaintext fallback. The gateway checks recent handshakes on all peers, plus BGP establishment and accepted prefixes, full OSPF adjacency, recent RIP updates or live EIGRP neighbours as applicable. The readiness checks use the Debian FRR 8.4 command output. Verify other versions before rollout. BGP prefers earlier peers using weight and requests 3-second keepalives and a 9-second hold time. The other protocols use their own routing metrics. The dashboard marks the path used for the first imported prefix. A failed backup can block confirmation even if the primary still carries traffic.

## Concurrent protocols

In **Network → Routes**, assign the numbered peers, add the other protocols, and enter distinct import prefixes. The peer numbers refer to the order of the public keys on this gateway. Omit `slots` for all peers. Each peer needs at least one assignment. Use BGP as the primary protocol for per-peer AS overrides. The dashboard shows the protocol beside every session. A single peer can carry several protocols.

For a filtered exchange, use **Route redistribution** to select each exact prefix. For example, add the following fields inside the authenticated BGP profile above, using the normal JSON comma between fields. The OSPF peer supplies two routes. The BGP peer should receive only the first one.

```json
{
  "slots": [1],
  "fast": true,
  "additional": [
    {"protocol":"ospf","slots":[2],"area":"0.0.0.0","imports":["172.22.0.0/24","172.23.0.0/24"]},
    {"protocol":"rip","slots":[2],"imports":["172.24.0.0/24"]},
    {"protocol":"eigrp","slots":[2],"local":90,"imports":["172.25.0.0/24"]}
  ],
  "redistribute": [
    {"from":"ospf","to":"bgp","prefixes":["172.22.0.0/24"]}
  ]
}
```

- Sharing starts disabled. Source and destination must use separate peer slots. Every destination peer in that protocol receives the same policy. Do not put peers with different trust requirements in the same destination group. Redistribution settings only govern traffic between protocols. A protocol can still propagate information among its own neighbours.
- Overlapping import ranges, repeated or cyclic exchanges, missing protocols, broader or narrower prefixes, default routes and exports into EIGRP are blocked. These checks cover this gateway. Review redistribution on other routers separately to avoid network-wide loops.
- Each daemon starts with its own configuration. The gateway checks FRR syntax and reads back critical running settings. Failed activation enters the normal gateway recovery path. Review any route changes in a timed trial with separate management access.
- Advertising a prefix does not open a forwarding path. The firewall still controls traffic. The example verifies route propagation only. It does not provide general peer-to-peer transit.
- Leave **Fast failover** off until the neighbours are ready. Match timers at both ends and test under representative load. Faster timers can cause route flapping on congested links. With this option BGP uses 1 s keepalive, 3 s hold and 1 s connect retry. OSPF uses 1 s hello and 4 s dead. RIP uses 5 s update, 20 s timeout and 15 s garbage collection. EIGRP retains the native timers because the lab daemon accepted shorter values in the parser but kept the original interface timings. Timers do not guarantee an interruption bound.

## BFD failure detection

In **Network → Routes**, enable **BFD failure detection** on an authenticated profile, or include `"bfd": true` inside `dynamic`. It is off by default and independent of **Fast failover**. It applies to every assigned BGP and OSPF peer. RIP and EIGRP continue using their own timers. The gateway allows single-hop BFD control packets on UDP 3784 only from the assigned WireGuard peer to its local overlay address on the correct tunnel with TTL 255. No BFD echo or multihop sessions are used. Authentication comes from WireGuard.

Prepare the other router first. For [FRR 8.4](https://docs.frrouting.org/en/stable-8.4/bfd.html), enable `bfdd` and configure a matching profile. The following example uses the first slot from the gateway as seen by its peer.

```text
bfd
 profile AURORA
  receive-interval 200
  transmit-interval 200
  detect-multiplier 3
 exit
exit
```

For BGP, add `neighbor 10.254.250.1 bfd profile AURORA` under the peer's BGP router. For OSPF, configure both `ip ospf bfd` and `ip ospf bfd profile AURORA` under the peer's transit interface. The profile alone did not activate OSPF BFD in our lab. Substitute the actual tunnel address and interface. Check `show bfd peers json` for the negotiated timers and interface. The 200 ms intervals and multiplier of three are detection settings. Actual interruption includes route convergence and depends on both peers, CPU scheduling and load. Use the timed trial and keep separate management access. Missing, down or unreadable required sessions prevent confirmation.

### Rapid detection

The Standard interval remains 200 ms for existing installations. To request Rapid, choose **100 ms** in **BFD interval** or add `"bfdIntervalMs": 100` alongside `"bfd": true` inside `dynamic`. Use a single hotel trial before publishing fleet-wide. Update reporting and management services first so they understand the new fields.

1. Match both receive and transmit intervals on **each** participating peer. Keep the detection multiplier at three. A 100 ms setting requires both local and remote timers to be verified before confirmation. Mismatched or unreadable values leave the trial unconfirmed.
2. Inspect the per-peer detection timer in Routes. For these asynchronous sessions, [RFC 5880 §6.8.4](https://www.rfc-editor.org/rfc/rfc5880.html#section-6.8.4) uses the remote multiplier and the slower of the local receive interval and the peer's transmit interval. Matched settings yield nominal detection timers of 300 or 600 ms. They do not include forwarding convergence.
3. Confirm only after exercising peak workload and verifying both paths. The routing unit uses normal scheduling with a nice value of −5. Monitor for spurious withdrawals during busy periods. Restore Standard on both routers if there are false failures. The gateway rollback can restore its local profile only. Upgrade the managed routing unit alongside the gateway service to pick up the scheduling change at the next managed restart.

### Adaptive detection

In **Network → Routes**, enable BFD and select **Adaptive per tunnel**. The equivalent fleet settings inside `dynamic` are `"bfd": true, "bfdIntervalMs": 100, "bfdAdaptive": true`. Upgrade both management and network services before sending this field. Start the remote BFD peer at 100 ms with multiplier 3. Allow ICMP echo between the two WireGuard tunnel addresses. Only BGP and OSPF slots participate. Older fixed profiles keep their existing behavior.

After confirmation the gateway measures five echo replies per tunnel every three seconds or later, depending on monitor workload. Two consecutive windows with partial loss, RTT deviation of at least 12 ms or a peak of at least 85 ms widen the local profile to 200 ms with multiplier 4. Six consecutive lossless windows at most 55 ms peak and at most 8 ms deviation, plus a minimum 20 second hold, restore 100 ms with multiplier 3. No response, unreadable telemetry or a down session breaks the streak. Check echo reachability separately if a link never adapts.

The change is local to the affected profile and does not restart FRR. History records each change. A failed live readback triggers a compensating write, verification and a 60 second backoff. Check both ends after an error. The saved policy stays adaptive and its startup profile stays at 100 ms. A pending trial suspends adaptation. Monitor the negotiated detection time separately from packet gaps. A noisy primary may take longer to fail over. With both ends widened the nominal detection time is 800 ms.

### Clock and cabling checks

**Network map → Every port** reports the system clock sync flag. An unavailable or stale result is inconclusive. The A/B dependency list includes systemd-timesyncd. Check the active service and time source on the installed appliance with `timedatectl timesync-status`. This flag alone does not identify the source or measure drift.

Aurora configures routed interfaces and a default-drop forwarding policy. A physical patch between ports can connect two network segments outside that policy. On a local Linux console an operator can run `sudo python3 network-config-service/deploy/aurora-port-check port3 port6` from the source tree. It sends two rounds of random link-local probes on the specified up, standalone ports. Exit 1 reports a reciprocal connection, 0 means none was seen and 2 indicates an invalid or unavailable check. It never disables ports. Filtering may hide a connection and a forwarding device may relay frames. This check cannot replace switch loop protection.

### Automatic cable protection

Open **Network → Overview → Cable protection** to inspect each port and the last sample. On a Linux appliance the network service scans standalone links roughly every 3–4 seconds. It sends two rounds of independent link-local frames without guest data. Each end must receive the other end’s exact frame in both rounds. One-way traffic, ordinary high load or a failed ping cannot trigger isolation. Only direct connections between appliance ports are in scope. Use switch loop protection on the rest of the network.

On confirmed v2 plans Aurora chooses one eligible access port, preferring unused, then TV, then guest Wi-Fi. The higher port number breaks ties. It excludes bonded and bridged interfaces, trunks, disabled ports, static route next hops, dynamic transit, management, WAN, staff, private, PMS and HA links. If both detected endpoints are protected, staff must remove the cable. No isolation is applied during a configuration trial or on the local simulator.

- The appliance needs Python 3, packet sockets, carrier counters and nftables netdev ingress and egress support. Each isolation uses a reserved `aurora_cable_*` table and leaves the normal hotel firewall intact. Both hooks drop ordinary traffic while allowing the link-local probe EtherType and destination. The interface stays up. A service restart can recover the table. A full reboot requires fresh detection.
- Remove the patch and reconnect the **isolated** end to the intended network. A disconnected port stays isolated. Three clean scans after carrier loss on the same device release it. An additional bounce, a reflected probe or an incomplete scan resets the streak. The checks cannot prove that a cable is on the intended switch or VLAN. Verify that separately.
- **System → Service monitor** samples every 30 seconds. A confirmed pair opens a critical incident on the first observation. Configured staff email uses the existing delivery limits and bypasses the ordinary delay for the first notification. Two distinct fresh readings clear the incident. Brief events between polls can appear only in gateway history and the recovery log. The log includes recent automatic restorations without operator details. For unverified isolation, remove the cable and inspect the network service journal.
- Casting and IPTV retry failures back off independently from 30 seconds to a maximum of five minutes. Normal guest requests continue. Successful outcomes reset the failure count.

For a disposable Linux fixture use `network-config-service/lab/test.sh /absolute/path/to/prepared-disks loop` with the existing lab runner. The exercise replaces virtual links inside the test guest, checks both drop counters, removes a test isolation table, restarts the controller object, bounces the cable and verifies recovery in a separate network namespace. Never run the guest setup script on a site appliance.

## Simulate routing policy

In **Network → Routes → Simulate routing policy**, choose a source protocol, an exact network and any peer slots to take offline. Compare imports, BGP preference, permitted redistribution destinations and networks left without an assigned source against the normal case. The simulator validates the draft through the gateway preview compiler. It assumes each available source peer offers the prefix. It does not query remote routers, predict interior metrics or check firewall, NAT or return traffic. Run a traffic check during the trial.

The same permissioned `POST /api/network/gateway/routing-preview` endpoint accepts a candidate `profile` and an optional `scenario` such as @${"protocol":"bgp","prefix":"172.20.0.0/24","failed":[1]}`. Slots start at one. Omitting the scenario preserves the original preview. Simulating does not save or apply changes.

## Route instability

The gateway watches kernel route events for configured IPv4 imports in the main table. Three withdrawals or path changes for one protocol and prefix within 120 seconds raise an incident. A delete and reinstallation count as one disruption. Identical refreshes have no effect. The route must be present and quiet for 120 seconds to clear. A disconnected monitor retries, takes a fresh snapshot and excludes observation gaps from recovery. This detects changes to installed routes. A change confined to a remote or standby peer's routing database may be invisible.

Gateway history records transitions. The network view and opted-in fleet routing reports show BFD status, monitor availability, total affected prefixes and up to 16 details. The gateway staff alert summarises faults without including addresses and gives WAN outages priority. Trial and simulator readings are excluded from staff routing warnings. The in-memory window retains up to 64 changes per prefix and resets when the service restarts or routing is reinstalled, including rollback.

## Central change

1. Open **Fleet → Hotels**, select the intended hotel and expand **NAT & routing**. The JSON editor starts with the current reported settings. Refresh if the revision or pending trial changes.
2. Keep unrelated sections intact. Review the before/after comparison. The gateway validates the candidate against the site's current interfaces, NAT collisions, protected ports, local subnets and pending changes. Only the five sections shown in the editor can be changed. Network credentials, port assignments, guest records and firewall rules are excluded.
3. Submit one timed trial. Wait for a new report containing its ID. Check management and guest connectivity. A completed apply task means the trial started. Choose **Keep changes** or **Revert now** before expiry. The hub cannot confirm a trial started locally. Use **Action history** for operator and delivery results, and local gateway history for timeouts and restore events. If delivery is uncertain, refresh before retrying. A hotel without a working uplink cannot receive the confirmation.
4. After confirmation use local gateway version history to review a prior version, or submit the former five sections as a new trial. Never copy one hotel's addresses blindly to another site.

Example document for a test network. It assumes a private transit LAN on port4 at 10.20.0.1/24 and a fixed WAN on port1. This example clears existing static routes and one-to-one mappings.

```json
{
  "dynamic": {
    "protocol": "bgp", "local": 64512, "remote": 64513,
    "link": "port4", "peer": "10.20.0.2",
    "imports": ["172.20.0.0/24"], "exports": []
  },
  "routes": [],
  "nat": [{"name":"Staff","from":"port5","wan":"port1","address":"192.0.2.3"}],
  "forwards": [{"name":"Web","wan":"port1","protocol":"tcp","port":8088,"to":"10.10.40.2","toPort":8089,"sources":["192.0.2.2"]}],
  "mappings": []
}
```

Use null for dynamic to withdraw all sessions. Keep link, peer and imports for the other protocols. Use protocol ospf with area 0.0.0.0, rip without extra fields, or eigrp with local set to the common AS. A static route uses portId, destination, gateway, metric and an optional alternate. A mapping uses name, wan, address and to, with optional sources and tcp or udp arrays of port strings. Default internet masquerading still follows each hotel's local network settings.

## Bulk NAT and routing

An administrator can open **Fleet → Bulk publish → NAT & routing**, select 1–100 reporting hotels, and supply a shared partial document and optional replacements by hotel ID. A section in an override replaces the shared section for that property. Omitted sections are preserved. An empty array clears that section. Use an explicit null to remove dynamic routing. A new or modified dynamic profile in a batch needs authenticated peers.

```json
{
  "shared": {
    "routes": [{"portId":"port4","destination":"172.25.0.0/24","gateway":"10.20.0.2","metric":20}]
  },
  "overrides": {
    "pilot-01": {"nat":[{"name":"Staff","from":"port5","wan":"port1","address":"192.0.2.3"}]}
  }
}
```

Start with one pilot hotel. Expand every hotel in the preview. It expires after 60 seconds. Submission checks the operator, exact proposal, access revisions, hotel revisions, enrolment, reporting freshness, licence, pending trials and queue slots. The database queues the whole selection atomically. Delivery and local validation happen independently. An appliance can still reject the plan if local checks fail. Watch the reported state for each hotel, select just the ready hotels and preview **Confirm trials**. Use **Revert trials** for pending changes. A disconnected site reverts locally if its trial expires.

**Restore as new trials** reapplies the captured settings to selected hotels whose current routing and NAT still match the deployment. This starts a fresh confirmation window. A change that would downgrade authenticated routing to plaintext is refused. Review the operator, timestamps and outcomes in the deployment and hotel action histories. A completed apply means the site started a trial. The next report is the evidence of the actual active settings.

## Limits

Each gateway supports one IPv4 instance each of eBGP, OSPFv2, RIPv2 and EIGRP on one authenticated transit LAN. [FRR 8.4 EIGRP](https://docs.frrouting.org/en/stable-8.4/eigrpd.html) can supply routes. Its redistribution command lacks the required route-map filter for use as a destination. Default route learning is disabled. A legacy single-router plan without peers provides source filtering only and requires an isolated trusted circuit. Use a separate management path. Do not deploy on shared or untrusted networks. Protocol switching restarts the managed daemons and can interrupt routed traffic. Existing NAT sessions may retain their original connection tracking entries.

BGP exports selected connected private LANs and explicitly redistributed prefixes. The interior protocols participate on the transit subnet only. The exact import policy uses [Zebra route filtering](https://docs.frrouting.org/en/stable-8.4/zebra.html#zebra-route-filtering) for kernel installation. It does not limit what a neighbour advertises into its protocol database. Existing LAN permit rules do not automatically widen to learned subnets. To opt in, add the source LAN to forwardFrom and configure an explicit firewall permit from that LAN to the transit link. Apply any restrictions first. Test return paths separately.

## Reproduce the lab

On ARM64 Docker with Node dependencies installed in backend and network-config-service, from the repository root run the following. Use an empty writable temporary folder. This builds generic Debian test fixtures only. The three QEMU guests run on snapshots with two socket-pair cables, no TAP and no external network.

```sh
disk=$(mktemp -d)
docker build -t aurora-router-fixture:local network-config-service/lab
docker build -f network-config-service/lab/Qemu -t aurora-router-qemu:local network-config-service/lab
docker run --rm --network none -v "$disk:/out" aurora-router-fixture:local
/bin/bash network-config-service/lab/test.sh "$disk"
cp "$disk/edge.log" "$disk/standard.log"
/bin/bash network-config-service/lab/test.sh "$disk" authenticated
cp "$disk/edge.log" "$disk/authenticated.log"
/bin/bash network-config-service/lab/test.sh "$disk" concurrent
for router in edge peer backup; do cp "$disk/$router.log" "$disk/concurrent-$router.log"; done
/bin/bash network-config-service/lab/test.sh "$disk" bfd
for router in edge peer backup; do cp "$disk/$router.log" "$disk/bfd-$router.log"; done
/bin/bash network-config-service/lab/test.sh "$disk" interior
```

### Loaded comparison

Use the same isolated fixtures with FFmpeg available on the host and the casting-proxy dependencies installed. Run each mode separately. Save the logs before reusing the directory. The QEMU runner works for functional checks. For latency tests on Apple Silicon, use the native runner below. It requires Xcode command-line tools and a host that supports Apple Virtualization. The runner signs a temporary executable locally, copies the base Debian disk for each guest and connects the network adapters in pairs. It attaches no host network. The temporary console driver runs inside the test fixture only.

```sh
docker run --rm --network none --entrypoint /bin/bash \
  -v "$disk:/out" -v "$PWD/network-config-service/lab:/fixtures:ro" \
  aurora-router-fixture:local /fixtures/prepare-native.sh
export AURORA_LAB_RUNNER=apple
```

The default stress profile uses two background CPU workers on the two-vCPU gateway and one on each peer. For a second comparison with two competing foreground tasks on every appliance, export `AURORA_LAB_SATURATE=1` before running the following loop. Use a different log name or retain the earlier logs separately.

```sh
for mode in loaded rapid; do
  /bin/bash network-config-service/lab/test.sh "$disk" "$mode" || exit 1
  for router in edge peer backup; do cp "$disk/$router.log" "$disk/$mode-$router.log"; done
done
```

Each run cuts and restores the preferred BGP cable ten times, with BGP, OSPF, RIP and EIGRP running. The gateway measures its busy time from the guest kernel counters. Every cycle needs a packet returned by the backup router, a routed TV segment from the backup, another casting authorization, progress on the original guest TCP connection and traffic back through the preferred router. The UDP probe requests a response every 20 ms. The packet gap runs from the last preferred response to the first backup response. The log also gives the time from issuing the link command to receiving that backup response, including command overhead. Both measurements include scheduling delay. Time until the preferred route is selected again is measured separately while the backup is carrying traffic.

The portal test installs the actual MAC/IP access rule and uses an isolated guest namespace over a virtual Ethernet link to a separate WAN. The guest WAN is independent of the failed routing cable. The casting proxy checks the same room and device against an authorization fixture on the learned network. The proxy may retry an interrupted authorization read once on a fresh connection within its existing ten-second deadline. The initial connection has an 850 ms response deadline. It never retries a denial, reuses a prior decision or retries an already-marked retry. The fixture checks that the wrong credential and an unregistered IP on the same guest MAC are denied before and after the cuts. The test uses generated one-second MPEG-TS segments (fresh HTTP requests to a common test origin on the two routers) and the IPTV format reader, checking segment bytes and modelling a three-second player buffer. These checks cover network and service behaviour. They exclude RF roaming, physical receivers, live content licensing and visible player output.

Run `/bin/bash network-config-service/lab/test.sh "$disk" bfd-rapid` for a separate Rapid routing and rollback check. The BFD run cuts the primary BGP link three times, checks one instability event, compares simulated exports with live advertisements and the receiving router, cuts the OSPF link independently and verifies routing rollback. See the three bfd-*.log files.

### Impairment, trial rollback and clock checks

Use a separate disposable disk directory for each run. Keep the lab isolated. The following assumes the Linux test kernel, initrd and root filesystem have already been staged as above. To compare policies under load, run the following for both `rapid` and `adaptive` with the same fixture size.

```sh
AURORA_LAB_SATURATE=1 AURORA_LAB_IMPAIR=1 /bin/bash network-config-service/lab/test.sh "$disk" adaptive
```

This adds bulk UDP traffic and a primary egress queue with 65 ms delay, 35 ms jitter and 1% random loss. It introduces three short total-loss bursts before the ten physical-link simulations. Read the reported burst durations and packet gaps, since the scheduler affects the actual timings. This isolated test expects an unsynchronized system clock. The adaptive case checks independent live timers, no route switch during the three bursts, a single instability alert over the repeated cuts and an audited return to Rapid after the queue is removed. Run `bfd-adaptive` without impairment flags for a separate trial, withdrawal and rollback check.

The optional `clock` mode expects three files in the disposable disk directory from the same Debian ARM64 systemd build as the fixture. Copy `/lib/systemd/systemd-timesyncd`, `/lib/systemd/system/systemd-timesyncd.service` and `/usr/lib/sysusers.d/systemd-timesync.conf` using their basenames. The test installs these only in the edge VM and runs a local NTP responder on the virtual outside interface. It checks the status transition and journal, plus a directly connected pair of virtual ports and a separate pair. Never run the guest startup script on the host.

Inspect standard.log, authenticated.log, the three concurrent logs and the final edge.log, peer.log and backup.log. The first two runs exercise dual authenticated BGP, loss and return of the preferred physical link, a mismatched standby key, NAT and timed recovery. The second run also exercises authenticated interior routing. The concurrent run checks all four protocols, authenticated BGP link failure and recovery, filtered exchange in separate trials and rollback. The failover measurement begins after the interface-down command returns and ends at the first successful ping over the backup. The failback check additionally waits for all sessions to be ready. It inspects the receiving routers as well as the gateway. The interior run checks the four remaining redistribution directions and calls the gateway recovery check after an unconfirmed trial expires. The lab uses disposable fixture keys only. The virtual edge uses the fleet command adapter with an in-process gateway transport. The hub queue and its reporting credentials are exercised separately using disposable PostgreSQL. This lab does not validate production certificates, vendor-specific interoperability, physical switching, or a signed image.
