# Our gateway next to Meraki and UniFi

Checked on 2026-12-23 against recordings of a Meraki dashboard, [Meraki's documentation](https://documentation.meraki.com/) and Ubiquiti's posts on [UniFi Network 11](https://blog.ui.com/article/introducing-unifi-network-11) and [9.0](https://blog.ui.com/article/unifi-network-9-0-built-to-scale). Both cover a whole company network, including their own switches and access points. We cover the gateway and what a hotel runs on it. The Meraki and UniFi columns come from those pages and recordings, not from testing the products.

## Gateway

| Feature | Meraki | UniFi | Here |
|---|---|---|---|
| Status light, port picture, port health | Yes | Yes | Yes. [Device and ports](DEVICE_STATUS.md) says what is wrong and what to try |
| Internet speed of answer and loss over time | Yes | Yes | Yes, 24 hours in ten-minute steps |
| Command line in the browser | Not checked | Not checked | [Yes](CONSOLE.md#command-line), with the same checks and undo as the pages, and a [root shell](CONSOLE.md#system-shell) for administrators |
| Backup internet, load sharing, health checks | Yes | Yes | Yes. SD-WAN rules choose the line for a network, port, address list, or a guest’s app or website, and can leave a line whose delay, jitter or loss is too high |
| A Wi-Fi password for each room or person | [Yes, from a RADIUS server](https://documentation.meraki.com/Wireless/Design_and_Configure/Configuration_Guides/Encryption_and_Authentication/IPSK_with_RADIUS_Authentication) | Not checked | Yes, with the RADIUS server built in. TP-Link Omada has [its own version](https://support.omadanetworks.com/en/document/13178/). [Limits](PROPERTY_NETWORK_AND_CASTING.md#a-wi-fi-password-for-each-room) |
| Mobile or Wi-Fi hotspot as backup | Yes | Yes | [An Android phone or a modem over USB](PROPERTY_NETWORK_AND_CASTING.md#backup-internet-over-usb), or a 4G or 5G router on a port. Not a Wi-Fi hotspot. Not tried with a real phone yet |
| VLANs, address pools, DHCP options, reserved addresses, DNS, static routes | Yes | Yes | Yes. [One form](PROPERTY_NETWORK_AND_CASTING.md#one-form-for-each-network) for each network, a list of leases, and one table of every route |
| Joined ports (LACP or a spare cable) | [No, not on the MX](https://documentation.meraki.com/MX/Networks_and_Routing/MX_Layer_2_Functionality) | Not checked | Yes, for the ports to the switch |
| Multicast TV between networks | [No, not on the MX](https://documentation.meraki.com/General_Administration/Other_Topics/Multicast_support) | [From an internet line](https://help.ui.com/hc/en-us/articles/14957610078615-UniFi-Gateway-IGMP-Proxy-IPTV-) | Yes, listed channels only, with a live list of what is watched |
| OSPF, BGP | Yes | Yes | Yes, for IPv4 |
| Firewall between networks | Yes | Yes, by zones | Yes. Ordered policies with hit counts, [zones, service groups, hours and end times](SECURITY_GATEWAY.md#zones-hours-and-temporary-access). Networks are closed to each other unless opened |
| Port forwarding, source NAT, one-to-one addresses | Yes | Yes | Yes, for each internet line |
| App control, threat blocking, isolation | Yes | Yes | Yes. [Security gateway](SECURITY_GATEWAY.md) |
| Speed limits | Yes | Yes | Yes, per device, code, plan and port, with data allowances and busy hours |
| Speed test, monthly use of each line | Yes | Yes | Yes. [Line use and speed](CONSOLE.md#line-use-and-speed) |
| Country blocking, safe search, decoy addresses | Yes, no decoys | Yes | Yes |
| Every device in one list, unknown ones marked | Yes | Yes | Yes, without the maker of each device |
| Ping, route trace, name lookup, device and route tables | Yes | Yes | Yes |
| Packet recording | Yes, full packets | Yes | Headers only, because this is guest traffic |
| VPN between sites, VPN for staff | Yes | Yes | Yes. WireGuard for staff and our own hotels, [IPsec](PROPERTY_NETWORK_AND_CASTING.md#ipsec-links-to-other-makers-firewalls) (IKEv2 with a shared key) for other makers' firewalls. Not tried with a real one yet |
| A spare device that takes over by itself | [Yes](https://documentation.meraki.com/SASE_and_SD-WAN/MX/Design_and_Configure/Deployment_Guides/MX_Warm_Spare_-_High_Availability_Pair) | Yes | [Yes](SITE_CONTINUITY.md#a-spare-device), with a live copy of the hotel's data as well as the settings. Tried on two simulated devices, not on real ones |
| Trial changes that undo themselves | Partly | Partly | Yes. Every change reverts after two minutes unless confirmed |
| Settings export and import, change history | Yes | Yes | Yes, and [any of the last 40 versions](PROPERTY_NETWORK_AND_CASTING.md#go-back-to-an-earlier-version) can come back |
| PPPoE, and a 4G or 5G router as backup | Not checked | Not checked | [Yes](PROPERTY_NETWORK_AND_CASTING.md#automatic-wan-selection). Tried with a simulated provider, not a real one |
| Restart and factory reset button, console, management port | Yes | Partly | Yes |
| Works without the cloud | Partly | Yes | Yes |
| A broken gateway’s settings on a new one | Not checked | Not checked | [Yes, with one command](AURORA_COMMAND.md), with guests, rooms and media. Tried in an emulator, not on real hardware |

## Many sites

| Feature | Meraki | UniFi | Here |
|---|---|---|---|
| All sites in one place, limited per person | Yes | Yes | Yes |
| Settings sent to many sites | Templates | Yes | Guest Wi-Fi, TV channels, images and [security standards](FLEET.md#standards). Not ports or addresses |
| Alerts by region or client to email, Slack or Teams | Yes | Yes | Yes. [Alert rules](FLEET.md#alert-rules) |
| Updates to a few sites first | Yes | Yes | Yes, for settings and [system updates](FLEET.md#system-updates) |
| A pretend client that tests the network each hour | Not checked. [Juniper](https://www.juniper.net/documentation/us/en/software/mist/mist-aiops/topics/concept/marvis-minis-wireless.html) and [HPE Aruba](https://www.hpe.com/int/en/products/networking/user-experience-insight.html) have one | Not checked | Yes, [with the sign-in page](PROPERTY_NETWORK_AND_CASTING.md#a-pretend-guest). Over the cable only, so it can't test Wi-Fi |
| Restarts stuck equipment by its switch port | Not checked. [Juniper](https://www.juniper.net/documentation/us/en/software/mist/mist-aiops/topics/concept/marvis-actions-switches.html) does | Not checked | Yes, [access points and powered Chromecasts](CONSOLE.md#restart-by-the-socket), on switches of any brand with SNMPv3 |
| Finds access points that copy the hotel's Wi-Fi name | [Yes](https://documentation.meraki.com/MR/Monitoring_and_Reporting/Air_Marshal) | Not checked | [Read from Meraki](CONSOLE.md#wi-fi-radio), with an alert. Not tried with real access points |
| Finds a second address server and closes its port | Not checked. [Juniper](https://www.juniper.net/documentation/us/en/software/mist/mist-aiops/topics/concept/self-driving-marvis-actions.html) does | Not checked | Yes, [every five minutes](PROPERTY_NETWORK_AND_CASTING.md#a-guests-own-router), on switches of any brand with SNMPv3 |
| Finds unused and too wide firewall rules, and narrows them | Not checked. [Palo Alto](https://docs.paloaltonetworks.com/strata-cloud-manager/navigation/policy-optimizer) does | Not checked | Yes, [by service](SECURITY_GATEWAY.md). Apps nobody uses can be blocked for a whole network |
| Guest speeds that follow what the line can carry | Not checked | Not checked | Yes, [every five minutes](CONSOLE.md#speeds-that-tune-themselves), by use and delay |
| Lists what was fixed without anyone | Not checked. [Juniper](https://www.juniper.net/documentation/us/en/software/mist/mist-aiops/topics/concept/marvis-actions-overview.html) does | Not checked | Yes, [counted by month and across hotels](CONSOLE.md#fixed-by-itself), with an estimate of the staff time |
| Undoes a kept change when guests suffer from it | Not found | Not checked | Yes, [for half an hour after each change](PROPERTY_NETWORK_AND_CASTING.md#watched-changes), by guest test, internet and Chromecasts |
| Finds a network missing on a switch, and adds it | Finds it [between its own switches](https://documentation.meraki.com/MS/Port_and_VLAN_Configuration/VLAN_Mismatch_Alerts_for_Meraki_Switches). [Juniper](https://www.juniper.net/documentation/us/en/software/mist/mist-aiops/topics/concept/marvis-actions-switches.html) finds and repairs | Not checked | Yes, [on any switch with the standard VLAN list](PROPERTY_NETWORK_AND_CASTING.md#a-network-missing-on-a-switch) |
| Says when a line or address range will be full | Not found. [Palo Alto](https://docs.paloaltonetworks.com/strata-cloud-manager/getting-started/insights-scm/capacity-analyzer) does for its firewalls, with a premium licence | Not found | Yes, [lines, addresses, storage and switch power](CONSOLE.md#what-fills-up-next) |
| Tries to break in by itself | Not checked. [Cymulate](https://cymulate.com/solutions/network-segmentation/) and [SafeBreach](https://www.safebreach.com/blog/zero-trust-segmentation-validation) sell it separately | Not checked | Yes, [each hour from every guest network](PROPERTY_NETWORK_AND_CASTING.md#break-in-attempts). Simple attempts only |
| Faults with one cause across sites | Internet outage page | Partly | Yes. Region, version and hub faults |
| AI help | Yes | Yes | Yes. [Gateways](FLEET.md#gateways-and-the-assistant), with evidence for each answer. It can't change anything |

## What only we have

Casting with a [quality score and a real test for each room](CONSOLE.md#casting-quality-and-tests), live TV with [earlier programmes](CONSOLE.md#earlier-programmes), an [emergency message](CONSOLE.md#emergency-message) on every screen, room tablets, guest sign-in linked to the hotel booking system, and TV and iPad setup by serial number or MAC address, all on the same box as the gateway. Rooms are also [tested and tidied between guests](CONSOLE.md#ready-for-guests).

Because one box sees all of it, one [line of time](CONSOLE.md#what-happened) shows a threat, an offline Chromecast and a guest's arrival together, and [automations](CONSOLE.md#automations) act across them.

## Not covered

- **Settings of switches and access points.** We [read them](CONSOLE.md#switches-and-access-points) over SNMP and can restart what a socket powers, switch it off, [keep it to a timetable](PROPERTY_NETWORK_AND_CASTING.md#sockets-with-a-timetable) or add a missing VLAN. On Meraki access points we can also [change a channel](CONSOLE.md#wi-fi-radio). Nothing else changes from here. Our [map of Wi-Fi coverage](CONSOLE.md#wi-fi-coverage) is an estimate with only the walls you draw and the floors you join, so it doesn't replace a site survey. Use the brand's own console beside ours.
- **A sandbox for unknown files.** We know each [downloaded program by its fingerprint](SECURITY_GATEWAY.md#downloaded-programs), but never run one to see what it does.
