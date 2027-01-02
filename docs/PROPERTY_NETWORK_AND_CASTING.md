# Property networks and casting

## Gateway and ports

Open **Network** for ports, networks, DHCP, DNS and routes, and **Security** for policies, NAT, SD-WAN and VPN. Edits collect in one bar at the bottom of the page. **Review** lists each change in plain words before you apply it. Keep the management path available while confirming an appliance change. The existing trial and automatic revert workflow covers the new fields. Localhost uses the simulator. Its preview does not configure the host network.

- Each LAN, management and IPTV access network and each tagged IPTV network can have a separate DHCP pool and lease. Only enable a pool if this appliance should serve DHCP on that segment. The gateway has the first usable address unless you [choose another](#one-form-for-each-network). A VLAN can carry a guest, private or TV network. A private VLAN takes the options of any other network.
- Each Guest Wi-Fi interface has a separate dnsmasq scope. Customising its range and lease leaves one DHCP owner. When customisation is off, automatic guest DHCP remains enabled. Deploy the matching portal service and network service together.
- **Address lists** and **Policies** let staff reuse named IPv4 address lists and populate a rule from a service preset. The rule stores the actual protocol and port. An allow from management stays inside the selected PMS, LAN or IPTV subnet. WAN blocks require an enabled internet path. Existing sessions may continue.
- **Port forwarding** (Security → NAT and port forwarding) lets the internet reach one device, such as a camera recorder. Fill in **Allowed from** so that only known addresses can connect. The target can be on the staff, private, booking system or TV headend network, never the guest network, and needs a fixed address. With more than one internet line, choose the line it arrives on.
- **Test and capture** runs checks on the gateway and changes nothing:
  - **Look up a website name** shows the addresses the gateway gets.
  - **Connected devices and routes** lists addresses, MAC addresses and ports the gateway sees now.
  - **Record traffic** saves up to 60 seconds of one port for Wireshark. Every packet is cut right after its header, so no page, name or password is saved. The file still holds device addresses, so delete it when done. One recording runs at a time, and each is in the audit log.
- **Test connection** sends four pings from the gateway and lists the routers on the way. It works while a change waits for confirmation. No reply does not prove a fault, because some hosts ignore pings.
- **Export** saves the active gateway settings as a file. **Import** checks a file on the gateway and opens it as unsaved edits for review. Nothing is applied until you apply it. The file must list the same physical ports. It holds network addresses, so store it safely.
- **Websites guests can open before sign-in** lists up to 64 names per guest port, such as a payment page. Each name includes its subdomains. The gateway learns addresses from its own DNS answers and opens TCP 443 only, never private addresses. Other sites on the same shared server become reachable too. Only names looked up through the gateway open.
- **DNS** lists which name servers each network uses. It also sets up to three DNS servers for guests and points hotel names at servers inside the hotel. Changing it restarts the guest network for a few seconds, under the usual two-minute confirm or revert.
- **DHCP options** (Network → DHCP) send extra settings by option number, such as a time server or an access point controller. A reserved address always goes to the same device. See [DHCP servers](#dhcp-servers).
- **Policies** are checked from top to bottom and the first match decides. Networks stay closed to each other unless a policy opens them.
- **Source NAT** (Security → NAT and port forwarding) sends a network out from its own public address.
- **SD-WAN** chooses which internet line a network or service uses. A rule can fall back to another line or never leave the chosen one. It needs two or more internet lines. On a guest network a rule can name apps and websites, such as films on the cheaper line. The guest DNS learns their addresses as devices look them up, so:
  - an app rule always falls back to another line, and takes up to five minutes to act fully after a network change
  - a device that uses its own private DNS is not matched
  - two apps that share an address use the same line
- **SD-WAN by quality.** Set the most delay, jitter and loss a line may have. A line over its limit is left while another is better, and used again once it recovers. When every line is over, all stay in use.
- **VPN** uses WireGuard on UDP 51821. Create one profile for each person and device, and choose the networks it can reach. The private key is shown once. **Linked sites** join another hotel or a head office. IPsec and shared-key VPNs are not supported.
- **Pre-login HTTPS passthrough** permits TCP 443 to explicit public IPv4 addresses on the guest WAN path before authentication. Leave it blank unless a dedicated endpoint is needed. Shared IPs permit access to all services on that address and port, outside plan limits. This does not open other room networks. Wi-Fi plans and per-device shaping still govern authenticated clients.
- **Routes** shows [every route](#routes). It can also distribute traffic for a static destination across two on-link routers with equal weights using [networkd multipath routes](https://man7.org/linux/man-pages/man5/systemd.network.5.html). Both routers need a usable path. Keep next hops outside DHCP pools. Those destination-specific routes stay fixed. Automatic health checks apply to the multi-WAN default route. The fenced active/passive VM pair in `os-image/ha` covers appliance ownership separately.

## One form for each network

**Network → Networks and VLANs → Add network** has every setting in one form. Click a network later to change any of them.

| Part | What you choose |
|---|---|
| Type and name | Guest, private, TV or container network, and whether it is on |
| Interface | The port, and its VLAN number. Whether devices on that port need no VLAN number. **Bridge**: other unused ports that join the same network |
| Addresses | The network, and the **default gateway**: this device's own address there |
| DHCP | On or off, first and last address, lease time, name servers, and **Only known devices may connect** |
| Internet and NAT | Internet on or off, NAT on or off, the public address it leaves as, and a speed limit for the whole network |
| Hotspot | Guest networks only: the captive portal, the **service area**, and websites that open before sign-in |
| May open connections to | Each network you tick becomes a policy |

- **Bridge.** A plain device on a bridged port joins this network only. It can't reach another VLAN, even if it sends that VLAN's number. The bridge starts from a port that carries VLANs. Changing it interrupts the networks on that port for a few seconds.
- **Service area.** It is saved once you keep the change. If you close the page before that, choose the area again.
- **Only known devices** are the ones with a reserved address. Any other gets no address and reaches nothing past this network. Two devices on the same switch can still reach each other, and someone can copy a known device's hardware address. For proof of who connects, use [802.1X](#devices-that-sign-in-with-a-name-8021x).
- **Speed limit** is for all devices together. Guest networks share a budget between guests instead.

- **Also answers on.** Up to eight more addresses of this device in the same range, for equipment that still points at an old router. Private networks only. They move to the spare device with the rest.

This device never takes its own address on an inside network from another DHCP server. Whoever runs that server could then give it an address in your guest network and draw the guests' traffic to themselves. To join a network that already has a DHCP server, leave DHCP off, choose a **default gateway** address outside that server's range, and reserve it there.

### DHCP servers

**Network → DHCP** has a row for each network: whether its server runs, the range, how much of it is in use, the lease time and who may connect. A network where you ticked DHCP is in the list at once.

- **Add DHCP** starts a server on a network that has none, or makes a new network with one.
- **Addresses in use** shows who has an address and for how long. Click a device to give it a name, always give it this address, or let it into a guest network without signing in.
- A guest network keeps leases for 4 hours unless you choose otherwise. A new private or TV network keeps them for 1 day.
- A phone often makes up its hardware address, and the page says so. A name or reserved address stops fitting when it makes up a new one.
- After this device restarts, private networks list a device once it renews its address or sends traffic.
- Guests ask this device for website names. Other networks get the internet line's own name servers, unless you set some.

### Routes

**Network → Routes** lists every route: internet lines, each hotel network, static routes, VPNs and what other routers told this device. Each row says whether it is in use.

- Type an address to see which way traffic to it goes.
- **Add static route** sends a destination to a router on any network except a guest one, or on an internet line with a fixed address. You can name a route and switch it off without deleting it.
- A route can also **block** a destination: what goes there is dropped, whatever other route exists. Use it to keep private addresses from leaving on an internet line.
- A route only shows the way. A policy still decides who may use it.

`network-config-service/test/network-sockets.sh` checks the gateway address, bridge, DHCP, known devices and speed limit with a real kernel and real clients.

## Switches on each network

**Network → Networks and VLANs** has four tick boxes on every network. They apply together, with the same two-minute confirmation as any other change.

| Tick box | When it is off |
|---|---|
| Network is on | Nothing on it can connect. Its settings are kept |
| DHCP | Devices need a fixed address or another DHCP server |
| Captive portal | Everyone who joins a guest network goes straight online. Blocked devices stay blocked |
| NAT | Devices keep their own addresses. The internet provider needs a route back |

Ticking **Captive portal** on another kind of network makes it a guest network, and its devices can no longer reach other networks.

**Guest gateway → Service areas → What guests get on each network** follows each guest network to its service area, sign-in page, plans and codes, and says what would stop a guest.

## Automatic WAN selection

Set another unused port to **Internet**. Each line can get its address in any of three ways, and any mix can share the load or stand in for each other:

| Address | Use it for |
|---|---|
| Automatic from the provider (DHCP) | A provider's modem, or a 4G or 5G router as the backup |
| Username and password (PPPoE) | DSL and many fibre lines. Add the provider's VLAN if they gave a number |
| Fixed address | A business line with its own addresses |

A PPPoE password is kept on the device, never in the settings or an exported file. After moving settings to another device, enter it again. **Interfaces and IPs** says when a provider refuses the password, doesn't answer, or gives an address that clashes with a hotel network. Two lines must not give addresses from the same network, so change one modem if both use 192.168.1.x.

Give each line a trusted TCP address to check through that provider. Choose a target beyond the gateway if upstream connectivity matters. An outage of that endpoint counts as a path failure. A successful TCP connection does not verify DNS, TLS or application content.

- Set both links to tier 1 for sharing. Weights of 3 and 1 aim for a 3-to-1 split across many independent routes. Linux hashes flows, so one transfer or a small sample can favour a single provider. Use tier 2 for a standby link. The lowest healthy tier wins.
- Aurora checks both the source IP and interface using a resident Python 3 sampler. Allow about four TCP connections per second per WAN to a nearby, stable endpoint. A round targets 250 ms between starts with a shared 350 ms timeout. Slow rounds finish before another starts. Scheduling, route updates and concurrent gateway edits can add delay.
- One successful check activates a new link. Loss of carrier or the configured source address withdraws it on the next sample. Two consecutive TCP failures withdraw an unresponsive path. Three consecutive successes readmit it. A sampler error keeps the last installed routes and triggers a retry. When every path fails, Aurora removes its managed default and keeps checking each provider.
- Changing the default route leaves local DHCP leases, Wi-Fi grants, casting sessions and local IPTV feeds in place. Existing Internet streams can reconnect if the public address changes. Services hosted upstream still require a working provider.
- Reserve IPv4 routing tables and rule priorities 12401 through 12407 and the main-table default with protocol 196 and metric 42 for Aurora. Avoid competing default routes. Preserve the management network. Use upstream-independent DNS reachable through both paths.
- Verify **Live topology** during the trial and confirm only after testing guest traffic. The map reads active interface state, negotiated speeds, counters, VLANs, DHCP scopes and WAN checks every four seconds. Rates are differences between samples. Counter resets and missing telemetry show a dash. Traffic drops are cumulative. The simulator displays configured connections only. History records changes to the set of routing paths.
- A new WAN or guest role now adds a segment. To move the only uplink, review addressing and all rules or routes referencing the old port before removing it. Internet block rules follow every provider.

### Backup internet over USB

An Android phone or a USB modem can stand in when every other line is down.

1. Connect the phone to a USB port on the device and turn on **USB tethering** on the phone. For a modem, just connect it.
2. **Network → Interfaces and IPs** says that something is connected. Choose **Use as backup internet**. You can also add the line first, under **Security → SD-WAN**.
3. Review, apply, and keep the change.

The line stays in the settings while nothing is plugged in, and is used again by itself when the phone or modem returns. An unplugged backup shows as a problem under **Device and ports**. Until somebody chooses it, a USB adapter gets no address and nothing passes through it.

- It starts after every other line. Change **Priority** to use it sooner.
- While it waits, it is checked every ten seconds, which uses less than 100 MB of mobile data a month. In use, it is checked four times a second like any line.
- The nightly speed test skips it. A test you start yourself runs, and can use several hundred MB.
- One at a time. A second USB adapter stays closed.
- iPhones don't work, nor do modems that need commands to connect (QMI or MBIM), nor a phone's Wi-Fi hotspot. Use a 4G or 5G router on a port instead.
- Mobile providers rarely give a public address, so port forwards and VPN connections from outside usually can't come in over this line.
- With a [spare device](SITE_CONTINUITY.md#a-spare-device), the phone or modem has to be moved to the device that took over.

Checked with a simulated phone that is plugged in and out. Not yet tried with a real phone, modem or mobile network.

## Watched changes

A change can look fine to the person who made it and still take the internet from guests. For half an hour after every network change, this device compares the hotel with the time just before it. **Network → Change history** shows the result beside each saved version.

A change made something worse when:

- a guest network that worked before fails its [test](#a-pretend-guest) twice in a row, a break-in attempt included
- no internet line works for three minutes
- 30% of the Chromecasts, and at least three, stop answering for five minutes. TVs don't count, because guests switch them off

**Review** then asks whether to go back. **Review → Automatic actions → Undo a network change that makes something worse** does it without asking. It starts off.

- After going back it checks that this helped. If it didn't, the change was not the cause, and Review offers to put it back.
- If no internet line works with the earlier settings either, the change stays in force.
- It goes back at most twice a day. Settings that someone chooses again after that stay.
- A full address list is never blamed on a change. What wasn't known before the change shows as **Not compared**.

If a change closed something on purpose, such as moving the Chromecasts away, it may be undone. Choose the same settings again and they stay.

## Go back to an earlier version

**Network → Change history → Saved versions** keeps the last 40 network changes that someone confirmed, and what the hotel had before the first. **Go back to this** opens the old version for review with the differences listed. Applying it works like any change: it undoes itself after two minutes unless someone keeps it. The versions are part of a complete backup. Passwords and keys are not in them. The device keeps the ones it was given, so an old VPN or PPPoE line works again on the same device. On another device, enter them again.

## A pretend guest

**Network → Guest test** shows the latest result and the last 48 samples for each guest network. A full check runs after startup, hourly and 25 seconds after port settings change. **Test now** requests another full check. Failed visits get a second attempt after 20 seconds. The gateway schedules follow-ups for affected networks with local DHCP after one minute, five minutes, then every 15 minutes until verified. Each network keeps its own timestamp. A follow-up cannot refresh an untouched network.

The probe checks the assigned address against the pool and verifies the DHCP server, router, mask and DNS options. It also checks name resolution, available leases and whether guests can connect to the appliance’s staff ports. It releases its address after a normal visit.

### Break-in attempts

After each test the pretend guest does what an attacker on the guest Wi-Fi would do, without signing in. **Network → Guest test** counts the attempts and shows what got through:

- **Internet without signing in**, through the ports that tools for going around a sign-in page use, and through name lookups.
- **Inside doors of this device** on every network: remote support, the staff console, the database, the spare device's copy and monitoring.
- **TVs, Chromecasts and staff devices** this device has spoken to lately, up to 24 in all, on seven common ports. A network you opened to guests with a firewall policy is left out.
- **Staff controls**, asked once with a forged address that pretends to be the console.

It opens a connection and hangs up. It sends no attack, guesses no password and leaves the decoy address alone. Anything that gets through raises the usual alert. It can't test guests against each other on one access point, a stolen password or a fault in a TV, so it doesn't replace a specialist's test. It needs a new appliance image.

### What it can't test

- It is plugged into this device, so it can't tell whether an access point or a switch works.
- It never signs in, so it can't test codes, room sign-in or speed after sign-in.
- It uses one address on each network for a few seconds.
- A network that could not be tested shows as **Not tested**, never as working.
- On a captive network, the probe expects the redirect for that network’s gateway and requests the local sign-in page. It checks pre-login TCP access to a fixed destination on port 443, skipping explicit pre-login IP exceptions. If both test destinations are exempt, that check is unverified.
- On an open network it sends a certificate-verified HTTPS HEAD request to 1.1.1.1. It accepts success or redirect status without following the redirect. A site blocking that destination can fail this check even if other websites work.
- The appliance uses TCP checks against 1.1.1.1 and 8.8.8.8 to distinguish a missing uplink from a guest path failure. When neither answers, a blocked connection cannot establish isolation. External DHCP, missing evidence and results older than 75 minutes also appear as unverified. A coverage warning alone cannot clear a confirmed failure.
- These tests start at the gateway. They do not check the access point, switch, guest credentials, post-login speed or actual device rendering.

### Casting and IPTV confirmation

Volume-only Cast replies, missing session identifiers and ambiguous foreground apps cannot confirm a checkout or start a diagnostic clip. A live receiver refreshes its app list periodically and after incomplete replies. A pending stop applies only to the previously recorded receiver, room and session. Device-specific account logout still needs receiver or broker confirmation.

**IPTV → Playback** counts reported player recoveries over the last hour separately from starts and backup switches. Time starts at the automatic player retry, excluding detection time. Compatible TV players report a fresh presented frame after playback resumes. Radio players report a moving media clock and increasing decoded audio bytes where available. Clock-only reports are labelled separately. None of these observations verifies the physical display or speaker. Guest-initiated language changes do not count. Measurements are in memory and expire on service restart.

Update the hub before the hotels. An older hub refuses the reports of a hotel that sends this check.

### A guest's own router

A guest who plugs a router into the wall can give other rooms wrong addresses and take their internet away. Every five minutes this device asks for an address on each network it serves and looks for an answer that isn't its own. It also notices its own question coming back, which means a cable loop or two networks joined by mistake. **Network → Guest test** shows what was found.

It asks once the way a phone does, from no address, because many routers ignore a question from an address they don't know. It asks again from its own address, which shows a loop.

**Review** asks what to do: switch off the socket, keep it as the hotel's own, or leave it. **Review → Automatic actions → Switch off the socket of a guest's router** does it without asking, on guest networks only. The socket stays off until someone decides.

It needs a watched switch with SNMPv3:

1. On the switch, give its SNMPv3 user write access to `ifAdminStatus` (`1.3.6.1.2.1.2.2.1.7`).
2. Under **Network → Switches and access points**, open the switch, press **Change** and tick **May switch off a socket with a stranger's router**.

- A socket is never switched off when another switch, an access point or a hotel device is behind it, or more than five other devices.
- At most three sockets on one switch are switched off by themselves in an hour.
- A router on the hotel's Wi-Fi has no socket of its own, so it is only reported.
- Removing the switch from the list switches its sockets on again.

## Sockets with a timetable

Sockets in meeting rooms, offices and at desks can be off when nobody should use them. Under **Network → Network assets → Sockets with a timetable**, press **Add timetable**, choose the switch, its sockets, the days and the times. A night counts as the day it starts on. Times follow the hotel's time zone.

The switch has to be read with SNMPv3, and that user needs write access to `ifAdminStatus`, as above.

- A socket stays on when it leads to this device, another switch, an access point, or one of the hotel's TVs or Chromecasts, or when more than five devices use it. The page says which one it is.
- Leave out the sockets of the spare device, the headend, cameras and door locks. This device can't know what those are.
- A socket that someone switches on at the switch stays on until the next time. One that was already off is never switched on.
- Deleting or stopping a timetable switches its sockets on at once. If the console stops, they come on by themselves within about 15 minutes. A switch that doesn't answer is asked again every minute.
- Most switches also stop giving power to a socket that is off. Some don't, so try it before you count on it to save energy.

Not tried with a real switch, only with a pretend one.

## A network missing on a switch

A network needs its VLAN on every socket between this device and the access point. One forgotten socket gives a floor Wi-Fi without internet, and the switch reports no fault.

Every five minutes this device compares its own VLANs with what each switch socket carries, and names where one is missing: on the way to this device, between two switches, at one access point when most others have it, or on every switch. It must be missing twice before **Review** asks what to do: add it, or leave it. **Network → Switches and access points** shows every network.

To add it from here, the switch needs SNMPv3:

1. Give its SNMPv3 user write access to `dot1qVlanStaticEgressPorts` (`1.3.6.1.2.1.17.7.1.4.3.1.2`).
2. Open the switch, press **Change** and tick **May add a missing network to a socket**.

**Review → Automatic actions → Add a guest network that is missing on a switch** does it without asking, and starts off.

- Only guest networks are added without a person. Staff, TV and camera networks always wait for one.
- It only adds, and only a VLAN this device sends out. **Undo** removes only what it added.
- It reads the socket again just before and after. At most five changes on one switch in an hour, and three tries for one socket.
- The switch may forget the change when it restarts. Save it on the switch too.
- A switch that doesn't offer the standard list shows **Not known**. Some brands only have a list of their own.

## Networks for containers

Software of your own can run on this device, such as a link to the property system or a door lock server. Each piece runs in a container, and each container is on a network the gateway protects.

1. **Network → Networks → Add network → Container network.** Give it a name. The addresses are filled in, and it needs no port, VLAN number or bridge. Tick what it may do: use the internet, share the hotel's address (NAT), open connections to other networks.
2. **Review and apply**, like any other network change.
3. **Network → Containers.** Open the container, choose the network, tick **Container is on** and save.

A container gets the next free address, or the one you type. It keeps that address, so a policy can name it. Everything it sends passes the gateway: policies, port forwards, source addresses, speed and inspection work as they do for a private network. Until a policy allows it, other networks can't reach it. Containers can't reach each other either, even on one network. Put two that need each other on two networks and add a policy.

When you change the network of a running container it stops for a few seconds, and its data goes with it. If the addresses of a network change, its containers say **Its network has other addresses now**. Open one, save it, and all of them on that network move together. If the network is removed, they say so and stay cut off until you choose another.

After a power cut the containers that were on come back by themselves, and the others stay off.

An engineer has to approve each image once, on the device: see [Custom containers](SERVICE_CONTAINERS.md#custom-containers-on-the-installed-appliance). Only property administrators can change a container here.

Not possible: a guest network or a TV network for containers, DHCP, IPv6, or a container on a network that also has cables. Containers run on the device they were approved on. A [spare device](SITE_CONTINUITY.md#a-spare-device) needs its own approval, and that has not been tried.

How it works: `port8` and `apps` are the two ends of one virtual cable. The gateway treats `port8` as a shared port. Docker puts containers on the VLANs of `apps` with macvlan in private mode, which adds no firewall rules or address translation of its own. The test with a real Docker and firewall is `network-config-service/test/containers.sh`.

## Joined ports (LAG)

Several cables to one switch can work as one link, so a pulled cable or a failed socket doesn't take every network down.

1. Under **Network → Interfaces and IPs**, open the **Shared (VLANs)** port and tick the unused ports to join.
2. Choose how they work together:
   - **All at once (LACP).** Set up the same ports as one LACP group on the switch first. One device still gets at most the speed of one cable.
   - **One at a time.** Works with any switch. The other cables are spares.
3. Review and apply. As with every network change, it undoes itself after two minutes unless you keep it.

The port list shows each cable as working, a spare, not joined by the switch, or without a link. A lost cable turns the device's light to "needs attention" and raises a gateway warning. The networks stay up while one cable works. Internet ports can't be joined.

## TV multicast (IGMP)

**Network → TV multicast** has two parts. Both cover TV and private networks only. Guest Wi-Fi never gets multicast channels.

- **Keep channels running** (querier). Every minute the device asks which channels are still wanted. Switches with IGMP snooping need this, or they cut channels off after a few minutes. If another device on the network already asks and has a lower address, this one stays quiet and the page says so.
- **Pass channels to other networks** (proxy). Choose where channels come from and list their addresses. A channel crosses only while a TV asks for it. The firewall blocks every channel that isn't listed, and every sender that isn't listed when you name senders. For the [headend on this device](HEADEND.md), choose the TV network it sends to.

The page lists the channels asked for, by network and never by TV, with their speed. **Not arriving** means TVs ask but nothing comes from the headend. Channels need a TTL of at least 2 to cross networks.

IGMP snooping itself is a setting of the switch. This device has separate ports, not a built-in switch.

The service is `hotel-multicast`. Tests: `os-image/tests/test_multicast.py`, and on a real kernel `os-image/tests/multicast.sh` and `network-config-service/test/joined-ports.sh`.

## IPsec links to other makers' firewalls

**Security, VPN, IPsec links** connects the hotel to a head office, cloud or partner whose firewall can't use WireGuard. It uses IKEv2 with a shared key, and a route for each of their networks. Choose which hotel networks they can reach. Everything else stays closed, and guest networks can't be chosen. **Copy settings for the other side** gives their engineer the exact values, without the key.

The key is kept on the device, outside the settings file, and is only shown when it is made. Each link says whether it is up and, if not, why: no answer, a different key, or different settings. `network-config-service/test/ipsec.sh` checks it against a second strongSwan on a real kernel. It has not been tried with another maker's real firewall.

## Routes from other routers (OSPF and BGP)

**Network → Routes** can learn the way to other networks from a head office, a provider or a core router, and tell them about the hotel's networks. FRR does the talking. It is off until it is set up.

1. Choose OSPF for routers inside the hotel or company, or BGP for a provider, a data centre or a cloud.
2. Tick the networks the others hear about. Guest networks can't be chosen.
3. List the networks they may tell you about. Everything outside the list is refused.
4. Enter the area and key for OSPF, or each router's address, AS number and key for BGP. Then review and apply like any other change.

The page shows whether each router is connected and which routes were heard, used and refused.

- A smaller network always wins over a larger one, so a wrong or hostile router could take over part of the hotel. Pieces of the hotel's own networks, VPNs and the gateway's internal addresses are therefore refused before the list is read. So is a default route.
- The firewall lets only the named BGP routers in. OSPF is heard only on the networks you choose, and only with the key.
- Policies still decide what may pass. A learned route opens nothing by itself.
- Changing these settings restarts FRR, so learned routes are gone for a few seconds.

**Kind of area** appears when the area isn't 0. It has to be the same on every router in the area:

- **Ordinary**: the area hears every route.
- **Stub**: the area takes no routes from outside OSPF. This gateway then names the networks you share as part of the area itself.
- **Not so stubby (NSSA)**: like a stub area, but its own routers may pass networks on. This gateway does that for the networks you share.

A stub area's edge router also offers a way to the internet. It is refused like any network you didn't list, so guests' traffic stays on the hotel's own lines.

Limits: IPv4 only. OSPF keys are at most 16 characters and use MD5, which is what the standard and Debian 12's FRR offer. Routes over WireGuard links are a [setup of their own](LIVE_ROUTING.md), and a BGP router has to be on the same network or link. Tested with other FRR routers in `network-config-service/test/routing.sh`, in an ordinary, a stub and an NSSA area, and, over two IPsec links, `test/vpn-routes.sh`. Not tested with another maker's router or a real cloud.

### Over an IPsec link

Clouds and many head offices swap routes inside the encrypted link, often over two links so that one can fail.

1. On the link under **Security, VPN**, enter **This hotel's address on the link**, such as `169.254.10.2/30`. The cloud gives it to you. **Their networks** can stay empty.
2. Choose the link when you add the BGP router, or tick it for OSPF.

The link then carries whatever the routes say, so the other side has to be route-based too. The firewall still lets only the networks from your list reach the hotel networks ticked on the link, and drops packets that claim to come from the hotel. When both links offer a network, BGP is used before OSPF. In the test the second link took over in about half a minute.

## IPv6

**Network → Networks and VLANs → IPv6** gives networks real internet addresses beside their IPv4 ones.

1. Ask the provider for IPv6 with a block for the networks behind the line (DHCPv6 prefix delegation). A /56 is enough for most hotels.
2. Turn it on, choose the line and tick the networks. For a fixed block, enter the line's address, the provider's router and the block.
3. Apply like any other change. The table shows the address each network has now.

IPv6 never opens what IPv4 closes. Sign-in, plans, speed limits, policies, blocked countries, threat lists, inspection and holds apply to both. Nothing outside can start a connection to a device. Where a protection can't work on IPv6, it is refused at once and the device uses IPv4.

- **Address lists** have a separate box for IPv6 addresses. The page names the policies that block only IPv4.
- **While the line is down**, devices use IPv4 over the other lines.
- **Rogue routers:** a device that announces itself as an IPv6 router is reported.

A line that dials in with PPPoE works too: the provider then always gives the block, a fixed one too.

Limits: one line gives IPv6. Devices need IPv4 as well, because names are looked up over IPv4. Networks with SSL inspection open websites over IPv4 only. No port forwarding, VPN, decoys or learned routes over IPv6. A spare device gets another block from the provider when it takes over. `network-config-service/test/ipv6.sh` tests it with a simulated provider, not a real one.

## Guest separation and QoS

Give each guest port a different aligned IPv4 network from /16 to /27. Its gateway is the first usable address unless you choose another. Guests on different ports cannot route directly to each other. Configure client isolation on the access points for guests on the same segment. DHCP advertises each segment’s own welcome URL and unsigned HTTP requests redirect there. Do not hide guest source IPs behind another NAT before the appliance.

Enable **Share a bandwidth budget** to set total signed-in download and upload limits separately for each guest interface. Device plans cap each direction. The download speed threshold selects the higher priority group in both directions when borrowing unused bandwidth. HTB and fair queuing separate clients, with a dedicated upload interface for each guest port. The budget excludes pre-login exceptions and control traffic. If a device’s queue fails to install, access stays blocked until reconciliation succeeds.

## A Wi-Fi password for each room

**Guest gateway → Wi-Fi keys and device access** turns a guest’s access code into their own Wi-Fi password. Phones, consoles and speakers join without a sign-in page. The password stops working at check-out. The device also answers which network a TV, an allowed device or an unknown one belongs on.

1. On the access points, make a Wi-Fi whose password is checked by a RADIUS server. Brands call it PPSK, IPSK or DPSK.
2. On the page, enter the same Wi-Fi name and a plan, then add each access point. The secret is shown once.
3. **Latest answers** says why a device got in, or didn’t.

**WPA3** asks for the password before a device has shown anything, so the gateway has to know the device first. It does after the device joined once over WPA2, or when its MAC address was entered under **Devices that sign in with a name**. Use one Wi-Fi name, with WPA2 on 2.4 GHz and WPA3 on 5 GHz, because phones show another address to each name. The access point must take WPA3 passwords from RADIUS, and not every brand does. 6 GHz allows only the newer WPA3 method (hash-to-element). Access points built on hostapd can't use that with a password from RADIUS, so test 6 GHz before you promise it. `portal-service/test/wpa3.sh` tests 5 GHz with hostapd 2.12 on simulated radios.

Limits: a new phone can't start with WPA3. An access point may remember an answer for half a minute, so a phone it just refused, or one that just checked out, can take that long to change. On WPA2 it needs access points that pass on its first handshake. A device already on Wi-Fi stays until it next joins. Tested against FreeRADIUS tools, not with real access points.

### Joining by itself (Passpoint)

A guest who is online with their code can tap **Connect by itself next time** on the sign-in page. The phone gets a small setup file and from then on joins an encrypted Wi-Fi without a password or a page, until the stay ends.

1. Under **Domain for Passpoint**, enter a domain name the hotel owns, such as `wifi.hotel.com`. No web server is needed there. Choose the network guests go to as well.
2. On the access points, make one more Wi-Fi: WPA2 or WPA3 Enterprise, with this device as its RADIUS, and Hotspot 2.0 on. Enter the same name as the domain and as the NAI realm, with EAP-TTLS and MSCHAPv2.

- The file holds the guest's own access code. Only a phone that is signed in with that code gets it, and it is never stored.
- On iPhone, iPad and Mac the profile removes itself at the end of the stay. On Android it stops working then. Both also stop at check-out, when the code does.
- A phone shows another address on this Wi-Fi. It takes over its own place among the allowed devices, so the guest doesn't need one more. After a restart of the server it counts as a new device once.
- The small sign-in window of a phone can't install files, so there the page says to open it in Safari or Chrome.
- New codes reach FreeRADIUS within about six seconds, without ending the sign-ins under way.

Limits: codes shorter than 8 characters, single-device codes and the free plan can't use it. There is no file for Windows. `portal-service/test/sign-in.sh` signs in the way an Android phone does, with a real client and FreeRADIUS. The files follow Apple's and Android's published formats, but were **not installed on a real phone**, and no real access point was tried. Android's guide says such a file is served over HTTPS and this page uses HTTP, so test Android first `[VERIFY]`.

### Devices that sign in with a name (802.1X)

For the hotel's own tills, office computers and staff phones. Each gets a name and password, so a lost one is taken off the list without changing the password for all. It works on Wi-Fi and on switch ports, and it is on the same page.

1. Add the device and choose its network. The password is made for you and shown once.
2. On the access point, make a WPA2 or WPA3 Enterprise network. On a switch, turn on 802.1X for the port. Both ask this gateway, as above.
3. Download the certificate and install it on the device. Enter `signin.hotel.internal` as the server name or domain.
4. On the device, choose PEAP with MSCHAPv2. TTLS also works.

- A device that skips the certificate can be tricked into giving its password to a fake access point.
- Each device is asked again every hour, so one that is removed is out within the hour.
- The certificate belongs to this hotel and is kept in the backup. A restored gateway or a spare device keeps working with it.
- FreeRADIUS checks the passwords. It runs under its own user, answers only this gateway, and is off until a name is added.

**A certificate instead of a password (EAP-TLS).** Open a device and choose **Use a certificate instead**. You get a file and a password for it, shown once. Install the file on the device and choose TLS. Nobody can guess it or give it to a fake access point, and the device's password stops working.

- It lasts two years. **Review** reminds you a month before the end.
- A new certificate replaces the old one, and removing the device ends it, both within the hour.
- The gateway keeps no copy of the file. It can only be made at the hotel, not from the hub.
- **iPhone, iPad and Mac** have a setup file of their own on the same screen. It installs the certificate and trust in the hotel's, and joins the Wi-Fi when you enter its name. The password is not in the file, and the device should ask for it. A new file replaces the old one on the device. The device shows the file as unsigned.

#### Staff add their own phones

Staff sign in with the company's Microsoft, Google, JumpCloud or other OpenID Connect account, and the phone gets a certificate of its own. Nobody at the hotel types a name or hands out a file.

1. The hub needs [sign-in with that company](FLEET.md#sign-in--sso) and its public address. The hotel needs `FLEET_REMOTE_ENABLED=1`. No second callback address is registered.
2. At the hotel, open **Guest gateway → Wi-Fi keys and device access → Staff add their own phones**. Check that the company shown is yours, and enter what your work addresses end in. You can also name single people, a network, the staff Wi-Fi's name, how many phones each person may add, and how long a certificate lasts (90 days to start with).
3. Put up the QR code or send the link. It opens over mobile data or guest Wi-Fi. The person signs in, and within half a minute the page offers one file for Apple devices and one for Android and Windows, with a password shown once.

- **The hotel decides, not the hub.** It checks the company's signature itself, against the company it agreed to when this was switched on. The signed answer names one hotel and one browser's key, and the certificate is sealed for that key. A stolen hub can't let anyone in, read a certificate or change these settings. It could stop phones from being added, and it sees who asked.
- Signing in here gives no access to the hub.
- Visitors in the company's directory stay out, because their address ends in something else.
- When a certificate ends, the person opens the page again. Someone who left the company can't, so they are out by then at the latest. Remove their phones from the list to have them out within an hour.
- If an address passes to a new person, the old person's phones must be removed first.
- Each phone is in the list with the person's address, and the audit log says when it was added.

Limits: it needs the hub and the internet while a phone is added, never to join. Many sign-ins at once wait their turn (20 for each hotel). Tried in a browser with a pretend company, not with a real Microsoft or Google account, and the files were not installed on a real phone.

Limits of certificates: those from another authority aren't accepted. The Apple setup file sets up Wi-Fi, not a wired sign-in on a Mac. Apple's own tools on a Mac read it, but it was not installed on a real iPhone, iPad or Mac, and the other file was not tried on a real device either. `portal-service/test/sign-in.sh` signs in with a real client, not with real access points or switches.

## Wi-Fi welcome pages

Open **Guest gateway → Captive portals**. Each guest network you create is listed with its addresses and DHCP range. Choose **Give it its own page** to set a name, headline, copy, layout, theme and colour. The page follows the network if you change its addresses. **Add a page by address** covers part of a network, up to 32 pages in all. Preview each before saving. For a guest network of 10.10.20.0/24 and a lounge range of 10.10.20.128/25, the lounge design wins for 10.10.20.150. Unmatched clients see the property default.

Match on the address visible to the backend. Verify this with a guest device before rollout. If a proxy hides source addresses, or if DHCP assigns arbitrary addresses to guests on the same network, these pages cannot identify a floor or SSID. Select all hotel sign-in options or restrict a network to access codes, room sign-in or the free plan. Enable the corresponding method and plan first. The backend enforces the same restriction when creating a session. Existing sessions retain their grants until revoked or expired. The hotel plan catalogue is shared. The public response omits the list of designs. Fleet design patches preserve local selectors.

### A sign-in page run by the hotel brand

For brands with one sign-in for all their hotels. In **Guest gateway → Service areas**, enter the HTTPS address of the brand's page. The shared key is shown once.

1. The guest's phone opens the brand's page with `nonce`, `ts`, `back` and `sig`. `sig` is the hex HMAC-SHA256 of `ask`, `nonce`, `ts` and `back`, one on each line.
2. The brand signs the guest in and sends the phone to `back` with `nonce`, `plan`, `exp` and `sig`. This `sig` covers `ok`, `nonce`, `plan` and `exp` in the same way.
3. The hotel checks the signature, the time and the area's plans. Each `nonce` works once, on the phone that asked.

Choose what happens while the brand's page is down: free sign-in or access codes. Add the page's name to the websites guests can open before sign-in. Tried with a stand-in page, never with a real brand.

## Casting and reporting

Open **Casting → Casting page**. Choose the heading and either a full-height pairing panel or an instruction banner. Add up to 16 active library photos or videos or use public HTTPS media URLs. Use URLs without private data or credentials. TVs must be able to play each selected codec. Adjust the order, duration (4–180 seconds), logo, colours, fallback image and instruction steps. Preview before saving. The preview conceals the live pairing code. Playback is muted and skips broken assets. The guide can be paused. Reduced-motion displays use a static image where available.

Open **Casting → Overview** for 7, 14 or 30 UTC days, day drill-down, CSV and paired TV check-ins. A five-minute gap is marked overdue. Unknown means no check-in time. A check-in measures TV app contact. It does not establish receiver or display hardware health.

- Pairings count new sessions. TV menu selections come from authenticated paired TVs. These are separate from streaming app starts. Daily usage counters use 32 rotating slots and contain no room, title or guest identifier. Counts reflect received events and retries can overcount.
- Optional receiver integration requires an independent random secret of at least 32 characters in the backend process environment as `CAST_APP_REPORT_TOKEN`. Pass it only to the trusted broker and backend via the deployment secret manager. Keep this endpoint on a protected server-to-server route over HTTPS. Leave the secret unset to disable receiver reports. Never put it in the TV bundle.
- For each confirmed app start send one authenticated POST to `/api/casting/app-start` with a Bearer token and JSON fields `guestSessionId` (the active 16-character session ID) and `application`. Accepted categories are YouTube, Netflix, Prime Video, Disney+, Spotify, Apple TV, Mirroring and Other. A successful report returns 204. Unknown or expired sessions return 409. Do not infer app identities from DNS or pairing traffic.

### The hotel's page on an idle Chromecast

By itself a Chromecast shows Google's pictures when nothing is cast. Turn on **Casting → Casting page → On an idle Chromecast** to show the hotel's page there instead: the hotel name, the welcome line, up to four casting steps and, beside them, the room number, its pairing code and a QR code. The QR code needs "Address in the QR code" on the same page.

- It is off until the hotel turns it on. A Chromecast that opens something can switch some TVs on or change their input, so use **Show it now** on one TV of each model first.
- It appears within half a minute in rooms with a guest, and in meeting rooms while casting is open. It makes way the moment a guest casts, comes back afterwards, follows the code when that changes, and goes at checkout.
- It never covers a guest's cast, never counts as one in the reports, and never names the guest.
- The room's Chromecast address must be the one phones pair with. Otherwise the page stays away and the console says so.
- **Show it now** without a guest in the room shows the page without a code for ten minutes. A Chromecast in no room, such as one in the lobby, keeps it until staff take it off or someone casts.
- The page is one picture, sent in the cast message itself, so a room's code never has a web address. That is why photos, video and the logo stay on the TV page. A Chromecast showed 18 kB and ignored 36 kB, so the page is kept under 18 kB.
- TVs with Cast built in are left alone: they have the TV page. So are receivers that run Android apps of their own.
- The words "Room" and "Code" are English. Everything else is the hotel's own text, and right-to-left text is not laid out for it yet.

Tried on a real Chromecast on 2 January 2027: shown, renewed with a new code, out of the way for YouTube and back, and gone after checkout. The TV it is connected to did not switch on or change input. Other TVs may.

### Meeting rooms

**Casting, Meeting rooms** marks a room with a Chromecast as a meeting room. Its phones can only pair during an [event](CONSOLE.md#meetings-and-events) that has the room ticked under **People can cast to**, from ten minutes before the start until the end.

- Each event is a stay of its own. When it ends, every phone it paired is refused at once, the screen is cleared and the code changes, so the next group can't see or control the last one.
- An event that runs long keeps its phones. One that is moved or cancelled loses them. A room can't be promised to two events at the same time.
- Set the room's TV to `/?view=meeting&room=NAME` on the TV app. It shows what is on, what comes next and the code. An event that isn't listed on lobby screens shows as **Private event**.
- A room with a guest checked in can't become a meeting room.

A laptop casts from Chrome or Edge after pairing in its browser. Apple's own screen mirroring needs an AirPlay receiver, which a Chromecast isn't.

## Local verification

For the multi-WAN packet test, use a disposable QEMU Aurora appliance with external networking disconnected. Build the network and portal services. Stage both service directories (package.json, dist and Linux node_modules) and os-image/tests/multiwan under an empty /run/meridian. Run `unshare -nm --propagation private bash /run/meridian/os-image/tests/multiwan/check` as root in the VM. The harness creates a private router and four peer namespaces, translates generated networkd probe rules into kernel routes, uses the native firewall and traffic shaper, and runs its own dnsmasq and responder. It does not restart system services or exercise a persistent networkd boot. Use a fresh directory for each run.

On Aurora 1.3.3 the isolated packet test gave two clients leases on separate networks, returned different portal URLs and blocked unsigned internet traffic. After admission, both links carried requests. A provider outage left the Ethernet interface up. The second miss moved new requests to the other link. The recovered link rejoined on its third success. Higher-tier standby, individual sign-out, complete outage and recovery also passed. A 1 MiB download on a 4 Mbps plan took 2.33 seconds in this run. This is a functional test, not a throughput benchmark.

The 21 December 2026 QA run used a disconnected Aurora guest, a temporary database and synthetic receivers. Generated firewall and dnsmasq files passed native checks. An isolated client obtained a lease, reached the listed HTTPS host and was blocked on another host and another port. Unit tests checked TV VLAN scope generation, multipath route rendering, invalid lists, destination boundaries and subnet preference. Real switch tagging, forwarding through two live routers, HA cutover with the new scopes and a production broker remain deployment tests. These changes are newer than the signed 1.3.4 QA bundle.
