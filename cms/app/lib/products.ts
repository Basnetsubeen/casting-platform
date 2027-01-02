import type { IconName } from "../components/icons";
import type { Permission } from "./permissions";

/** One page of the console. `note` is the line under its title, `words` are other names people search for. */
export type Page = { id: string; label: string; note: string; perm?: Permission | Permission[]; words?: string };
/** One entry in a product's menu. Without a label every page is an entry of its own; with one, its pages are tabs on a single screen. */
export type Group = { label?: string; pages: Page[] };
export type Product = { id: string; label: string; icon: IconName; groups: Group[] };

const READ: Permission[] = ["system.view", "devices.view"];
const NET = "network.manage", CONTENT = "content.manage", GUESTS = "guests.manage", SEE = "devices.view";

/** Every console page, in menu order. Menus, tabs, search, page titles, permissions and addresses all come from here. */
export const PRODUCTS: Product[] = [
  {
    id: "review", label: "Review", icon: "bell",
    groups: [{ pages: [
      { id: "", label: "Waiting for you", note: "What the platform stopped by itself. It stays stopped until someone decides.", perm: [NET, "users.manage", "devices.control", CONTENT], words: "review queue approve quarantine blocked held approval pending decide" },
      { id: "automatic", label: "Automatic actions", note: "Everything the platform may do without asking, and where it stops.", perm: [NET, "users.manage", "devices.manage", CONTENT], words: "automation response autopilot isolate quarantine ban repair self-healing defence" },
      { id: "fixed", label: "Fixed by itself", note: "What the platform put right without anyone, and the time that saved.", perm: "system.view", words: "value proof savings repaired automatic return on investment" },
      { id: "browsers", label: "Known browsers", note: "Where each staff account has signed in from.", perm: "users.manage", words: "trusted device sign-in login approval" },
      { id: "decisions", label: "Decisions", note: "What people decided, and what repaired itself.", perm: [NET, "users.manage", "devices.control", CONTENT], words: "history released approved" },
    ] }],
  },
  {
    id: "casting", label: "Casting", icon: "cast",
    groups: [{ pages: [
      { id: "", label: "Overview", note: "What guests are casting and which Chromecasts need attention.", perm: [...READ, CONTENT] },
      { id: "live", label: "Live", note: "What every Chromecast shows right now, room by room.", perm: SEE, words: "now playing wall volume mute stop app" },
      { id: "quality", label: "Quality and tests", note: "How well casting works in each room, why, and a real test.", perm: SEE, words: "checkout reset score health test self-test drops wifi signal buffering monitor" },
      { id: "chromecasts", label: "Chromecasts", note: "Every Cast dongle and TV with Cast built in.", perm: SEE, words: "google tv dongle receiver cast built in" },
      { id: "paired", label: "Paired guest devices", note: "Phones and laptops paired to a room, and what they used.", perm: "system.view", words: "sessions phones pairing cast controller unpair" },
      { id: "meeting-rooms", label: "Meeting rooms", note: "Screens people can cast to only while their event is on.", perm: GUESTS, words: "conference boardroom presentation screen share wireless display event" },
      { id: "discovery", label: "Find Chromecasts", note: "Scan the network and add what answers.", perm: "devices.manage", words: "discover scan mdns" },
      { id: "rules", label: "Rules", note: "Which apps guests may cast, how loud, and what happens when they leave.", perm: SEE, words: "block app allow volume limit quiet hours checkout policy mirroring" },
      { id: "landing", label: "Casting page", note: "The welcome message, artwork and pairing steps shown on the TV.", perm: CONTENT, words: "landing page customise backdrop qr code" },
      { id: "troubleshoot", label: "Troubleshoot a room", note: "Check a room step by step, from the Chromecast to the guest’s phone.", perm: SEE, words: "diagnostics fix cannot cast help" },
    ] }],
  },
  {
    id: "iptv", label: "TV and IPTV", icon: "devices",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "TVs, channels and what guests see on screen.", perm: [SEE, CONTENT] }] },
      { label: "TVs", pages: [
        { id: "tvs", label: "All TVs", note: "Every TV and set-top box, with its status and remote control.", perm: SEE, words: "samsung lg philips television inventory" },
        { id: "assignments", label: "Room assignments", note: "Which class each room and TV uses.", perm: CONTENT, words: "assign" },
        { id: "clone", label: "Clone a setup", note: "Copy one room’s setup to other rooms.", perm: CONTENT, words: "copy duplicate usb" },
        { id: "waiting", label: "Waiting actions", note: "Do something when a TV is next on, or at a quiet hour.", perm: SEE, words: "schedule queue pending restart later offline" },
        { id: "models", label: "Models and firmware", note: "The TV models and firmware approved for this property.", perm: "config.manage", words: "clone bundle" },
      ] },
      { label: "Channels", pages: [
        { id: "channels", label: "TV and radio channels", note: "The lineup from the headend, with a live signal check.", perm: CONTENT, words: "iptv multicast m3u epg guide lineup radio" },
        { id: "packages", label: "Packages", note: "Which channel groups each TV class gets, and which ask for a PIN.", perm: CONTENT, words: "parental control adult lock pin bouquet tier vip suite premium" },
        { id: "earlier", label: "Earlier programmes", note: "Keep channels for up to three days, so guests can watch what they missed.", perm: [CONTENT, "config.manage"], words: "catch-up catchup replay record recording start over restart network pvr" },
        { id: "viewing", label: "What guests watch", note: "Time watched and tune-ins for each channel.", perm: CONTENT, words: "popular channels statistics ratings usage audience report" },
      ] },
      { label: "Headend", pages: [
        { id: "headend", label: "Signals", note: "TV from the aerial, dish, cable or a provider, with live checks on each signal.", perm: [CONTENT, "config.manage"], words: "headend dvb tuner satellite antenna mux transponder scan strength snr" },
        { id: "headend-channels", label: "Channels", note: "Pick channels from your signals, give them a backup, and send them to the TVs.", perm: [CONTENT, "config.manage"], words: "headend services lineup backup failover m3u xspf xmltv export" },
        { id: "headend-cards", label: "TV cards", note: "Cards that unlock paid channels.", perm: [CONTENT, "config.manage"], words: "cam ci smartcard conditional access unlock scrambled" },
        { id: "headend-output", label: "Output", note: "The port, names and format used to send channels to the TVs.", perm: "config.manage", words: "multicast rtp udp igmp ttl" },
      ] },
      { label: "Screen design", pages: [
        { id: "classes", label: "Classes", note: "What a group of TVs shows: tiles, clock, weather and live TV.", perm: CONTENT, words: "tv home layout" },
        { id: "themes", label: "Themes", note: "Colours, fonts and tile style shared by classes.", perm: CONTENT, words: "colour font branding" },
      ] },
      { label: "Guest content", pages: [
        { id: "films", label: "Films", note: "Films guests rent on the TV and pay for on the room bill.", perm: CONTENT, words: "vod video on demand movies movie rental pay per view ppv cinema rent" },
        { id: "announcements", label: "Announcements and offers", note: "What the TV home screen promotes, for whom and when, and how many stays saw it.", perm: CONTENT, words: "message alert ticker campaign promotion advert marketing upsell" },
        { id: "menus", label: "Hotel menus", note: "Dining and in-room menus for TVs and phones.", perm: CONTENT, words: "food restaurant dining" },
        { id: "services", label: "Hotel services", note: "Concierge and amenity details shown to guests.", perm: CONTENT, words: "directory amenities concierge" },
        { id: "pages", label: "Custom pages", note: "Extra pages guests can open from a tile.", perm: CONTENT },
        { id: "events", label: "Events", note: "Schedules and events shown to guests.", perm: CONTENT, words: "schedule calendar" },
        { id: "media", label: "Media library", note: "Images, videos and playlists used across TVs and pages.", perm: CONTENT, words: "photo video upload vod gallery" },
      ] },
      { pages: [{ id: "screens", label: "Lobby screens", note: "Pictures, videos and urgent messages on screens outside the rooms.", perm: CONTENT, words: "signage display digital sign presentation public announcement" }] },
      { pages: [{ id: "troubleshoot", label: "Troubleshoot a TV", note: "Check a TV and its channels, with the next step for each problem.", perm: SEE, words: "diagnostics no signal fix help" }] },
    ],
  },
  {
    id: "rooms", label: "Rooms and devices", icon: "home",
    groups: [
      { pages: [
        { id: "", label: "Overview", note: "Rooms, in-room iPads and guest requests.", perm: [GUESTS, SEE, CONTENT] },
        { id: "troubleshoot", label: "Guest troubleshooting", note: "Trace Wi-Fi, casting, IPTV and room controls for the current stay.", perm: "system.view", words: "troubleshooting centre root cause diagnosis failures recovery timeline" },
        { id: "board", label: "Room board", note: "Every room at a glance: guests, TVs, casting, orders and requests.", perm: "system.view", words: "grid status live occupancy" },
        { id: "ready", label: "Ready for guests", note: "What the next guest would find in every empty room.", perm: SEE, words: "turnover checkout check-out arrival prepare vacant clean room readiness next guest" },
        { id: "housekeeping", label: "Housekeeping", note: "Which rooms are clean, and staff codes for the room TV.", perm: GUESTS, words: "clean dirty inspected maid cleaning status pin code staff" },
        { id: "floors", label: "Rooms by floor", note: "Every device in every room.", perm: SEE, words: "tree" },
      ] },
      { label: "Guests and rooms", pages: [
        { id: "guests", label: "Check in and out", note: "Check guests in and out, and set the name on the TV.", perm: GUESTS, words: "guests and rooms stay" },
        { id: "parcels", label: "Parcels and lost property", note: "What waits at the front desk, and what was found in the hotel.", perm: GUESTS, words: "package delivery post mail left behind forgotten lost and found luggage reception" },
      ] },
      { label: "Devices", pages: [
        { id: "devices", label: "All devices", note: "Every TV, Chromecast and set-top box.", perm: SEE, words: "inventory" },
        { id: "setup", label: "Device setup", note: "Add TVs and iPads by serial number before they arrive.", perm: SEE, words: "enrol provisioning import autopilot" },
        { id: "tablets", label: "Room iPads", note: "Pair iPads and see which rooms are online.", perm: GUESTS, words: "tablet bedside room control" },
        { id: "activity", label: "Device activity", note: "Status changes, actions and who ran them.", perm: SEE, words: "log events" },
      ] },
      { label: "Orders and bills", pages: [
        { id: "orders", label: "Room orders", note: "Food and drink ordered from the TV, iPad or phone, from the kitchen to the bill.", perm: GUESTS, words: "room service kitchen dining food f&b" },
        { id: "minibar", label: "Minibar", note: "What guests took, what to refill, and what housekeeping found missing.", perm: GUESTS, words: "fridge refill housekeeping consumption drinks snacks" },
        { id: "bookings", label: "Bookings", note: "Treatments, tables and courts that guests book a time for.", perm: GUESTS, words: "spa massage restaurant table reservation tennis appointment slot" },
        { id: "check-outs", label: "Check-outs", note: "Guests who checked out on the TV, and those who need a hand.", perm: GUESTS, words: "express checkout check-out bill folio leave departure" },
      ] },
      { label: "Messages", pages: [
        { id: "messages", label: "Send", note: "Write to one room, a group or everyone checked in.", perm: GUESTS, words: "template group tour conference announcement send" },
        { id: "automatic-messages", label: "Automatic", note: "What every guest is told at the same point of the stay.", perm: GUESTS, words: "good night turndown journey scheduled departure morning welcome" },
      ] },
      { label: "Calls", pages: [
        { id: "wake-ups", label: "Wake-up calls", note: "Today’s calls, and any that were not answered.", perm: GUESTS, words: "alarm" },
        { id: "phones", label: "Phone calls", note: "Guests call from their own phone with a code on the TV, through 3CX, 8x8 or another phone system.", perm: [GUESTS, "config.manage"], words: "voip telephone 3cx 8x8 pbx sip extension international qr" },
      ] },
      { pages: [
        { id: "emergency", label: "Emergency message", note: "Take over every TV and iPad, and see which rooms it has not reached.", perm: [GUESTS, "config.manage", "system.view"], words: "fire alarm evacuation evacuate drill safety alert panel takeover" },
        { id: "requests", label: "Guest requests", note: "What guests can ask for from the iPad.", perm: CONTENT, words: "housekeeping towels service" },
        { id: "survey", label: "Guest survey", note: "Questions guests answer before they leave.", perm: CONTENT, words: "feedback rating" },
      ] },
    ],
  },
  {
    id: "gateway", label: "Guest gateway", icon: "discover",
    groups: [
      { pages: [
        { id: "", label: "Overview", note: "Guests online now, and each area’s sign-in page.", perm: [GUESTS, NET] },
        { id: "areas", label: "Hotels and service areas", note: "Separate hotel portals, access codes, networks and plans on a shared gateway.", perm: [GUESTS, NET], words: "sms text message twilio phone number otp zone location ssid vlan portal binding password of the day" },
        { id: "portals", label: "Sign-in pages", note: "Design as many captive portals as you need, with a live preview.", perm: NET, words: "captive portal landing splash wi-fi wifi login design template language translation" },
        { id: "plans", label: "Plans", note: "Speed, data, time, device limits and the price on the room bill.", perm: NET, words: "bandwidth price package tier" },
        { id: "codes", label: "Access codes", note: "Create, print and cancel codes for guests and events.", perm: GUESTS, words: "voucher pass" },
        { id: "keys", label: "Wi-Fi keys and device access", note: "A Wi-Fi password for each room, and the right network for each device.", perm: NET, words: "ppsk ipsk dpsk radius 802.1x mac authentication vlan access point switch password psk nac personal" },
        { id: "events", label: "Meetings and events", note: "A week of conferences and parties. Each gets its own Wi-Fi that opens and closes with it.", perm: GUESTS, words: "conference meeting room calendar booking function diary banquet poster" },
      ] },
      { label: "Billing", pages: [
        { id: "charges", label: "Room charges", note: "Wi-Fi, room orders and films, and whether they reached the guest’s bill.", perm: GUESTS, words: "pms folio invoice payment posting purchase" },
        { id: "promotions", label: "Promotions", note: "Codes that lower the price of a plan.", perm: [GUESTS, NET], words: "discount coupon promo" },
      ] },
      { label: "Guest devices", pages: [
        { id: "devices", label: "Online now", note: "Every signed-in device, what it uses now and what limits it.", perm: [GUESTS, NET], words: "clients connected bandwidth guest devices" },
        { id: "limits", label: "Limits", note: "Speeds that follow the internet line, busy hours for every plan, and speeds, data and blocks for single devices.", perm: [GUESTS, NET], words: "fair use quota throttle bandwidth schedule peak block ban device speed data cap" },
        { id: "allowed", label: "Allowed devices", note: "Printers, phones and scanners that skip the sign-in page.", perm: NET, words: "whitelist allowlist voip mac bypass" },
      ] },
      { label: "Reports", pages: [
        { id: "reports", label: "Areas and plans", note: "Sign-ins, devices and income for each area and plan.", perm: [GUESTS, NET], words: "revenue sales statistics" },
        { id: "usage", label: "Data used", note: "Data and time used by each sign-in.", perm: [GUESTS, NET], words: "report usage" },
        { id: "activity", label: "Sign-in activity", note: "Sign-ins and casting over time.", perm: [GUESTS, NET], words: "history chart" },
      ] },
    ],
  },
  {
    id: "security", label: "Security", icon: "shield",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "What is protected, and what was stopped.", perm: NET }] },
      { pages: [{ id: "rating", label: "Security rating", note: "How well this hotel is protected, and what to fix first.", perm: NET, words: "score posture audit best practice recommendations compliance hardening" }] },
      { label: "Firewall policies", pages: [
        { id: "policies", label: "Policies", note: "What each network may reach. The first match decides.", perm: NET, words: "firewall rules allow block acl" },
        { id: "addresses", label: "Address lists", note: "Named addresses to reuse in policies and line rules.", perm: NET, words: "objects groups" },
        { id: "objects", label: "Zones, services and hours", note: "Names for groups of networks, groups of ports, and the hours a policy counts.", perm: NET, words: "zone interface service group schedule time object" },
      ] },
      { label: "Threat protection", pages: [
        { id: "incidents", label: "Incidents", note: "What each suspicious device did, how far it got, and what to do about it.", perm: NET, words: "xdr mitre attack investigation case response timeline soc" },
        { id: "threats", label: "Protection", note: "Malware, attacks and phishing found in internet traffic.", perm: NET, words: "threat protection ids ips antivirus malware isolate quarantine dos ddos syn flood" },
        { id: "behaviour", label: "Device behaviour", note: "What hotel-owned devices usually do, and what doesn’t fit.", perm: NET, words: "ueba baseline anomaly learning unusual exfiltration upload zero day" },
        { id: "signatures", label: "Signatures", note: "What each threat signature does, and signatures of your own.", perm: NET, words: "ids ips rules cve intrusion prevention custom suricata snort own" },
        { id: "lists", label: "Threat lists", note: "Harmful names and addresses from other providers, and lookups that hid data.", perm: NET, words: "external dynamic list edl feed ioc indicator blocklist dns tunnel sinkhole reputation" },
        { id: "files", label: "Downloads", note: "File types that can’t be downloaded on each network.", perm: NET, words: "file control antivirus exe zip block download" },
      ] },
      { label: "Traffic", pages: [
        { id: "traffic", label: "Live", note: "What each network uses now and over the last week, by app.", perm: NET, words: "live traffic bandwidth usage top apps analytics netflow connections" },
        { id: "explore", label: "Explore", note: "Who used what, where to and when, up to 90 days back.", perm: NET, words: "explore traffic history drill down top talkers country destination source report fortiview" },
      ] },
      { pages: [
        { id: "ssl", label: "SSL inspection", note: "Read inside encrypted connections on hotel-owned networks.", perm: NET, words: "tls https decrypt deep inspection certificate" },
        { id: "nat", label: "NAT and port forwarding", note: "Public addresses for networks going out, and for services coming in.", perm: NET, words: "snat dnat source nat virtual ip port forward" },
        { id: "apps", label: "Apps and websites", note: "Which apps and websites each network may use.", perm: NET, words: "application control web filter url filtering category adult gambling ads block youtube" },
        { id: "boundaries", label: "Countries and search", note: "Block whole countries, lock safe search for guests and catch devices that look around.", perm: NET, words: "geo ip country region safe search youtube restricted family adult decoy honeypot scan" },
        { id: "sd-wan", label: "SD-WAN", note: "Internet line health, failover and which traffic uses which line.", perm: NET, words: "sdwan wan failover load balance uplink steering" },
        { id: "vpn", label: "VPN", note: "Staff access from outside, and links to other sites.", perm: NET, words: "wireguard ipsec ikev2 remote access site to site tunnel" },
        { id: "attacks", label: "Attacks on this server", note: "Devices blocked for attacking this server.", perm: NET, words: "shield brute force scan blocked protection" },
        { id: "logs", label: "Log export", note: "Send security events and staff changes to a central log system.", perm: NET, words: "syslog siem cef splunk sentinel forward" },
      ] },
    ],
  },
  {
    id: "network", label: "Network", icon: "network",
    groups: [{ pages: [
      { id: "", label: "Overview", note: "The network now, or at any time in the last day.", perm: NET, words: "network map live topology diagram" },
      { id: "connected", label: "Connected devices", note: "Everything on every network, and what nobody has recognised yet.", perm: NET, words: "clients mac address arp inventory rogue unknown isolate block" },
    ] }, { label: "Equipment and Wi-Fi", pages: [
      { id: "equipment", label: "Network assets", note: "Monitor switches, access points, gateways and controllers. Record installation details and export the as-built inventory.", perm: NET, words: "switch ap access point wifi snmp lldp poe power topology port cable uplink controller find mac" },
      { id: "wifi", label: "Wi-Fi radio", note: "Which channel every access point uses, how full the air is, and whose other access points are about.", perm: NET, words: "access point ap channel interference rogue evil twin spoof meraki unifi radio rf airtime utilization 2.4 5 6 ghz" },
      { id: "coverage", label: "Wi-Fi coverage", note: "Your access points on a drawing of each floor, and how far their Wi-Fi should reach.", perm: NET, words: "floor plan floorplan map heatmap heat map signal strength dead spot site survey access point rssi dbm" },
    ] }, { pages: [
      { id: "interfaces", label: "Interfaces and IPs", note: "What each port is for, and its address.", perm: NET, words: "ports ethernet wan lan ip address static" },
    ] }, { label: "Lines and capacity", pages: [
      { id: "lines", label: "Line use and speed", note: "What each internet line carries, how it answers, and how fast it is.", perm: NET, words: "speed test bandwidth monthly data usage latency packet loss isp internet wan" },
      { id: "capacity", label: "What fills up next", note: "When an internet line, an address range or the storage will be full.", perm: NET, words: "capacity planning forecast trend growth prediction bandwidth disk dhcp pool poe upgrade" },
    ] }, { pages: [
      { id: "spare", label: "Spare device", note: "A second device that takes over when this one stops.", perm: NET, words: "warm spare high availability ha failover redundancy pair standby backup device" },
    ] }, { label: "Networks", pages: [
      { id: "networks", label: "Networks and VLANs", note: "Guest, staff, TV and private networks, and IPv6 for them.", perm: NET, words: "vlan subnet tag trunk bridge gateway hotspot nat dhcp ipv6 prefix delegation dhcpv6" },
      { id: "containers", label: "Containers", note: "Your own software on this device: which network it is on, and whether it runs.", perm: NET, words: "docker container workload custom image radius virtual interface veth bridge service" },
    ] }, { pages: [
      { id: "dhcp", label: "DHCP", note: "The servers that give out addresses, who has one now, lease times and reserved addresses.", perm: NET, words: "lease pool option reservation server running client list whitelist remember" },
      { id: "multicast", label: "TV multicast", note: "Keep channels running, and pass them between networks (IGMP).", perm: NET, words: "igmp querier proxy snooping iptv multicast channel udp rtp" },
      { id: "routes", label: "Routes", note: "Every way traffic leaves this gateway, and static routes of your own.", perm: NET, words: "static routing next hop dynamic ospf bgp frr as number" },
      { id: "dns", label: "DNS", note: "The servers guests use, and names inside the hotel.", perm: NET, words: "name server" },
      { id: "guest-test", label: "Guest test", note: "A pretend guest joins every guest network each hour and tries what a real guest would.", perm: NET, words: "synthetic client simulated probe minis sensor dhcp dns captive portal isolation health check sign-in" },
      { id: "tools", label: "Test and capture", note: "Reach an address, look up a name, see tables or record traffic.", perm: NET, words: "ping traceroute arp packet capture lookup troubleshoot" },
      { id: "history", label: "Change history", note: "Who changed the network, and what.", perm: NET, words: "audit rollback" },
    ] }],
  },
  {
    id: "system", label: "System", icon: "configuration",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "The health of this server and its services.", perm: ["system.view", NET, "config.manage", "users.manage"], words: "management" }] },
      { label: "Reports", pages: [
        { id: "report", label: "Monthly report", note: "How casting, TV, Wi-Fi and security did in one month, to print or save as a PDF.", perm: "system.view", words: "pdf print summary statistics month" },
        { id: "availability", label: "Availability", note: "How much of the time each service, switch and access point worked, against its target.", perm: "system.view", words: "sla slo uptime downtime target service level" },
        { id: "handover", label: "Handover", note: "How this hotel is built: lines, networks, policies, devices and warranties, to print or save as a PDF.", perm: "config.manage", words: "document documentation as built network diagram handover pdf print" },
        { id: "reports", label: "Scheduled reports", note: "Reports emailed every day, week or month to the people you choose.", perm: "config.manage", words: "email weekly daily manager summary" },
      ] },
      { pages: [
        { id: "opening", label: "Ready to open", note: "Everything to finish before the first guest arrives, in one list.", perm: "system.view", words: "go live golive commissioning checklist acceptance sign off install launch readiness ready handover" },
        { id: "timeline", label: "What happened", note: "Security, internet, TV, casting, guests and staff on one line of time.", perm: "system.view", words: "timeline events log history incident investigate" },
        { id: "automations", label: "Automations", note: "When something happens in one product, act in another.", perm: "config.manage", words: "automation rules trigger playbook soar response webhook workflow stitch" },
      ] },
      { label: "Health", pages: [
        { id: "monitor", label: "Service monitor", note: "Live checks, incidents and automatic recovery.", perm: "system.view", words: "alerts incidents health" },
        { id: "services", label: "Services", note: "The parts of this server and what each does.", perm: "system.view", words: "docker" },
        { id: "server", label: "Server details", note: "Release, memory and load.", perm: "system.view", words: "backend version uptime" },
        { id: "backups", label: "Backups", note: "When the last backup ran, and whether it was checked.", perm: "system.view", words: "restore maintenance" },
      ] },
      { label: "Equipment", pages: [
        { id: "hardware", label: "Ports, light and console", note: "The front panel, cable checks and the reset button.", perm: NET, words: "status light led serial console reset button cable" },
        { id: "warranties", label: "Warranties", note: "What the hotel bought, and when its warranty and support end.", perm: "config.manage", words: "asset inventory guarantee supplier contract end of support eol serial" },
      ] },
      { label: "Hotel settings", pages: [
        { id: "pms", label: "Property system", note: "The link to the hotel’s PMS.", perm: "system.view", words: "pms opera fias ohip integration" },
        { id: "location", label: "Location, time and weather", note: "The hotel’s time zone, and the weather and flights shown to guests.", perm: "config.manage", words: "airport local info" },
        { id: "alerts", label: "Alert email", note: "Who is told when something fails.", perm: "config.manage", words: "smtp notification" },
      ] },
      { label: "Users and access", pages: [
        { id: "users", label: "Users and roles", note: "Who can sign in, and what they can do.", perm: "users.manage", words: "staff account password permission" },
        { id: "audit", label: "Audit log", note: "Every change made in this console.", perm: "users.manage", words: "history" },
        { id: "cli", label: "Command line", note: "Check, change and repair this device by typing.", perm: SEE, words: "cli shell console ssh hotelctl terminal logs processes restart service diagnose" },
      ] },
    ],
  },
];

