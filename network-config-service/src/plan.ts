import { routing, compile } from "./live-routing.js";
import { z } from "zod";
import { MANAGEMENT_SUBNET, networks, PHYSICAL_PORTS, PORT_ROLES, type PortsConfig, type ZoneConfig } from "./types.js";

const ip = z.ipv4();
const net = z.string().regex(/^[0-9.]{7,15}\/(?:[1-9]|[12]\d|3[012])$/);
const id = z.enum(["port1", "port2", "port3", "port4", "port5", "port6"]);
const vid = z.number().int().min(1).max(4094);
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 &'()/._-]{0,39}$/, "Use letters, numbers and spaces for the name");
const network = z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/, "Choose a network");
/** What each extra DHCP option carries. The gateway's own (router, lease, portal) can't be replaced here. */
export const DHCP_OPTIONS: Record<number, "addresses" | "hex" | "text"> = { 42: "addresses", 43: "hex", 66: "text", 67: "text", 138: "addresses", 150: "addresses", 160: "text" };
const optionValue = {
  addresses: /^\d{1,3}(\.\d{1,3}){3}( *, *\d{1,3}(\.\d{1,3}){3}){0,7}$/,
  hex: /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){0,63}$/,
  // Printable, without the characters networkd or dnsmasq give a meaning.
  text: /^[A-Za-z0-9:/._~?&=@+-]{1,200}$/,
};
/** Option 43 as [code, bytes] fields, the layout access points and set-top boxes read. Null when it isn't in that layout. */
export function vendorFields(hex: string): [number, number[]][] | null {
  const bytes = hex.split(":").map((v) => parseInt(v, 16));
  const fields: [number, number[]][] = [];
  for (let i = 0; i < bytes.length; ) {
    const [code, length] = [bytes[i], bytes[i + 1]];
    const data = bytes.slice(i + 2, i + 2 + length);
    if (!code || code === 255 || !length || data.length !== length || fields.some(([c]) => c === code)) return null;
    fields.push([code, data]);
    i += 2 + length;
  }
  return fields;
}
export const listOf = (text: string) => text.split(",").map((v) => v.trim());
export const host = z
  .string()
  .regex(
    /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/,
    "Use a full lower-case name such as login.example.com",
  );
/** Goes into strongSwan's settings as it is, so only plain characters. */
const ikeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9@._-]{0,99}$/, "Use letters, numbers, dots and @ for an ID");
const listName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/, "Use a name beginning with a letter, up to 32 characters");
const pool = z
  .object({
    start: ip,
    end: ip,
    lease: z.number().int().min(60).max(604800),
    dns: z.array(ip).min(1).max(3).optional(),
    domain: host.optional(),
    options: z.array(
      z.object({ code: z.number().int(), value: z.string().max(400) }).strict().refine(
        ({ code, value }) => {
          const kind = DHCP_OPTIONS[code];
          return !!kind && optionValue[kind].test(value) && (kind !== "hex" || !!vendorFields(value)) && (kind !== "addresses" || listOf(value).every((v) => ip.safeParse(v).success));
        }, "Check the DHCP option. Option 43 takes fields such as 01:04:0a:1e:00:09 (code, length, value)"),
    ).max(8).optional(),
    reserved: z.array(
      z.object({ name: label, mac: z.string().regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/, "Enter a MAC address such as 00:11:22:33:44:55"), address: ip }).strict(),
    ).max(256).optional(),
  })
  .strict()
  .optional();
const qos = z
  .object({
    downKbps: z.number().int().min(1000).max(10000000),
    upKbps: z.number().int().min(1000).max(10000000),
    priorityKbps: z.number().int().min(100).max(10000000),
  })
  .strict()
  .optional();
const preAuth = { qos, preAuthHttps: z.array(ip).max(32).optional(), preAuthSites: z.array(host).max(64).optional() };
const switches = { relay: z.array(ip).min(1).max(2).optional(), off: z.boolean().optional(), signIn: z.boolean().optional(), nat: z.boolean().optional(), dhcp: z.boolean().optional() };
const portNumber = z.number().int().min(1).max(65535);
const service = { port: portNumber.optional(), portEnd: portNumber.optional() };
const publicKey = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/, "Paste the whole public key");

