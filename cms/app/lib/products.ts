import type { IconName } from "../components/icons";
import type { Permission } from "./permissions";

/** One page of the console. `note` is the line under its title, `words` are other names people search for. */
export type Page = { id: string; label: string; note: string; perm?: Permission | Permission[]; words?: string; to?: string };
export type Group = { label?: string; pages: Page[] };
export type Product = { id: string; label: string; icon: IconName; groups: Group[] };

const READ: Permission[] = ["system.view", "devices.view"];
const NET = "network.manage", CONTENT = "content.manage", GUESTS = "guests.manage", SEE = "devices.view";

/** Every console page, in menu order. Menus, search, page titles, permissions and addresses all come from here. */
export const PRODUCTS: Product[] = [
  {
    id: "casting", label: "Casting", icon: "cast",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "What guests are casting and which Chromecasts need attention.", perm: [...READ, CONTENT] }] },
      { label: "Devices", pages: [
        { id: "chromecasts", label: "Chromecasts", note: "Every Cast dongle and TV with Cast built in.", perm: SEE, words: "google tv dongle receiver cast built in" },
        { id: "paired", label: "Paired guest devices", note: "Phones and laptops paired to a room, and what they used.", perm: "system.view", words: "sessions phones pairing cast controller unpair" },
        { id: "discovery", label: "Find Chromecasts", note: "Scan the network and add what answers.", perm: "devices.manage", words: "discover scan mdns" },
      ] },
      { label: "Support", pages: [
        { id: "troubleshoot", label: "Troubleshoot a room", note: "Check a room step by step, from the Chromecast to the guest’s phone.", perm: SEE, words: "diagnostics fix cannot cast help" },
      ] },
      { label: "Guest screen", pages: [
        { id: "landing", label: "Casting page", note: "The welcome message, artwork and pairing steps shown on the TV.", perm: CONTENT, words: "landing page customise backdrop qr code" },
      ] },
    ],
  },
  {
    id: "iptv", label: "TV and IPTV", icon: "devices",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "TVs, channels and what guests see on screen.", perm: [SEE, CONTENT] }] },
      { label: "TVs", pages: [
        { id: "tvs", label: "TVs", note: "Every TV and set-top box, with its status and remote control.", perm: SEE, words: "samsung lg philips television inventory" },
        { id: "assignments", label: "Room assignments", note: "Which class each room and TV uses.", perm: CONTENT, words: "assign" },
        { id: "clone", label: "Clone a TV setup", note: "Copy one room’s setup to other rooms.", perm: CONTENT, words: "copy duplicate usb" },
        { id: "models", label: "Models and firmware", note: "The TV models and firmware approved for this property.", perm: "config.manage", words: "clone bundle" },
        { id: "troubleshoot", label: "Troubleshoot a TV", note: "Check a TV and its channels, with the next step for each problem.", perm: SEE, words: "diagnostics no signal fix help" },
      ] },
      { label: "Screen design", pages: [
        { id: "classes", label: "Classes", note: "What a group of TVs shows: tiles, clock, weather and live TV.", perm: CONTENT, words: "tv home layout" },
        { id: "themes", label: "Themes", note: "Colours, fonts and tile style shared by classes.", perm: CONTENT, words: "colour font branding" },
      ] },
      { label: "Channels", pages: [
        { id: "channels", label: "TV and radio channels", note: "The lineup from the headend, with a live signal check.", perm: CONTENT, words: "iptv multicast m3u epg guide lineup radio" },
      ] },
      { label: "Content", pages: [
        { id: "announcements", label: "Announcements", note: "Messages shown on every TV.", perm: CONTENT, words: "message alert ticker" },
        { id: "menus", label: "Hotel menus", note: "Dining and in-room menus for TVs and phones.", perm: CONTENT, words: "food restaurant dining" },
        { id: "services", label: "Hotel services", note: "Concierge and amenity details shown to guests.", perm: CONTENT, words: "directory amenities concierge" },
        { id: "pages", label: "Custom pages", note: "Extra pages guests can open from a tile.", perm: CONTENT },
        { id: "events", label: "Events", note: "Schedules and events shown to guests.", perm: CONTENT, words: "schedule calendar" },
        { id: "media", label: "Media library", note: "Images, videos and playlists used across TVs and pages.", perm: CONTENT, words: "photo video upload vod gallery" },
      ] },
    ],
  },
  {
    id: "rooms", label: "Rooms and iPads", icon: "home",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "Rooms, in-room iPads and guest requests.", perm: [GUESTS, SEE, CONTENT] }] },
      { label: "Rooms", pages: [
        { id: "floors", label: "Rooms by floor", note: "Every device in every room.", perm: SEE, words: "tree" },
        { id: "guests", label: "Guests and rooms", note: "Check guests in and out, and set the name on the TV.", perm: GUESTS, words: "check in check out stay" },
      ] },
      { label: "In-room iPads", pages: [
        { id: "tablets", label: "Room iPads", note: "Pair iPads and see which rooms are online.", perm: GUESTS, words: "tablet bedside room control" },
        { id: "requests", label: "Guest requests", note: "What guests can ask for from the iPad.", perm: CONTENT, words: "housekeeping towels service" },
        { id: "wake-ups", label: "Wake-up calls", note: "Today’s calls, and any that were not answered.", perm: GUESTS, words: "alarm" },
        { id: "survey", label: "Guest survey", note: "Questions guests answer before they leave.", perm: CONTENT, words: "feedback rating" },
      ] },
    ],
  },
  {
    id: "gateway", label: "Guest gateway", icon: "discover",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "Guest networks, sign-in pages and devices online.", perm: [GUESTS, NET] }] },
      { label: "Sign-in", pages: [
        { id: "portals", label: "Captive portals", note: "The sign-in page for each guest network.", perm: NET, words: "captive portal landing splash wi-fi wifi login design" },
        { id: "plans", label: "Plans", note: "Speed, time and device limits guests can choose.", perm: NET, words: "bandwidth price package" },
        { id: "codes", label: "Access codes", note: "Create, print and cancel codes for guests and events.", perm: GUESTS, words: "voucher pass conference" },
      ] },
      { label: "Guests", pages: [
        { id: "devices", label: "Guest devices", note: "Who is online now. Change a speed or sign a device out.", perm: [GUESTS, NET], words: "online clients connected bandwidth" },
        { id: "allowed", label: "Allowed devices", note: "Printers, phones and scanners that skip the sign-in page.", perm: NET, words: "whitelist allowlist voip mac bypass" },
        { id: "usage", label: "Usage", note: "Data and time used by each sign-in.", perm: [GUESTS, NET], words: "report data" },
        { id: "activity", label: "Sign-in activity", note: "Sign-ins and casting over time.", perm: [GUESTS, NET], words: "history chart" },
      ] },
    ],
  },
  {
    id: "security", label: "Security", icon: "shield",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "What is protected, and what was stopped.", perm: NET }] },
      { label: "Firewall", pages: [
        { id: "policies", label: "Policies", note: "What each network may reach. The first match decides.", perm: NET, words: "firewall rules allow block acl" },
        { id: "addresses", label: "Address lists", note: "Named addresses to reuse in policies and line rules.", perm: NET, words: "objects groups" },
        { id: "nat", label: "NAT and port forwarding", note: "Public addresses for networks going out, and for services coming in.", perm: NET, words: "snat dnat source nat virtual ip port forward" },
      ] },
      { label: "Connections", pages: [
        { id: "sd-wan", label: "SD-WAN", note: "Internet line health, failover and which traffic uses which line.", perm: NET, words: "sdwan wan failover load balance uplink steering" },
        { id: "vpn", label: "VPN", note: "Staff access from outside, and links to other sites.", perm: NET, words: "wireguard remote access site to site tunnel" },
        { id: "routes", label: "Routing", note: "", perm: NET, to: "/management/routes" },
      ] },
      { label: "Protection", pages: [
        { id: "threats", label: "Threat protection", note: "Malware, attacks and phishing found in internet traffic.", perm: NET, words: "ids ips antivirus malware isolate quarantine" },
        { id: "apps", label: "Apps and websites", note: "Which apps and websites each network may use.", perm: NET, words: "application control web filter block youtube" },
        { id: "attacks", label: "Attack protection", note: "Devices blocked for attacking this server.", perm: NET, words: "shield brute force scan blocked" },
      ] },
    ],
  },
  {
    id: "management", label: "Management", icon: "configuration",
    groups: [
      { pages: [{ id: "", label: "Overview", note: "The health of this server and its services.", perm: ["system.view", NET, "config.manage", "users.manage"] }] },
      { label: "Network", pages: [
        { id: "interfaces", label: "Interfaces and IPs", note: "What each port is for, and its address.", perm: NET, words: "ports ethernet wan lan ip address static" },
        { id: "networks", label: "Networks and VLANs", note: "Guest, staff, TV and private networks.", perm: NET, words: "vlan subnet tag trunk" },
        { id: "dhcp", label: "DHCP", note: "Address ranges, options and reserved addresses for each network.", perm: NET, words: "lease pool option reservation" },
        { id: "routes", label: "Static routes", note: "Networks reached through another router.", perm: NET, words: "routing next hop" },
        { id: "dns", label: "DNS", note: "The servers guests use, and names inside the hotel.", perm: NET, words: "name server" },
        { id: "map", label: "Network map", note: "Live state of every port, line and network.", perm: NET, words: "topology diagram" },
        { id: "tools", label: "Test and capture", note: "Reach an address, look up a name, see tables or record traffic.", perm: NET, words: "ping traceroute arp packet capture lookup troubleshoot" },
        { id: "history", label: "Change history", note: "Who changed the network, and what.", perm: NET, words: "audit rollback" },
      ] },
      { label: "Devices", pages: [
        { id: "devices", label: "All devices", note: "Every TV, Chromecast and set-top box.", perm: SEE, words: "inventory" },
        { id: "setup", label: "Device setup", note: "Add TVs and iPads by serial number before they arrive.", perm: SEE, words: "enrol provisioning import autopilot" },
        { id: "activity", label: "Device activity", note: "Status changes, actions and who ran them.", perm: SEE, words: "log events" },
        { id: "cli", label: "Command line", note: "Everything about devices, over SSH.", perm: SEE, words: "ssh hotelctl terminal" },
      ] },
      { label: "Server", pages: [
        { id: "monitor", label: "Service monitor", note: "Live checks, incidents and automatic recovery.", perm: "system.view", words: "alerts incidents health" },
        { id: "services", label: "Services", note: "The parts of this server and what each does.", perm: "system.view", words: "containers docker" },
        { id: "hardware", label: "Ports, light and console", note: "The front panel, cable checks and the reset button.", perm: NET, words: "status light led serial console reset button cable" },
        { id: "server", label: "Server details", note: "Release, memory and load.", perm: "system.view", words: "backend version uptime" },
        { id: "backups", label: "Backups", note: "When the last backup ran, and whether it was checked.", perm: "system.view", words: "restore maintenance" },
      ] },
      { label: "Property", pages: [
        { id: "pms", label: "Property system", note: "The link to the hotel’s PMS.", perm: "system.view", words: "pms opera fias ohip integration" },
        { id: "location", label: "Location and weather", note: "Weather, time and flights shown to guests.", perm: "config.manage", words: "airport local info" },
        { id: "alerts", label: "Alert email", note: "Who is told when something fails.", perm: "config.manage", words: "smtp notification" },
      ] },
      { label: "Access", pages: [
        { id: "users", label: "Users and roles", note: "Who can sign in, and what they can do.", perm: "users.manage", words: "staff account password permission" },
        { id: "audit", label: "Audit log", note: "Every change made in this console.", perm: "users.manage", words: "history" },
      ] },
    ],
  },
];