/** Pages that lived under Management. Bookmarks, guides and alert emails still use these addresses. */
export const MOVED: Record<string, string> = Object.fromEntries([
  ...["interfaces", "networks", "dhcp", "routes", "dns", "tools", "history"].map((v) => ["management/" + v, "/network/" + v]), ["management/map", "/network"],
  ...["devices", "setup", "activity"].map((v) => ["management/" + v, "/rooms/" + v]), ["management/", "/system"],
  ...["monitor", "services", "server", "backups", "hardware", "pms", "location", "alerts", "users", "audit", "cli"].map((v) => ["management/" + v, "/system/" + v]),
]);

export type Can = (p: Permission) => boolean;
export const allowed = (page: Page, can: Can) => !page.perm || [page.perm].flat().some(can);
export const hrefOf = (product: Product, page: Page) => "/" + product.id + (page.id ? "/" + page.id : "");

export function find(product: string, page: string): { product: Product; group: Group; page: Page } | undefined {
  const p = PRODUCTS.find((v) => v.id === product);
  for (const group of p?.groups ?? []) for (const v of group.pages) if (v.id === page) return { product: p!, group, page: v };
}

/** The menu for one person: products, groups and pages they can use. */
export function pagesFor(can: Can): Product[] {
  return PRODUCTS.map((p) => ({ ...p, groups: p.groups.map((g) => ({ ...g, pages: g.pages.filter((v) => allowed(v, can)) })).filter((g) => g.pages.length) })).filter((p) => p.groups.length);
}