/** SSH, names, addresses, support VPN and the published apps. A forward here would cut staff or guests off. */
const OWN_PORTS = { tcp: [22, 53, 3000, 4000, 4100, 5173, 8080], udp: [53, 67, 68, 5353, 51820] };
/** Used by the support tunnel. */
const SUPPORT_PORT = 51820;
/** Never the guest network: guests' own devices must not be reachable from the internet. */
/** Ports such as 443 or 10000-10020. */
const ports = z.array(z.string().regex(/^[1-9]\d{0,4}(-[1-9]\d{0,4})?$/, "Enter ports such as 443 or 10000-10020")).min(1).max(32).optional();
const FORWARD_TO = ["CORPORATE", "IPTV", "PMS", "LAN"];
const schema = z
  .object({
    version: z.literal(2),
    ports: z
      .array(
        z
          .object({
            portId: id,
            interfaceName: z.string().regex(/^(port|pppoe)[1-6]$/),
            role: z.enum(PORT_ROLES),
            mode: z.enum(["ACCESS", "TRUNK"]),
            vlanIds: z.array(vid).max(64),
            bond: z.object({ with: z.array(id).min(1).max(3), mode: z.enum(["LACP", "BACKUP"]) }).strict().optional(),
            subnet: net.optional(),
            uplink: z
              .object({
                target: ip,
                port: z.number().int().min(1).max(65535),
                weight: z.number().int().min(1).max(100),
                tier: z.number().int().min(1).max(4),
                maxMs: z.number().int().min(20).max(2000).optional(),
                maxJitter: z.number().int().min(5).max(500).optional(),
                maxLoss: z.number().int().min(1).max(50).optional(),
              })
              .strict()
              .optional(),
            ...preAuth,
            name: label.optional(),
            tags: z
              .array(
                z.object({ id: vid, subnet: net, pool, name: label.optional(), service: z.enum(["GUEST", "LAN"]).optional(), internet: z.boolean().optional(), access: z.boolean().optional(), ...switches, ...preAuth }).strict(),
              )
              .max(64)
              .optional(),
            staticWan: z
              .object({ address: net, gateway: ip, dns: z.array(ip).min(1).max(3) })
              .strict()
              .optional(),
            pppoe: z
              .object({
                user: z.string().regex(/^[\x21-\x7e]{1,128}$/, "Enter the PPPoE username from the provider").refine((v) => !/["'\\]/.test(v), "Quotes and backslashes can’t be used in the PPPoE username"),
                key: z.string().regex(/^[a-f0-9]{32}$/, "Enter the PPPoE password"),
                dns: z.array(ip).min(1).max(3),
                vlan: vid.optional(),
                service: z.string().regex(/^[A-Za-z0-9 ._-]{1,64}$/, "Use letters, numbers and spaces for the PPPoE service name").optional(),
              })
              .strict()
              .optional(),
            pool,
            internet: z.boolean().optional(),
            access: z.boolean().optional(),
            ...switches,
          })
          .strict(),
      )
      .min(3)
      .max(PHYSICAL_PORTS.length),
    guestDns: z
      .object({
        servers: z.array(ip).max(3).optional(),
        names: z.array(z.object({ name: host, address: ip }).strict()).max(64).optional(),
      })
      .strict()
      .optional(),
    addressLists: z
      .array(
        z
          .object({
            name: listName,
            entries: z
              .array(z.union([ip, net]))
              .min(1)
              .max(64),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    dynamic: routing.optional(),
    routes: z
      .array(
        z
          .object({
            portId: id,
            destination: net,
            alternate: ip.optional(),
            gateway: ip,
            metric: z.number().int().min(1).max(65535),
          })
          .strict(),
      )
      .max(64),
    securityZones: z.array(z.strictObject({ name: label, members: z.array(network).min(1).max(128) })).max(64).optional(),
    forwards: z
      .array(
        z
          .object({
            name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/, "Use letters, numbers and spaces for the name"),
            protocol: z.enum(["tcp", "udp"]),
            port: z.number().int().min(1).max(65535),
            to: ip,
            off: z.boolean().optional(),
            targetNetwork: network.optional(),
            sourceList: listName.optional(),
            toPort: z.number().int().min(1).max(65535),
            sources: z.array(z.union([ip, net])).min(1).max(32).optional(),
            wan: id.optional(),
            address: ip.optional(),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    rules: z
      .array(
        z
          .object({
            name: label.optional(),
            off: z.boolean().optional(),
            window: z.strictObject({
              days: z.array(z.number().int().min(0).max(6)).min(1).max(7)
                .refine(days => new Set(days).size === days.length, "Choose each day once"),
              start: z.number().int().min(0).max(1439),
              end: z.number().int().min(0).max(1439),
            }).refine(t => t.start !== t.end, "Choose different start and end times").optional(),
            from: network,
            sourceList: listName.optional(),
            destinationList: listName.optional(),
            to: network,
            protocol: z.enum(["tcp", "udp", "any"]),
            ...service,
            action: z.enum(["accept", "drop"]),
          })
          .strict(),
      )
      .max(128),
    mappings: z
      .array(z.object({ name: label, wan: id, address: ip, to: ip, tcp: ports, udp: ports, sourceList: listName.optional(), sources: z.array(z.union([ip, net])).min(1).max(32).optional() }).strict())
      .max(64)
      .optional(),
    nat: z.array(z.object({ name: label, from: network, wan: z.union([id, z.literal("routed"), z.literal("relay")]), address: ip }).strict()).max(32).optional(),
    steering: z
      .array(
        z
          .object({ name: label, from: network, destinationList: listName.optional(), sites: z.array(host).min(1).max(100).optional(), protocol: z.enum(["tcp", "udp", "any"]).optional(), ...service, wan: z.union([id, z.literal("best")]), only: z.boolean().optional() })
          .strict(),
      )
      .max(64)
      .optional(),
    multicast: z
      .object({ networks: z.array(network).min(1, "Choose at least one network").max(31), from: network.optional(), channels: z.array(z.union([ip, net])).min(1).max(64).optional(), sources: z.array(z.union([ip, net])).min(1).max(32).optional() })
      .strict()
      .optional(),
    vpn: z
      .object({
        port: z.number().int().min(1024).max(65535),
        subnet: net,
        staff: z.array(z.object({ name: label, publicKey, address: ip, access: z.array(network).max(32) }).strict()).max(100),
        sites: z
          .array(
            z
              .object({
                name: label,
                publicKey,
                endpoint: z.string().regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+:[1-9]\d{0,4}$/, "Enter an address and port such as vpn.example.com:51821").optional(),
                networks: z.array(net).min(1).max(32),
                access: z.array(network).max(32),
              })
              .strict(),
          )
          .max(50),
      })
      .strict()
      .optional(),
    tunnels: z
      .array(
        z
          .object({
            id: z.number().int().min(1).max(50),
            name: label,
            remote: z.union([ip, host], { error: "Enter the other side's address or full name" }).optional(),
            theirId: ikeId.optional(),
            ourId: ikeId.optional(),
            key: z.string().regex(/^[a-f0-9]{32}$/, "Enter or create a shared key"),
            networks: z.array(net).min(1, "Enter at least one of their networks").max(32),
            access: z.array(network).min(1, "Choose at least one network here").max(32),
          })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();

import { numberOf, dotted, range } from "./ipv4.js";
export { numberOf, dotted, range };
export function upgrade(c: PortsConfig, zones: ZoneConfig): PortsConfig {
  if (c.version === 2) return c;
  return {
    version: 2,
    routes: [],
    rules: [],
    ports: c.ports.map((p) => {
      if (p.role === "VLAN_TRUNK")
        return {
          ...p,
          tags: p.vlanIds.map((id) => ({ id, subnet: zones.tvSubnetOctetPrefix + "." + id + ".0/24" })),
        };
      if (p.role === "HOTSPOT" || p.role === "CORPORATE")
        return {
          ...p,
          vlanIds: [],
          subnet: p.role === "HOTSPOT" ? zones.guestSubnet : zones.corporateSubnet,
          internet: true,
        };
      return { ...p };
    }),
  };
}
const labels: Record<string, string> = {
  ports: "Port", forwards: "Port forward", mappings: "One-to-one address", routes: "Route", rules: "Policy", nat: "Source address", steering: "Line rule", vpn: "VPN", staff: "person", sites: "hotel", tags: "network", pool: "DHCP", reserved: "fixed address", options: "option", preAuthSites: "website", guestDns: "Guest DNS", servers: "server", names: "hotel name",
};
/** ports.1.preAuthSites.0 is "Port 2 website 1" on the staff screen. */
const where = (path: PropertyKey[]) =>
  path.map((p) => (typeof p === "number" ? p + 1 : (labels[String(p)] ?? String(p).replace(/[A-Z]/g, (c) => " " + c.toLowerCase())))).join(" ");
export function checkPlan(c: PortsConfig): string[] {
  const parsed = schema.safeParse(c);
  if (!parsed.success) return parsed.error.issues.map((i) => where(i.path) + " · " + i.message);
  const { ports, routes, rules } = parsed.data;
  const inside = networks(parsed.data as PortsConfig);
  const errors: string[] = [];
  const seen = new Set<string>();
  function once(key: string) {
    if (seen.has(key)) errors.push("Duplicate " + key);
    seen.add(key);
  }
  const wans = ports.filter((p) => p.role === "WAN");
  if (!wans.length) errors.push("Assign at least one WAN port");
  if (!inside.some((n) => n.role === "HOTSPOT")) errors.push("Assign at least one guest network");
  if (ports.filter((p) => p.role === "CORPORATE").length !== 1)
    errors.push("Assign exactly one staff network port");
  if (ports.filter((p) => p.role === "MGMT").length > 1)
    errors.push("Only one management port is supported");
  if (ports.filter((p) => p.role === "PAIR").length > 1)
    errors.push("Only one port can go to a spare device");
  if (ports.filter((p) => p.role === "PMS").length > 1)
    errors.push("Only one dedicated PMS link is supported");
  const segments: { start: number; end: number; label: string }[] = [];
  for (const p of ports) {
    const name = p.portId,
      role = p.role;
    once(name);
    const reject = (msg: string) => errors.push(name + " · " + msg);
    if (p.interfaceName !== (p.pppoe ? "pppoe" + name.slice(4) : name)) reject("Invalid interface");
    for (const scope of [p, ...(p.tags ?? [])]) {
      if (!scope.relay) continue;
      if (!(scope === p ? role === "HOTSPOT" : "service" in scope && scope.service === "GUEST") || scope.dhcp !== false)
        reject("DHCP relay requires a guest interface with its local DHCP server off");
      const staff = ports.find(v => v.role === "CORPORATE");
      const subnet = staff?.subnet && range(staff.subnet);
      if (!subnet || scope.relay.some(ip => numberOf(ip) <= subnet.start + 1 || numberOf(ip) >= subnet.end ||
          (staff.pool && staff.dhcp !== false && numberOf(ip) >= numberOf(staff.pool.start) && numberOf(ip) <= numberOf(staff.pool.end))))
        reject("Choose fixed DHCP relay targets on the staff network outside its address pool");
      if (new Set(scope.relay).size !== scope.relay.length) reject("Duplicate DHCP relay target");
    }
    if (p.qos && role !== "HOTSPOT") reject("QoS requires a guest interface");
    if (p.uplink && (role !== "WAN" || wans.length === 1)) reject("Uplink probes require multiple WANs");
    if (role === "WAN" && wans.length > 1 && !p.uplink) reject("Set an address to check for each internet line");
    if (p.pppoe && p.staticWan) reject("Use either PPPoE or a fixed address");
    const trunk = role === "VLAN_TRUNK";
    if (p.bond && !trunk) reject("Only a port used for Shared (VLANs) can be joined with others");
    for (const other of p.bond?.with ?? []) {
      once("joined port " + other.slice(4));
      if (ports.find((v) => v.portId === other)?.role !== "SPARE") reject("Port " + other.slice(4) + " must be unused before it can be joined");
    }
    const access = !trunk && !["SPARE", "WAN", "MGMT", "PAIR"].includes(role);
    if (
      p.mode !== (trunk ? "TRUNK" : "ACCESS") ||
      (trunk
        ? !p.tags?.length || p.tags.map((t) => t.id).join() !== p.vlanIds.join()
        : p.tags || p.vlanIds.length)
    )
      reject("Check VLAN tagging");
    if (
      !!p.subnet !== access ||
      (role !== "WAN" && (p.staticWan || p.pppoe)) ||
      ((p.preAuthHttps || p.preAuthSites) && role !== "HOTSPOT") ||
      (p.pool && !["LAN", "IPTV", "CORPORATE", "HOTSPOT"].includes(role)) ||
      (p.internet !== undefined && !["LAN", "IPTV", "CORPORATE", "HOTSPOT"].includes(role)) ||
      (p.access && !["LAN", "IPTV", "CORPORATE"].includes(role)) ||
      ((p.nat !== undefined || p.dhcp !== undefined) && !["LAN", "IPTV", "CORPORATE", "HOTSPOT"].includes(role)) ||
      (p.off !== undefined && !["LAN", "IPTV", "CORPORATE", "HOTSPOT", "PMS"].includes(role)) ||
      (p.signIn !== undefined && role !== "HOTSPOT")
    )
      reject("Incompatible settings for " + role);
    if (p.off && role === "CORPORATE") reject("The staff network can’t be turned off. It is the way back in");
    for (const id of p.vlanIds) once("VLAN " + id);
    for (const t of p.tags ?? [])
      if (t.service !== "GUEST" && (t.qos || t.preAuthHttps || t.preAuthSites || t.signIn !== undefined)) reject("VLAN " + t.id + " · Sign-in settings need a guest network");
      else if (t.service === "GUEST" && t.access) reject("VLAN " + t.id + " · Access points can’t ask from a guest network");
    const guestSubnets = [role === "HOTSPOT" ? p.subnet : undefined, ...(p.tags ?? []).filter((t) => t.service === "GUEST").map((t) => t.subnet)];
    for (const cidr of [p.subnet, p.staticWan?.address, ...(p.tags ?? []).map((t) => t.subnet), role === "MGMT" ? MANAGEMENT_SUBNET : undefined]) {
      if (!cidr) continue;
      const r = range(cidr);
      const host = (n: number) => n > r.start && n < r.end;
      if (
        !r.valid ||
        r.bits < 8 ||
        r.bits > 30 ||
        (guestSubnets.includes(cidr) && (r.bits < 16 || r.bits > 27)) ||
        (role === "WAN" ? !host(r.value) : r.start !== r.value)
      )
        reject(
          role === "WAN"
            ? "Use a static host address with prefix"
            : guestSubnets.includes(cidr)
              ? "Guest network must be an aligned /16 to /27"
              : "Use a network address with prefix /8 to /30",
        );
      if (p.staticWan && (!host(numberOf(p.staticWan.gateway)) || numberOf(p.staticWan.gateway) === r.value))
        reject("Choose a different gateway on the WAN subnet");
      const scope = p.pool ?? p.tags?.find((t) => t.subnet === cidr)?.pool;
      if (scope) {
        const start = numberOf(scope.start),
          end = numberOf(scope.end);
        if (!host(start) || !host(end) || start > end || start <= r.start + 1)
          reject("DHCP range must be ordered, within the subnet and exclude its gateway");
        if (scope.dns && guestSubnets.includes(cidr)) reject("Guests look names up through this gateway. Set the servers under Guest DNS");
        for (const o of scope.options ?? []) once(cidr + " DHCP option " + o.code);
        for (const d of scope.reserved ?? []) {
          once(cidr + " device " + d.mac);
          once("fixed address " + d.address);
          if (!host(numberOf(d.address)) || numberOf(d.address) === r.start + 1)
            reject(d.name + " · Choose a fixed address inside " + cidr);
        }
      }
      for (const other of segments)
        if (r.start <= other.end && r.end >= other.start) reject(cidr + " overlaps " + other.label);
      segments.push({ ...r, label: name + " " + cidr });
    }
  }
  for (const wan of wans) {
    if (!wan.uplink) continue;
    const { target } = wan.uplink;
    const addr = range(target + "/32");
    if (
      !addr.valid ||
      segments.some(
        (s) =>
          addr.value >= s.start &&
          addr.value <= s.end &&
          (!s.label.startsWith(wan.portId + " ") ||
            [s.start, s.end, numberOf(wan.staticWan!.address.split("/")[0])].includes(addr.value)),
      )
    )
      errors.push(wan.portId + " · Use a unicast probe on this WAN or beyond its gateway");
  }
  const guestSettings = ports.flatMap((p) => [
    ...(p.role === "HOTSPOT" ? [{ id: p.portId as string, preAuthSites: p.preAuthSites, preAuthHttps: p.preAuthHttps }] : []),
    ...(p.tags ?? []).filter((t) => t.service === "GUEST").map((t) => ({ id: "vlan" + t.id, preAuthSites: t.preAuthSites, preAuthHttps: t.preAuthHttps })),
  ]);
  for (const guest of guestSettings) for (const site of guest.preAuthSites ?? []) once(guest.id + " website " + site);
  const { servers = [], names = [] } = parsed.data.guestDns ?? {};
  for (const { name } of names) once("DNS name " + name);
  for (const addr of servers) once("DNS server " + addr);
  for (const addr of [...servers, ...names.map((n) => n.address)])
    if (!range(addr + "/32").valid) errors.push("Guest DNS · " + addr + " is not a usable address");
  for (const guest of guestSettings)
    for (const addr of guest.preAuthHttps ?? []) {
      once(guest.id + " HTTPS exception " + addr);
      const n = numberOf(addr);
      if (
        !range(addr + "/32").valid ||
        /^(10\.|100\.(6[4-9]|[789]\d|1[01]\d|12[0-7])\.|172\.(1[6-9]|2\d|3[01])\.|192\.(0\.|168\.|88\.99\.)|198\.(1[89]\.|51\.100\.)|203\.0\.113\.)/.test(
          addr,
        ) ||
        segments.some((s) => n >= s.start && n <= s.end) ||
        routes.some((r) => {
          const d = range(r.destination);
          return n >= d.start && n <= d.end;
        })
      )
        errors.push("Pre-login HTTPS requires a public, non-site IPv4 address");
    }
  for (const [i, route] of routes.entries()) {
    const p = ports.find((p) => p.portId === route.portId);
    const link = p?.subnet ?? p?.staticWan?.address;
    const dest = range(route.destination);
    const fail = (msg: string) => errors.push("Route " + (i + 1) + " · " + msg);
    if (!link || p?.role === "HOTSPOT") fail("Choose a static non-guest access port");
    else {
      const r = range(link);
      if (route.alternate === route.gateway) fail("Choose two distinct next hops");
      for (const addr of [route.gateway, route.alternate]) {
        if (!addr) continue;
        const hop = numberOf(addr);
        if (hop <= r.start || hop >= r.end || hop === (p?.staticWan ? r.value : r.start + 1))
          fail("Next hop must be another host on the selected link");
        if (p?.pool && hop >= numberOf(p.pool.start) && hop <= numberOf(p.pool.end))
          fail("Next hop overlaps the DHCP pool");
      }
    }
    if (!dest.valid || dest.start !== dest.value || dest.bits < 8)
      fail("Enter a destination network /8 to /32");
    if (segments.some((r) => dest.start <= r.end && dest.end >= r.start))
      fail("Destination overlaps a connected network");
    once("route " + route.destination + " metric " + route.metric);
  }
  const lists = new Map<string, ReturnType<typeof range>[]>();
  for (const list of parsed.data.addressLists ?? []) {
    once("address list " + list.name.toLowerCase());
    const blocks = list.entries.map((entry) => range(entry.includes("/") ? entry : entry + "/32"));
    blocks.sort((a, b) => a.start - b.start);
    if (
      blocks.some(
        (b, i) => !b.valid || b.bits < 8 || b.value !== b.start || (i && blocks[i - 1].end >= b.start),
      )
    )
      errors.push(list.name + " · Use distinct hosts or non-overlapping aligned /8 to /32 networks");
    lists.set(list.name, blocks);
  }
  const find = (id: string) => inside.find((n) => n.id === id);
  const wanOf = (id?: string) => (id ? wans.find((p) => p.portId === id) : wans[0]);
  /** An extra public address has to come from the line's own block. */
  const publicAddress = (address: string, wan?: (typeof wans)[number]) => {
    if (!wan?.staticWan) return "Set a fixed address on that internet line first";
    const r = range(wan.staticWan.address), n = numberOf(address);
    if (n <= r.start || n >= r.end) return "Choose an address inside " + wan.staticWan.address;
    return n === numberOf(wan.staticWan.gateway) ? "Choose another address. This one is the provider's router" : null;
  };
  const badPorts = (s: { protocol?: string; port?: number; portEnd?: number }) =>
    (s.protocol ?? "any") === "any"
      ? s.port || s.portEnd ? "Leave the port empty for every service" : null
      : !s.port ? "Enter a port" : s.portEnd && s.portEnd <= s.port ? "Enter a port range from low to high" : null;
  const { multicast } = parsed.data;
  if (multicast) {
    const fail = (msg: string) => errors.push("TV multicast · " + msg);
    const allowed = (key: string) => {
      const role = find(key)?.role;
      if (role === "HOTSPOT") fail("Guests can't be part of it");
      else if (role !== "IPTV" && role !== "LAN") fail("Choose a TV or private network");
    };
    for (const key of multicast.networks) { once("TV multicast network " + key); allowed(key); }
    if (!multicast.from) { if (multicast.channels || multicast.sources) fail("Choose where the channels come from"); }
    else {
      if (!wans.some((p) => p.portId === multicast.from)) allowed(multicast.from);
      if (!multicast.channels) fail("Enter the channels to pass on");
      if (!multicast.networks.some((key) => key !== multicast.from)) fail("Choose another network to pass channels to");
    }
    const block = (v: string) => range(v.includes("/") ? v : v + "/32");
    // 224.0.0.x belongs to the networks themselves and never crosses a router.
    if ((multicast.channels ?? []).some((v) => { const b = block(v); return b.value !== b.start || b.start < numberOf("224.0.1.0") || b.end > numberOf("239.255.255.255"); }))
      fail("Enter multicast addresses from 224.0.1.0 to 239.255.255.255, or aligned ranges of them");
    if ((multicast.sources ?? []).some((v) => { const b = block(v); return !b.valid || b.value !== b.start; })) fail("Enter each sender as an address or a network");
    for (const set of [multicast.channels, multicast.sources]) {
      const blocks = (set ?? []).map(block).sort((a, b) => a.start - b.start);
      if (blocks.some((b, k) => k && blocks[k - 1].end >= b.start)) fail("Enter each address once");
    }
  }
  const { forwards = [], mappings = [], nat = [], steering = [], vpn } = parsed.data;
  /** The device inside, and who may reach it. */
  for (const zone of parsed.data.securityZones ?? []) {
    once("security zone " + zone.name.toLowerCase());
    const guests = zone.members.some((id) => find(id)?.role === "HOTSPOT");
    for (const id of zone.members) {
      once("zone member " + id);
      const member = find(id);
      if (!member) errors.push(zone.name + " · Unknown inside network " + id);
      else if (guests && member.role !== "HOTSPOT") errors.push(zone.name + " · Keep guest networks in a separate zone");
    }
  }
  const reachable = (r: { to: string; targetNetwork?: string; sourceList?: string; sources?: string[] }, fail: (msg: string) => void) => {
    const n = numberOf(r.to);
    const home = inside.find((p) => FORWARD_TO.includes(p.role) && n >= range(p.subnet).start && n <= range(p.subnet).end);
    if (!home) fail("Choose a device on the staff, IPTV, PMS or private network");
    else if (r.targetNetwork && r.targetNetwork !== home.id) fail("Device is outside the selected network");
    else if (n <= range(home.subnet).start + 1 || n >= range(home.subnet).end) fail("Enter the address of another device, not this one");
    if (r.sourceList && !lists.has(r.sourceList)) fail("Unknown source address list " + r.sourceList);
    if (r.sourceList && r.sources) fail("Choose either an address list or individual sources");
    const blocks = (r.sources ?? []).map((s) => range(s.includes("/") ? s : s + "/32")).sort((a, b) => a.start - b.start);
    if (blocks.some((b, k) => !b.valid || b.value !== b.start || (k && blocks[k - 1].end >= b.start)))
      fail("Enter each allowed source once, as an address or a network");
  };
  for (const [i, f] of forwards.entries()) {
    const fail = (msg: string) => errors.push("Port forward " + (i + 1) + " · " + msg);
    const wan = wanOf(f.wan);
    if (forwards.slice(0, i).some((p) => wanOf(p.wan)?.portId === wan?.portId &&
        p.protocol === f.protocol && p.port === f.port && !!p.address !== !!f.address))
      fail("A line-wide port conflicts with a specific VIP on the same line");
    if (!f.address && mappings.some((m) => m.wan === wan?.portId && m[f.protocol]?.some((p) => {
      const [a,b=a] = p.split("-").map(Number);
      return a <= f.port && f.port <= b;
    }))) fail("A line-wide port conflicts with a one-to-one service. Choose a specific public address");
    once("outside port " + [f.address ?? "", f.wan ?? wans[0]?.portId, f.protocol, f.port].filter(Boolean).join(" "));
    if (!wan) fail("Choose an internet line");
    const own = !f.address || f.address === wan?.staticWan?.address.split("/")[0];
    if (f.address) {
      const problem = publicAddress(f.address, wan);
      if (problem) fail(problem);
    }
    if (own && (OWN_PORTS[f.protocol].includes(f.port) || (f.protocol === "udp" && f.port === vpn?.port)))
      fail("Port " + f.port + " is used by this device. Choose another outside port");
    reachable(f, fail);
  }
  for (const [i, m] of mappings.entries()) {
    const fail = (msg: string) => errors.push("One-to-one address " + (i + 1) + " · " + msg);
    const wan = wans.find((w) => w.portId === m.wan);
    once("one-to-one address for " + m.to + " on " + m.wan);
    const problem = publicAddress(m.address, wan);
    if (problem) fail(problem);
    else if (m.address === wan!.staticWan!.address.split("/")[0]) fail("This is the line's own address. Choose another one from the block");
    else if ([...mappings.filter((o) => o !== m), ...nat, ...forwards].some((o) => o.address === m.address)) fail(m.address + " is already used by another rule");
    reachable(m, fail);
    for (const list of [m.tcp, m.udp]) {
      const open = (list ?? []).map((p) => p.split("-").map(Number)).map(([a, b = a]) => ({ a, b })).sort((x, y) => x.a - y.a);
      if (open.some((p, k) => p.b > 65535 || p.b < p.a || (k && open[k - 1].b >= p.a))) fail("Enter each port once, from 1 to 65535, or a range from low to high");
    }
  }
  for (const [i, n] of nat.entries()) {
    const fail = (msg: string) => errors.push("Source address " + (i + 1) + " · " + msg);
    once("source address for " + n.from + " on " + n.wan);
    const source = find(n.from);
    if (!source) fail("Choose an inside network");
    else if (!source.nat) fail("NAT is off for this network. Turn it on, or remove this rule");
    if (n.wan === "routed" || n.wan === "relay") {
      if (n.wan === "relay") {
        if (n.address !== "10.254.246.2" || !source?.internet) fail("Relay needs internet access and its private tunnel address");
        if (wans.filter(w => w.uplink).length < 2) fail("Monitor both internet lines before using the relay");
        if (vpn && vpn.port >= 51901 && vpn.port <= 51903) fail("The relay reserves UDP ports 51901 to 51903");
        if (source && forwards.some(f => !f.off && numberOf(f.to) >= range(source.subnet).start && numberOf(f.to) <= range(source.subnet).end))
          fail("Remove inbound port forwards to this network before selecting the relay");
        if (steering.some(s => s.from === n.from)) fail("Remove line steering before selecting the relay");
        const block = range("10.254.246.0/29");
        if (segments.some(s => s.start <= block.end && s.end >= block.start)) fail("The relay subnet overlaps a connected network");
      }
      // This /32 is delivered by routing, never by ARP on a particular WAN.
      if (wans.length < 2) fail("A shared routed address requires multiple internet lines");
      const addr = range(n.address + "/32");
      if (!addr.valid || segments.some(s => addr.value >= s.start && addr.value <= s.end) ||
          wans.some(w => w.uplink?.target === n.address))
        fail("Use a routed unicast address outside all connected networks and probe addresses");
      if (nat.some(other => other !== n && other.from === n.from))
        fail("Remove other source addresses for this network before using all lines");
      const subnet = source && range(source.subnet);
      if (subnet && mappings.some(m => numberOf(m.to) >= subnet.start && numberOf(m.to) <= subnet.end))
        fail("A one-to-one address would override the shared source address");
      continue;
    }
    const problem = publicAddress(n.address, wans.find((w) => w.portId === n.wan));
    if (problem) fail(problem);
  }
  const listed = (name: string | undefined, within?: string) => {
    if (!name) return true;
    const blocks = lists.get(name), area = within && range(within);
    return !!blocks && !(area && blocks.some((b) => b.start < area.start || b.end > area.end));
  };
  if (steering.length && wans.length < 2) errors.push("Line rules need at least two internet lines");
  for (const [i, s] of steering.entries()) {
    const fail = (msg: string) => errors.push("Line rule " + (i + 1) + " · " + msg);
    if (!find(s.from)) fail("Choose an inside network");
    if (s.wan !== "best" && !wans.some((w) => w.portId === s.wan)) fail("Choose an internet line");
    if (s.wan === "best" && s.only) fail("The best line changes, so this can't be kept to one line");
    if (!listed(s.destinationList)) fail("Choose an address list that exists");
    if (s.sites) {
      // Their addresses are learned from the gateway's own DNS, which only guests always use.
      if (find(s.from)?.role !== "HOTSPOT") fail("Apps and websites can only be matched on a guest network");
      if (s.destinationList) fail("Choose an address list or apps and websites, not both");
      // Until a name has been looked up its address isn't known, so the traffic can't be promised to one line.
      if (s.only) fail("Apps and websites may need to use another line");
    }
    const problem = badPorts(s);
    if (problem) fail(problem);
  }
  for (const [i, rule] of rules.entries()) {
    const fail = (msg: string) => errors.push("Policy " + (i + 1) + " · " + msg);
    const from = find(rule.from), to = find(rule.to), out = wans.some((w) => w.portId === rule.to);
    if (!from) fail("Start from an inside network");
    if (!to && !out) fail("Choose a destination network or the internet");
    if (rule.from === rule.to) fail("Choose two different networks");
    // Guests' devices are strangers. They reach the internet and the sign-in, TV and casting pages, never another network.
    if (to?.role === "HOTSPOT" || (from?.role === "HOTSPOT" && to)) fail("Guests can't be connected to another hotel network");
    if (!listed(rule.sourceList, from?.subnet)) fail("Choose a source list that lies within the source network");
    if (!listed(rule.destinationList, to?.subnet)) fail("Choose a valid list within the destination network");
    const problem = badPorts(rule);
    if (problem) fail(problem);
    if (!rule.off) once("policy " + [rule.from, rule.to, rule.protocol, rule.port ?? "", rule.portEnd ?? "", rule.sourceList ?? "*", rule.destinationList ?? "*", rule.window ? [[...rule.window.days].sort().join(","),rule.window.start,rule.window.end].join("/") : "*"].join(" "));
  }
  /** Other places' networks. No two may share addresses, whichever kind of link they use. */
  const areas: { start: number; end: number; label: string }[] = [...segments];
  const beyond = (s: { name: string; networks: string[]; access: string[] }, fail: (msg: string) => void) => {
    for (const cidr of s.networks) {
      const r = range(cidr);
      if (!r.valid || r.start !== r.value || r.bits < 8) fail(s.name + " · Enter networks such as 172.20.0.0/16");
      const clash = areas.find((a) => r.start <= a.end && r.end >= a.start);
      if (clash) fail(s.name + " · " + cidr + " overlaps " + clash.label + ". Two sites can't share the same addresses");
      areas.push({ ...r, label: s.name });
    }
  };
  const opens = (p: { name: string; access: string[] }, fail: (msg: string) => void) => {
    for (const id of p.access) {
      const target = find(id);
      if (!target) fail(p.name + " · Choose networks that exist");
      else if (target.role === "HOTSPOT") fail(p.name + " · A VPN can't open the guest network");
    }
  };
  if (vpn) {
    const fail = (msg: string) => errors.push("VPN · " + msg);
    if (vpn.port === SUPPORT_PORT) fail("Port 51820 is used for engineer support. Choose another");
    const own = range(vpn.subnet);
    if (!own.valid || own.start !== own.value || own.bits < 16 || own.bits > 29) fail("Use a network address with prefix /16 to /29");
    areas.push({ ...own, label: "the VPN" });
    if (segments.some((s) => own.start <= s.end && own.end >= s.start)) fail(vpn.subnet + " overlaps a hotel network");
    for (const s of vpn.sites) {
      once("VPN key " + s.publicKey);
      beyond(s, fail);
    }
    for (const p of vpn.staff) {
      once("VPN key " + p.publicKey);
      once("VPN address " + p.address);
      const n = numberOf(p.address);
      if (n <= own.start + 1 || n >= own.end) fail(p.name + " · Choose an address inside " + vpn.subnet);
    }
    for (const p of [...vpn.staff, ...vpn.sites]) opens(p, fail);
  }
  for (const t of parsed.data.tunnels ?? []) {
    const fail = (msg: string) => errors.push("IPsec link · " + msg);
    once("IPsec link number " + t.id);
    // Keys are looked up by who calls, so two links can't answer to the same name.
    once("IPsec link to " + (t.theirId ?? t.remote));
    if (!t.remote && !t.theirId) fail(t.name + " · Enter their ID, because their address isn't known");
    beyond(t, fail);
    opens(t, fail);
  }
  for (const n of nat.filter(n => n.wan === "routed" || n.wan === "relay")) {
    const block = range(n.wan === "relay" ? "10.254.246.0/29" : n.address + "/32");
    if (areas.slice(segments.length).some(area => block.start <= area.end && block.end >= area.start))
      errors.push("The shared source address overlaps a VPN network");
  }
  if (c.dynamic && !errors.length) {
    try { compile(c); } catch (error) { errors.push((error as Error).message); }
  }
  return errors;
}