export type Can = (p: Permission) => boolean;
export const allowed = (page: Page, can: Can) => !page.perm || [page.perm].flat().some(can);
export const hrefOf = (product: Product, page: Page) => page.to ?? "/" + product.id + (page.id ? "/" + page.id : "");

export function find(product: string, page: string): { product: Product; group: Group; page: Page } | undefined {
  const p = PRODUCTS.find((v) => v.id === product);
  for (const group of p?.groups ?? []) for (const v of group.pages) if (v.id === page && !v.to) return { product: p!, group, page: v };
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
    .flatMap((p) => p.groups.flatMap((g) => g.pages.filter((v) => !v.to).map((v) => ({ rank: score(p, v), href: hrefOf(p, v), label: v.id ? v.label : p.label, where: p.label }))))
    .filter((v) => v.rank < 9)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 8)
    .map(({ rank: _rank, ...v }) => v);
}

/** Addresses from the menus before products. Bookmarks, alert emails and guides still use them. */
export const OLD_LINKS: Record<string, Record<string, string>> = {
  management: {
    "system-status": "/management", monitor: "/management/monitor", "service-containers": "/management/services", "cast-controller": "/casting/paired",
    "backend-detail": "/management/server", "network-iptv": "/management/interfaces", "pms-integration": "/management/pms", maintenance: "/management/backups",
    announcements: "/iptv/announcements", media: "/iptv/media", landing: "/casting/landing", iptv: "/iptv/channels", "guest-requests": "/rooms/requests",
    "guest-survey": "/rooms/survey", "room-tablets": "/rooms/tablets", "wake-up-calls": "/rooms/wake-ups", "guest-list": "/rooms/guests",
    schedules: "/iptv/events", directory: "/iptv/services", connectivity: "/gateway", "wifi-activity": "/gateway/activity", "wifi-codes": "/gateway/codes",
    "wifi-online": "/gateway/devices", "wifi-usage": "/gateway/usage",
  },
  admin: {
    "": "/iptv", menus: "/iptv/menus", services: "/iptv/services", pages: "/iptv/pages", schedules: "/iptv/events", media: "/iptv/media", landing: "/casting/landing",
    announcements: "/iptv/announcements", "tv-home": "/iptv/classes", "tv-assign": "/iptv/assignments", "media-library": "/iptv/media",
  },
  config: {
    "": "/management", network: "/management/interfaces", device: "/management/hardware", security: "/security", tv: "/iptv/models", status: "/management/server",
    "local-info": "/management/location", vod: "/iptv/media", users: "/management/users", audit: "/management/audit",
    "wifi-plans": "/gateway/plans", "wifi-devices": "/gateway/allowed", "wifi-portal": "/gateway/portals", general: "/gateway/portals",
  },
  devices: {
    "": "/management/devices", all: "/management/devices", online: "/management/devices?status=online", offline: "/management/devices?status=offline",
    attention: "/management/devices?status=attention", rooms: "/rooms/floors", casting: "/casting/chromecasts?status=casting", setup: "/management/setup",
    discover: "/casting/discovery", activity: "/management/activity", cli: "/management/cli",
  },
};

/** Where an old address leads now. Null when the page is already the right one. */
export function oldLink(workspace: string, query: string, hash: string): string | null {
  const sections = OLD_LINKS[workspace];
  const section = new URLSearchParams(query).get("section") ?? hash.replace("#", "");
  return sections?.[section] ?? sections?.[""] ?? null;
}