export function search(text: string, can: Can): { href: string; label: string; where: string }[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const score = (p: Product, v: Page) => {
    const label = v.label.toLowerCase();
    if (label.startsWith(q)) return 0;
    if (label.includes(q)) return 1;
    if ((v.words ?? "").split(" ").some((w) => w.startsWith(q)) || (v.words ?? "").includes(q)) return 2;
    return (p.label + " " + v.note).toLowerCase().includes(q) ? 3 : 9;
  };
  return pagesFor(can)
    .flatMap((p) => p.groups.flatMap((g) => g.pages.map((v) => ({ rank: score(p, v), href: hrefOf(p, v), label: v.id ? v.label : p.label, where: p.label }))))
    .filter((v) => v.rank < 9)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 8)
    .map(({ rank: _rank, ...v }) => v);
}

/** Addresses from the menus before products. Bookmarks, alert emails and guides still use them. */
export const OLD_LINKS: Record<string, Record<string, string>> = {
  management: {
    review: "/review", "guest-test": "/network/guest-test", "system-status": "/system", monitor: "/system/monitor", "service-containers": "/system/services", "cast-controller": "/casting/paired", "tv-resets": "/casting/quality",
    "backend-detail": "/system/server", "network-iptv": "/network/interfaces", "pms-integration": "/system/pms", maintenance: "/system/backups",
    announcements: "/iptv/announcements", media: "/iptv/media", landing: "/casting/landing", iptv: "/iptv/channels", "guest-requests": "/rooms/requests",
    "guest-survey": "/rooms/survey", "room-tablets": "/rooms/tablets", "wake-up-calls": "/rooms/wake-ups", "guest-list": "/rooms/guests",
    schedules: "/iptv/events", directory: "/iptv/services", connectivity: "/gateway", "wifi-activity": "/gateway/activity", "wifi-codes": "/gateway/codes",
    "wifi-online": "/gateway/devices", "wifi-usage": "/gateway/usage",
  },
  admin: {
    "": "/", menus: "/iptv/menus", services: "/iptv/services", pages: "/iptv/pages", schedules: "/iptv/events", media: "/iptv/media", landing: "/casting/landing",
    announcements: "/iptv/announcements", "tv-home": "/iptv/classes", "tv-assign": "/iptv/assignments", "media-library": "/iptv/media",
  },
  config: {
    "": "/system", network: "/network/interfaces", device: "/system/hardware", security: "/security", tv: "/iptv/models", status: "/system/server",
    "local-info": "/system/location", vod: "/iptv/media", users: "/system/users", audit: "/system/audit",
    "wifi-plans": "/gateway/plans", "wifi-devices": "/gateway/allowed", "wifi-portal": "/gateway/portals", general: "/gateway/portals",
  },
  devices: {
    "": "/rooms/devices", all: "/rooms/devices", online: "/rooms/devices?status=online", offline: "/rooms/devices?status=offline",
    attention: "/rooms/devices?status=attention", rooms: "/rooms/floors", casting: "/casting/chromecasts?status=casting", setup: "/rooms/setup",
    discover: "/casting/discovery", activity: "/rooms/activity", cli: "/system/cli",
  },
};

/** Where an old address leads now. Null when the page is already the right one. */
export function oldLink(workspace: string, query: string, hash: string): string | null {
  const sections = OLD_LINKS[workspace];
  const section = new URLSearchParams(query).get("section") ?? hash.replace("#", "");
  return sections?.[section] ?? sections?.[""] ?? null;
}
