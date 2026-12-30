# Offline gateway integration test

Run `bash os-image/tests/gateway/run.sh` from the repository root on a Docker workstation. Image builds use the package registries. Disk preparation and QEMU run with Docker networking disabled. The guest has no external NIC, host filesystem mount, SSH port or bridge. No host network administration rights are required. Never run the individual guest scripts on the workstation or a deployed appliance.

The runner prints a temporary directory for the disk and serial log. Allow several GB for the build and the disk. A run includes the real 120-second confirmation interval. A successful run exits zero and prints `LAB all checks passed`. Inspect `gateway.serial` for errors. The guest powers off and discards the snapshot after each run. Remove the temporary directory after reviewing the log. The optional `GATEWAY_BASE` and `QEMU_IMAGE` settings accept trusted local Debian amd64 and QEMU runner image names.

The guest boots Debian with the repository’s network and portal services under systemd. The test calls their Unix sockets. Linux virtual Ethernet pairs connect the gateway to private network namespaces.

| Gateway | Test peer | Verification |
| --- | --- | --- |
| port1 | WAN DHCP server at 192.0.2.1 | Default route, reachable TCP service, masquerading without return routes |
| port2 | Guest DHCP client | Custom /23, redirect, authorisation, WAN access and PMS isolation |
| port3 | IPTV trunk | Two separate 802.1Q clients on VLAN 30 and 320, bidirectional isolation |
| port4 | PMS router | Static next hop to 10.99.0.10 |
| port5 | Management | Explicit TCP allow and default deny to PMS |
| port6 | LAN client | Bounded DHCP pool, WAN access and explicit deny |

With the portal stopped the test loads the early boot policy against the custom guest network. It then applies a temporary configuration removing the route and management grant and moving both VLANs onto port6. It leaves the change unconfirmed, checks the system-generated audit entry and original configuration revision, verifies VLAN parent links and repeats reachability checks.

This tests the gateway services and Linux data path. It does not test the production installer, physical NIC assignment, external switches, or a hotel headend.

## Persistent gateway settings

Run `bash os-image/tests/gateway/run.sh --persistence` for three cold boots of one disposable disk. Four virtual PCI Ethernet adapters are each connected to an isolated QEMU hub. The test installs the custom OS udev rule and port naming helper, verifies port identities and the management assignment, and saves a draft on the first boot. It checks the original live settings before applying and confirming on the second boot. The third boot verifies the kernel addresses, VLAN, route, firewall, DHCP server configuration and confirmation history. The serial logs are named `draft.serial`, `confirm.serial` and `verify.serial`.

## Firewall, NAT, VPN and multi-WAN across reboots

Run `bash os-image/tests/gateway/run.sh --live` with the same prerequisites. The four boots reuse one private test disk with no external NIC. Keep the disk private and discard it after reviewing the serial logs. It contains disposable WireGuard keys.

| Serial log | Expected result |
| --- | --- |
| `install.serial` | The production service applies and confirms a dual-WAN plan. Two isolated ISP peers report the translated source addresses they actually see. |
| `verify.serial` | A different boot ID, the same revision, full plan and gateway public key, and passing traffic checks without submitting another plan. |
| `trial.serial` | An unconfirmed change moves an allowed TCP port, removes a VIP, adds a WireGuard peer and creates VLAN 321. The guest verifies the changes before shutdown. |
| `recover.serial` | The system logs recovery against the trial ID. The trial peer and VLAN disappear from Linux, and the original policy passes the same traffic checks. |

Each full pass obtains guest and staff DHCP leases, tests both VLANs and cross-VLAN denial, and checks allowed and rejected TCP connections. It exercises a source-restricted VIP, a staff WireGuard client and an authenticated guest. It then drops upstream traffic with carrier up, restores it, drops carrier and restores it again. The original guest authorisation must still work on each path. VIP and tunnel access are rechecked on return to the primary.

Timings end at the first observed successful new guest TCP connection after the monitor reports the expected uplink. Polling every 500 ms adds delay. An existing TCP stream may still break when its public IP changes. Run the default test separately for the real confirmation timeout, WAN DHCP and static route.
