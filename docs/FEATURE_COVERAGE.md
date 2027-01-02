# Feature coverage

What a full hotel casting, TV and firewall platform offers, checked against ours on 2026-12-30. The list comes from a platform guide and screen recordings of hotel TV systems, support consoles and a leading firewall. It names features only, never the products or companies in them.

**Have** means it is in our code with tests. It does not mean it was tried on real TVs, switches or internet lines. See [TASKS.md](TASKS.md) for what still needs real hardware.

## TV and guest content

| Feature | Ours |
| --- | --- |
| Different TV screens for different rooms | Have. Classes and themes, with a draft, a preview and a way back |
| Live TV, radio and guide, packages, PIN | Have |
| Pause, go back, and watch earlier programmes | Have |
| Sound languages and subtitles (teletext and pictures) | Have. Not tried with a real headend yet |
| Films to rent, on the room bill | Have. Nobody can look up what a room watched |
| Hotel information, menus and events | Have. Guests can also order to the room, from the TV, the iPad and [their own phone](GUEST_SERVICES.md#ordering-from-the-guests-phone) (new, not tried on a real phone) |
| Offers and campaigns with dates, days and hours | Have, new. [For chosen rooms, groups, languages, VIPs or guests about to leave](CONSOLE.md#announcements-and-offers) |
| How many people saw a campaign | Have, new. Stays that saw and opened it, the best hour, and advice. No room or guest is recorded |
| Messages to a room, a group or everyone, with templates | Have |
| Emergency message on every screen | Have, with sound, on room TVs, lobby screens and iPads. A Chromecast keeps playing on its own input |
| Wake-up calls, requests, survey, weather, flights | Have. An alarm [switches the TV on first](GUEST_SERVICES.md#alarms-that-switch-the-tv-on). Not tried on real TVs |
| Calls from the guest's own phone, with a code on the TV and the room iPad | Have, new. [Through the hotel's 3CX, 8x8 or other phone system](GUEST_SERVICES.md#phone-calls). Not tried with a real one |
| Lobby screens | Have |
| Messages in the guest's language | Have, new. [Nine languages on the TV and the room iPad](GUEST_SERVICES.md#the-tv-in-the-guests-language). The hotel can write its [messages in 18 languages](GUEST_SERVICES.md#messages-in-the-guests-language), and each guest gets their own (new). Other texts of the hotel are not translated |
| Easier reading on the TV | Have, new. [Larger text and stronger contrast](GUEST_SERVICES.md#larger-text-on-the-tv), until check-out. No spoken screen |
| Bill on the TV and express check-out | Have, new. [FIAS and Oracle Hospitality](GUEST_SERVICES.md#the-bill-and-check-out-on-the-tv). Not tried with a real hotel's property system |
| Good-night message set by housekeeping | Have, new. [Sent by itself](GUEST_SERVICES.md#questions-and-automatic-messages) each evening, the day before leaving or on the last day |
| Picture albums for a group | Have, new. [Only that group's TVs show them](GUEST_SERVICES.md#photos-for-a-group), until check-out |
| World clock | Have, new. Up to six cities on the weather screen |
| Regional news | Have, new. Headlines from up to three feeds the hotel chooses, on the weather screen |
| Chat with reception | Have, new. Staff ask and the guest picks an answer, or the guest [writes with the remote](GUEST_SERVICES.md#writing-to-reception) |
| Minibar on the TV | Have, new. [Billed at once, with a refill list](GUEST_SERVICES.md#minibar) |
| Booking a treatment, table or court | Have, new. [On the TV, the room iPad and the guest's phone, with a reminder](GUEST_SERVICES.md#bookings). No link to a spa or restaurant system |
| Parcels and lost property | Have, new. [The guest is told on the TV](GUEST_SERVICES.md#parcels-and-lost-property), and every handover is recorded |
| Housekeeping reports typed on the TV | Have, new. [With a code for each person](GUEST_SERVICES.md#housekeeping). Room status goes to the property system, FIAS or Oracle Hospitality. Not tried with a real one |
| Order printer | Have, new. [Receipt printers on the hotel network](GUEST_SERVICES.md#kitchen-printers). Not tried on a real printer |
| Till link | Have, new. [Each order is sent signed to the till](GUEST_SERVICES.md#a-till). The till's supplier has to accept our format. Not tried on a real till |
| Remote control battery level | Missing. A TV's web page can't read it |

## Casting

| Feature | Ours |
| --- | --- |
| Pair with a code or QR, one room only | Have |
| Hotel page with the room's code on an idle Chromecast | Have, as one picture without photos or video |
| Clear the room at check-out | Have, with a check that the room is ready |
| Live view, history and quality per room | Have |
| Rules for who may cast, where and when | Have |
| Tests and repair without staff | Have. Every action has a limit and a pause between tries |
| Meeting rooms | Have. Only during an event |

## Support and reports

| Feature | Ours |
| --- | --- |
| All hotels in a tree of regions, brands and clients | Have |
| Open a hotel's own controller from the hub | Have |
| Open a hotel's root shell from the hub | Have, new. [Off until the hotel allows it](FLEET.md#a-hotels-command-line-from-the-hub). With a code or a passkey. Tried with a practice hotel only |
| Root shell on the hub's own server | Have, new. [Off until someone at the server adds it](FLEET.md#the-hubs-own-command-line). Tried with a practice server only |
| Access points on a floor plan, with a map of coverage | Have, new. [An estimate](CONSOLE.md#wi-fi-coverage), not a measurement. Needs Meraki or UniFi for what is installed. Counts walls you draw and the floors above and below (new), and suggests where new ones should go. Never compared with a real building |
| Device status, availability, incidents, sign-in history | Have |
| Monthly and scheduled reports by email | Have, with charts |
| Wi-Fi channels, full air, copied Wi-Fi names | Have, new. [Meraki and UniFi](CONSOLE.md#wi-fi-radio). Tried with pretend controllers only |
| Switch sockets on a timetable | Have, new. [For switches read with SNMPv3](PROPERTY_NETWORK_AND_CASTING.md#sockets-with-a-timetable). Tried with a pretend switch only |
| Busy hours by day and hour | Have |
| Picture of what a TV shows now | Partly. Android TVs only |
| Device list with serial numbers | Have |
| Warranty and end-of-support dates | Have, new. With a reminder 60 days before |
| Command line in the browser: status, processes, logs, tests, settings, restarts | [Have](CONSOLE.md#command-line), new. Administrators also have a full Linux shell with the usual tools |
| One check of a whole hotel before it opens | Have, new. [Ready to open](CONSOLE.md). Not tried in a real hotel |
| Handover document of how a hotel was built | Have, new. Read from the live system |
| Speed test from the TV itself | Have, new. From the hotel's server to the TV, started by staff on the TV |

## Firewall

| Step in a leading firewall | Ours |
| --- | --- |
| Interfaces, VLANs, joined ports, DHCP | Have. One form sets the port, VLAN, bridge, gateway address, DHCP, NAT and hotspot of a network |
| Route table for every network, static routes | Have, with a search for the way to one address |
| Zones | Have, new. A zone can't mix guest and hotel networks |
| Address lists | Have |
| Service groups | Have, new. Eleven ready-made ones, all editable |
| Schedules | Have, new. On the hotel's own clock |
| Policies in order, with counters | Have. Plus search, copy, and which policy decides |
| Temporary policy | Have, new. It ends by itself, on the appliance, even without the hub or console |
| End open connections when a policy ends | Have, new. The connections of other policies stay up |
| Log what a policy matched | Have, new. Between hotel networks only, for a day |
| Make a policy from blocked traffic | Have, new. One press drafts the smallest policy |
| Unused, hidden and too wide policies | Have, with a fix for each |
| Port forwarding, ranges, one-to-one, source NAT | Have. Ranges, end times and use counts are new |
| Undo a change that broke something | Have. It is watched, then undone |
| IPS, applications, websites, countries, SSL inspection | Have. SSL inspection can use [your company's own certificate authority](SECURITY_GATEWAY.md#your-companys-own-certificate-authority) |
| Site-to-site and staff VPN, SD-WAN, backup internet over USB, spare device | Have |
| Own software in containers on the device, each on a network the firewall controls | [Have](PROPERTY_NETWORK_AND_CASTING.md#networks-for-containers) |
| Different protection per policy | Have, new. Look for threats, or don't inspect |
| Host names in an address list | Have, new. Looked up every minute, for policies to the internet |
| A VPN as a side of a policy | Have, new. Staff VPN and links to other hotels |
| OSPF and BGP | Have, new. [For IPv4](PROPERTY_NETWORK_AND_CASTING.md#routes-from-other-routers-ospf-and-bgp). Also over IPsec links, and in stub and NSSA areas. Tried with FRR, not with another maker's router |
| 802.1X | Have, new. [A name and password, or a certificate, for each device](PROPERTY_NETWORK_AND_CASTING.md#devices-that-sign-in-with-a-name-8021x), with one setup file for Apple devices. [Staff add their own phones](PROPERTY_NETWORK_AND_CASTING.md#staff-add-their-own-phones) with a Microsoft or Google work account |
| Messages from reception as texts | Have, new. [To a number the guest confirmed](GUEST_SERVICES.md#messages-as-texts), deleted at check-out. Tried with a pretend Twilio only |
| Guest Wi-Fi sign-in with a code by text message | Have, new. [Through the hotel's own Twilio account](CONSOLE.md#codes-by-text-message), with limits on cost. Tried with a pretend Twilio only |
| Passpoint (Hotspot 2.0) | Have, new. [Guests' phones join by themselves for the stay](PROPERTY_NETWORK_AND_CASTING.md#joining-by-itself-passpoint). Not yet tried on a real phone |
| IPv6 | Have, new. [With the same sign-in, limits and blocks as IPv4](PROPERTY_NETWORK_AND_CASTING.md#ipv6). Tried with a simulated provider |
| WPA3 with a password for each device | Have, new. [For devices the gateway knows](PROPERTY_NETWORK_AND_CASTING.md#a-wi-fi-password-for-each-room) |
| Unknown files | Partly, new. [Every downloaded program is known by its fingerprint](SECURITY_GATEWAY.md#downloaded-programs), and blocked when staff or a list say so. Nothing is run in a sandbox |
