# Consoles

There are two. The hotel console runs on the hotel's own appliance. The hub shows every hotel, and hotel staff can sign in there to see only their own.

## Hotel console

`http://<appliance>:3000` opens the overview. The menu is grouped by product, and each person sees only the pages their role allows. Press `/` to search pages and settings.

| Product | Pages |
|---|---|
| **Casting** | Chromecasts, paired guest devices, find Chromecasts, troubleshoot a room, casting page |
| **TV and IPTV** | TVs, room assignments, clone a TV setup, models and firmware, troubleshoot a TV, classes, themes, channels, announcements, menus, services, custom pages, events, media |
| **Rooms and iPads** | Rooms by floor, guests and rooms, room iPads, guest requests, wake-up calls, survey |
| **Guest gateway** | Captive portals, plans, access codes, guest devices, allowed devices, usage, sign-in activity |
| **Security** | Policies, address lists, NAT and port forwarding, SD-WAN, VPN, routing, threat protection, apps and websites, attack protection |
| **Management** | Interfaces and IPs, networks and VLANs, DHCP, static routes, DNS, network map, test and capture, change history, devices, device setup, service monitor, services, backups, property system, alert email, users and roles, audit log |

Addresses follow the menu, such as `/security/policies`. Old addresses such as `/admin` and `/management?section=monitor` still work.

### A new guest network with its own sign-in page

1. **Management → Networks and VLANs → Add network.** Choose guest, a VLAN number and an address range. Tick DHCP to hand out addresses.
2. **Management → DHCP** to add options or reserved addresses.
3. **Review**, then **Apply**. Confirm within two minutes, or the change undoes itself.
4. **Guest gateway → Captive portals.** The network is listed. Choose **Give it its own page**.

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
