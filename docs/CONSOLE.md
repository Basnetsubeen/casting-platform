# Consoles

There are two. The hotel console runs on the hotel's own appliance. The hub shows every hotel, and hotel staff can sign in there to see only their own.

## Hotel console

`http://<appliance>:3000` opens the overview. The left menu lists the products. Choosing one opens its own pages beside it. Each person sees only the pages their role allows. Press `/` to search pages and settings.

| Product | Pages |
|---|---|
| **Casting** | Chromecasts, paired guest devices, find Chromecasts, troubleshoot a room, casting page |
| **TV and IPTV** | TVs, rooms, channels, [TV headend](HEADEND.md), classes, themes, guest content, [lobby screens](GUEST_SERVICES.md#lobby-screens), waiting actions, troubleshoot a TV |
| **Rooms and devices** | Room board, rooms by floor, guests, devices and their setup, [orders, messages](GUEST_SERVICES.md), iPads, requests, wake-up calls, survey |
| **Guest gateway** | Service areas, sign-in pages, plans, access codes, room charges, promotions, guest devices, allowed devices, reports |
| **Security** | Policies, address lists, protection, signatures, downloads, SSL inspection, live traffic, NAT, apps and websites, SD-WAN, VPN, attacks on this server, log export |
| **Network** | Interfaces and IPs, networks and VLANs, DHCP, static routes, DNS, test and capture, change history |
| **System** | Service monitor, services, server, backups, front panel, property system, time and weather, alert email, users and roles, audit log, command line |

Addresses follow the menu, such as `/security/policies`. Old addresses such as `/admin`, `/management/monitor` and `/management?section=monitor` still work.

### Service areas

An area is part of the hotel with its own guest Wi-Fi: rooms, a conference floor or the lobby. Under **Guest gateway → Service areas**, give it networks, a sign-in page, plans and ways to sign in. A code made for one area does not work in another. Design as many sign-in pages as you need under **Sign-in pages**, with a live preview.

### A new guest network with its own sign-in page

1. **Network → Networks and VLANs → Add network.** Choose guest, a VLAN number and an address range. Tick DHCP to hand out addresses.
2. **Network → DHCP** to add options or reserved addresses.
3. **Review**, then **Apply**. Confirm within two minutes, or the change undoes itself.
4. **Guest gateway → Service areas.** Add an area, tick the network, and choose its sign-in page and plans.

### Adding a page

Add one entry to `cms/app/lib/products.ts` and its component to `cms/app/components/console/ProductPage.tsx`. A new staff route that changes something also needs a plain name in `cms/app/lib/audit.ts`. A test fails without it.

## Hub

The hub's menu uses the same groups: Hotels, Casting, Guest gateway, Security, Operations and Management.

### Hotel staff on the hub

Create the account under **Management → Users**, choose **Site staff**, then the hotels and a role. The roles fill in the rights below, and every right can still be changed.

| Role | Rights |
|---|---|
| View only | See TVs, Chromecasts and rooms |
| Front desk | Also check a device, see guest devices, change their speed, manage access codes |
| Hotel IT | Also restart a device, and allow printers, phones and scanners |
| Marketing | TV images and icons, casting page, guest page |
| Hotel manager | Everything above |

Each hotel must also allow a right on its hub page, under **Site staff at this hotel**. New rights start off. Another hotel answers "not found".

**Check** runs the hotel's own device checks and says what to try first. It returns only which checks passed, never an address. **Restart** warns that anyone watching is interrupted. The same device waits 10 minutes before another restart, and a hotel can have 20 in an hour. Both need `FLEET_REMOTE_ENABLED=1` and `FLEET_DELEGATION_ENABLED=1` at the hotel, and appear in its audit log under the staff member's name.
