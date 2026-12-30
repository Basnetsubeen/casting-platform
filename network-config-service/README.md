# Hotel gateway

Open **Configuration → Gateway & ports** at [/config](http://localhost:3000/config) with the `network.manage` permission. The application uses the appliance's stable PCI to jack mapping. It checks Linux link state, MAC and speed for port1 through port6 and offers detected ports for assignment. Reload to refresh the inventory. The editor needs at least three mapped ports, with one WAN, one management and one guest interface.

## Test locally

From the project root, with the normal local stack configured, run

```sh
docker compose -p castingplatform -f docker-compose.yml -f docker-compose.network-local.yml up -d --build
```

The optional overlay connects the backend to a separate Unix socket in a Docker volume. The gateway simulator has no network adapter or Linux capabilities. It uses six simulated jacks, stores generated files in a sandbox volume and skips all host commands. The console identifies this mode explicitly. The simulator never updates real guest or IPTV network policy. Use the same two Compose files when recreating the local backend. The appliance image uses the base Compose file only.

## First installation

A new server needs the updated custom OS image, persistent storage and three to six mapped Ethernet ports. With no saved port file, the gateway waits for udev, assigns port 1 to WAN (DHCP) and port 2 to guest Wi-Fi. On a board with consecutive port numbers the management jack is port 3 for three ports, port 4 for four ports and port 5 for five or six ports. Its initial address is 10.10.40.1/24. Port 3 carries the IPTV trunk when available. Verify physical jack labels and MAC addresses at the local console before cabling the hotel. Existing installations keep their saved assignments.

Use the gateway editor for network changes. The database migration retires only the management and IPTV reference fields on the default site. Those notes never configured Linux. They are not imported as live settings. Review any property-specific notes before upgrading. Wi-Fi plans, IPTV channels, other property settings and gateway history remain separate.

## Configure a site

- Select a jack, then its service. Assigning an existing WAN, guest, management or PMS service swaps the two jacks together with their routes and rules.
- Configure WAN using DHCP or static IPv4 with prefix, gateway and DNS. Provide an aligned network CIDR on each LAN. The first usable address belongs to the gateway. The guest portal supplies guest DHCP and DNS. Its IPv4 subnet can be /16 through /27. Management, private LAN and untagged IPTV can optionally serve their own lease pools. Avoid a second DHCP server on an existing network.
- Choose IPTV / Cast for untagged access or IPTV trunk for independently addressed tagged VLANs 1 through 4094. Match the upstream switch tagging. Choose the multicast interface separately in Operations → IPTV and radio. Configure the PMS host and integration separately in Operations → PMS and integrations. Mapping the PMS port does not establish a vendor session.
- Configure static IPv4 routes via directly reachable next hops on static interfaces. The WAN provides the default route. The firewall denies new cross-network forwarding by default. Set outbound internet per eligible access network, block individual TCP/UDP services to WAN or allow named ports from management to a directly connected PMS, IPTV or private LAN. Existing connections may persist. Guest access to the WAN still requires portal authentication. No arbitrary firewall text is accepted.
- **Save draft** validates edits and stores one shared plan per appliance in `/etc/network-config-service/ports.json.draft`. This does not apply the plan. **Open draft** resumes it after reloading or rebooting. Saving over someone else's edits requires the current draft revision. A draft from a different active configuration or port inventory cannot be opened. Review the current configuration before replacing it.
- Review generated network units and firewall rules before applying. The first migration replaces legacy access VLAN labels with untagged links and **closes WAN SSH**. Keep local console access, record the new management address and schedule a maintenance window. Applying can interrupt management, DHCP, streaming and guest access.
- Reconnect on the management network. Verify guest sign-in, PMS and IPTV before selecting **Confirm & save**. Confirmation keeps the plan in `/etc/network-config-service/ports.json` and clears a matching draft. An unconfirmed change reverts after two minutes or on daemon restart. **Revert now** restores the last configuration immediately. If the restore fails, the service retries and forwarding may stay blocked. Use the local appliance console to check service logs. History displays the last 30 of 200 local events. The history is operational, not a tamper-proof external audit archive.

## Deployment and verification

Deploy the network service, portal service, backend, CMS and appliance configuration from the same build. The Linux service applies networkd and nftables settings on startup. It requires the appliance port mapping, networkctl, nft, tc and portal-service. The gateway publishes a guest policy beside its socket in /run/network-config-service. On the appliance, REQUIRE_GUEST_POLICY=1 prevents exposing room data when that policy cannot be read. Do not use the simulator overlay on an appliance.

The backend authenticates GET and POST /api/network/gateway and supplies the signed-in actor. The network daemon accepts saveDraft, deleteDraft, preview, apply, confirm and revert over its local socket. A configuration fingerprint rejects stale edits and a pending ID binds confirmation to the active change. The legacy per-port API allows only an unchanged factory reapply on a managed service.

Run npm test and npm run build in network-config-service and portal-service. Backend network, guest privacy, Wi-Fi reconciliation and IPTV tests use local fixtures. Simulator tests exercise the workflow and generated files. Acceptance on disposable Linux hardware must still verify actual link identity, networkd, nftables, switch VLANs, multicast reception, DHCP leases, console access, rule enforcement and recovery after losing management connectivity.

## Keeping active sessions during WAN changes

By default each internet line uses its own address. For a network that needs to keep established outbound IPv4 sessions, arrange a dedicated, routed /32 with the provider or a common upstream gateway first. Both lines must accept that source, and the upstream must move return traffic for the **whole address** to the surviving line. Verify this with a continuous download. Changing the route for new connections alone can strand an existing stream. Two ordinary ISP connections with different public addresses cannot guarantee this continuity.

In Controller, open **Security → Source addresses (SNAT) → Add source address**. Select a NAT-enabled network and set **Through** to **All lines · shared routed IP**. Enter the assigned IPv4 address without a prefix in **Leaves as**. Use an address outside connected and VPN networks and distinct from health probe targets. Remove conflicting line-specific source rules and one-to-one mappings for that network. Guest and receiver networks can each have a rule using the same routed address.

Preview, apply and confirm after checking both paths. Revert the trial if traffic fails. To undo a confirmed rule, delete it and confirm the new plan. Test with connections opened after applying the change since existing connections retain their previous translation. Site-to-site WireGuard peers with current IPv4 endpoints refresh their local path on a WAN change without removing the peers. Staff VPN clients and IPsec are outside this test.

### Repeating the local failover test

Use Apple silicon with Swift, codesign, Node 22 or newer, ffmpeg and the project dependencies for network-config-service, portal-service and casting-proxy. Supply the disposable Debian fixture from lab/prepare-native.sh containing kernel, initrd-apple and root.ext4. The runner uses the local aurora-router-fixture:local Docker image from lab/Dockerfile to stage Debian packages. For offline use, set GATEWAY_EXTRAS to an absolute path to a trusted tar archive containing the extracted arm64 packages for dnsmasq, isc-dhcp-client, curl, conntrack and their dependencies.

```sh
bash network-config-service/lab/continuity/run.sh /absolute/path/to/router-fixture
```

The two isolated VMs each use two vCPUs. The gateway has 1536 MiB RAM and the provider and VPN hub has 768 MiB. They communicate over two virtual links. The gateway runs network-config-service and portal-service under systemd with simulation disabled. The provider fixture uses the arrival interface of a guest UDP heartbeat to steer the return route for the /32. This models a provider routing service and runs only in the lab.

Each run saturates the gateway CPUs and alternates two complete upstream packet drops with two carrier losses. After every cut and restoration, the slowest original socket in each group must advance past the group's previous high-water mark. The test opens 256 guest TCP connections behind one allowed MAC and IP and 64 TCP connections over one site tunnel. It checks denial for an unregistered IP and an invalid room credential before and after the cycles. The guest is authorised once through the portal allowlist. No Wi-Fi radio is involved.

The casting proxy uses a synthetic authorisation service. A virtual receiver on VLAN 30 verifies continuous MPEG-TS bytes on a single HTTP response with a four-second starting buffer. A separate player model checks one-second TV segments on both paths with a three-second starting buffer. These checks cannot certify physical receivers, Cast or AirPlay playback, DRM, or a live headend. Observed line changes include polling delay and can precede TCP retransmission. Repeated failures can deliberately delay failback to avoid flapping.

The runner prints the private scratch directory for edge.log and peer.log and removes disposable disks and keys on normal exit. It uses the existing fixture and leaves the Aurora image unchanged.
