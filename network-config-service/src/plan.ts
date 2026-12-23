import { z } from "zod";
import { MANAGEMENT_SUBNET, PHYSICAL_PORTS, PORT_ROLES, type PortsConfig, type ZoneConfig } from "./types.js";

const ip = z.ipv4();
const net = z.string().regex(/^[0-9.]{7,15}\/(?:[1-9]|[12]\d|3[012])$/);
const id = z.enum(["port1", "port2", "port3", "port4", "port5", "port6"]);
const vid = z.number().int().min(1).max(4094);
const pool = z
  .object({ start: ip, end: ip, lease: z.number().int().min(60).max(604800) })
  .strict()
  .optional();
export const host = z
  .string()
  .regex(
    /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/,
    "Use a full lower-case name such as login.example.com",
  );
const listName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/, "Use a name beginning with a letter, up to 32 characters");
/** SSH, names, addresses, support VPN and the published apps. A forward here would cut staff or guests off. */
const OWN_PORTS = { tcp: [22, 53, 3000, 4000, 4100, 5173, 8080], udp: [53, 67, 68, 5353, 51820] };
/** Never the guest network: guests' own devices must not be reachable from the internet. */
const FORWARD_TO = ["CORPORATE", "IPTV", "PMS", "LAN"];
const schema = z
  .object({
    version: z.literal(2),
    ports: z
      .array(
        z
          .object({
            portId: id,
            interfaceName: id,
            role: z.enum(PORT_ROLES),
            mode: z.enum(["ACCESS", "TRUNK"]),
            vlanIds: z.array(vid).max(64),
            subnet: net.optional(),
            uplink: z
              .object({
                target: ip,
                port: z.number().int().min(1).max(65535),
                weight: z.number().int().min(1).max(100),
                tier: z.number().int().min(1).max(4),
              })
              .strict()
              .optional(),
            qos: z
              .object({
                downKbps: z.number().int().min(1000).max(10000000),
                upKbps: z.number().int().min(1000).max(10000000),
                priorityKbps: z.number().int().min(100).max(10000000),
              })
              .strict()
              .optional(),
            preAuthHttps: z.array(ip).max(32).optional(),
            preAuthSites: z.array(host).max(64).optional(),
            tags: z
              .array(z.object({ id: vid, subnet: net, pool }).strict())
              .max(64)
              .optional(),
            staticWan: z
              .object({ address: net, gateway: ip, dns: z.array(ip).min(1).max(3) })
              .strict()
              .optional(),
            pool,
            internet: z.boolean().optional(),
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
    forwards: z
      .array(
        z
          .object({
            name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/, "Use letters, numbers and spaces for the name"),
            protocol: z.enum(["tcp", "udp"]),
            port: z.number().int().min(1).max(65535),
            to: ip,
            toPort: z.number().int().min(1).max(65535),
            sources: z.array(z.union([ip, net])).min(1).max(32).optional(),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    rules: z
      .array(
        z
          .object({
            from: id,
            destinationList: listName.optional(),
            to: id,
            protocol: z.enum(["tcp", "udp"]),
            port: z.number().int().min(1).max(65535),
            action: z.enum(["accept", "drop"]),
          })
          .strict(),
      )
      .max(128),
  })
  .strict();

export function numberOf(addr: string) {
  return addr.split(".").reduce((v, n) => v * 256 + Number(n), 0);
}
export function dotted(n: number) {
  return [24, 16, 8, 0].map((i) => (n >>> i) & 255).join(".");
}
export function range(cidr: string) {
  const [ipText, prefix] = cidr.split("/");
  const bits = Number(prefix),
    value = numberOf(ipText),
    size = 2 ** (32 - bits),
    start = Math.floor(value / size) * size;
  return {
    bits,
    value,
    start,
    end: start + size - 1,
    valid:
      ip.safeParse(ipText).success &&
      ipText === dotted(value) &&
      value >= 2 ** 24 &&
      value < 224 * 2 ** 24 &&
      value >>> 24 !== 127 &&
      !ipText.startsWith("169.254."),
  };
}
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
  ports: "Port", forwards: "Port forward", routes: "Route", rules: "Firewall rule", preAuthSites: "website", guestDns: "Guest DNS", servers: "server", names: "hotel name",
};
/** ports.1.preAuthSites.0 is "Port 2 website 1" on the staff screen. */
const where = (path: PropertyKey[]) =>
  path.map((p) => (typeof p === "number" ? p + 1 : (labels[String(p)] ?? String(p).replace(/[A-Z]/g, (c) => " " + c.toLowerCase())))).join(" ");
export function checkPlan(c: PortsConfig): string[] {
  const parsed = schema.safeParse(c);
  if (!parsed.success) return parsed.error.issues.map((i) => where(i.path) + " · " + i.message);
  const { ports, routes, rules } = parsed.data;
  const errors: string[] = [];
  const seen = new Set<string>();
  function once(key: string) {
    if (seen.has(key)) errors.push("Duplicate " + key);
    seen.add(key);
  }
  const wans = ports.filter((p) => p.role === "WAN");
  if (!wans.length) errors.push("Assign at least one WAN port");
  if (!ports.some((p) => p.role === "HOTSPOT")) errors.push("Assign at least one guest port");
  if (ports.filter((p) => p.role === "CORPORATE").length !== 1)
    errors.push("Assign exactly one staff network port");
  if (ports.filter((p) => p.role === "MGMT").length > 1)
    errors.push("Only one management port is supported");
  if (ports.filter((p) => p.role === "PMS").length > 1)
    errors.push("Only one dedicated PMS link is supported");
  const segments: { start: number; end: number; label: string }[] = [];
  for (const p of ports) {
    const name = p.portId,
      role = p.role;
    once(name);
    const reject = (msg: string) => errors.push(name + " · " + msg);
    if (p.interfaceName !== name) reject("Invalid interface");
    if (p.qos && role !== "HOTSPOT") reject("QoS requires a guest interface");
    if (p.uplink && (role !== "WAN" || wans.length === 1)) reject("Uplink probes require multiple WANs");
    if (role === "WAN" && wans.length > 1 && (!p.staticWan || !p.uplink))
      reject("Set static addressing and a TCP health target for each WAN");
    const trunk = role === "VLAN_TRUNK";
    const access = !trunk && !["SPARE", "WAN", "MGMT"].includes(role);
    if (
      p.mode !== (trunk ? "TRUNK" : "ACCESS") ||
      (trunk
        ? !p.tags?.length || p.tags.map((t) => t.id).join() !== p.vlanIds.join()
        : p.tags || p.vlanIds.length)
    )
      reject("Check VLAN tagging");
    if (
      !!p.subnet !== access ||
      (role !== "WAN" && p.staticWan) ||
      ((p.preAuthHttps || p.preAuthSites) && role !== "HOTSPOT") ||
      (p.pool && !["LAN", "IPTV", "CORPORATE", "HOTSPOT"].includes(role)) ||
      (p.internet !== undefined && !["LAN", "IPTV", "CORPORATE", "HOTSPOT"].includes(role))
    )
      reject("Incompatible settings for " + role);
    for (const id of p.vlanIds) once("VLAN " + id);
    for (const cidr of [p.subnet, p.staticWan?.address, ...(p.tags ?? []).map((t) => t.subnet), role === "MGMT" ? MANAGEMENT_SUBNET : undefined]) {
      if (!cidr) continue;
      const r = range(cidr);
      const host = (n: number) => n > r.start && n < r.end;
      if (
        !r.valid ||
        r.bits < 8 ||
        r.bits > 30 ||
        (role === "HOTSPOT" && (r.bits < 16 || r.bits > 27)) ||
        (role === "WAN" ? !host(r.value) : r.start !== r.value)
      )
        reject(
          role === "WAN"
            ? "Use a static host address with prefix"
            : role === "HOTSPOT"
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
      }
      for (const other of segments)
        if (r.start <= other.end && r.end >= other.start) reject(cidr + " overlaps " + other.label);
      segments.push({ ...r, label: name + " " + cidr });
    }
  }
  for (const wan of wans) {
    if (!wan.uplink || !wan.staticWan) continue;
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
  for (const guest of ports.filter((p) => p.role === "HOTSPOT"))
    for (const site of guest.preAuthSites ?? []) once(guest.portId + " website " + site);
  const { servers = [], names = [] } = parsed.data.guestDns ?? {};
  for (const { name } of names) once("DNS name " + name);
  for (const addr of servers) once("DNS server " + addr);
  for (const addr of [...servers, ...names.map((n) => n.address)])
    if (!range(addr + "/32").valid) errors.push("Guest DNS · " + addr + " is not a usable address");
  for (const guest of ports.filter((p) => p.role === "HOTSPOT"))
    for (const addr of guest.preAuthHttps ?? []) {
      once(guest.portId + " HTTPS exception " + addr);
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
  const { forwards = [] } = parsed.data;
  // shortcut: replies follow the shared default route, mark connections per uplink before allowing more than one WAN.
  if (forwards.length && wans.length > 1) errors.push("Port forwarding works with one internet port");
  for (const [i, f] of forwards.entries()) {
    const fail = (msg: string) => errors.push("Port forward " + (i + 1) + " · " + msg);
    once("outside port " + f.protocol + " " + f.port);
    if (OWN_PORTS[f.protocol].includes(f.port)) fail("Port " + f.port + " is used by this device. Choose another outside port");
    const n = numberOf(f.to);
    const home = ports.find((p) => p.subnet && FORWARD_TO.includes(p.role) && n >= range(p.subnet).start && n <= range(p.subnet).end);
    if (!home) fail("Choose a device on the staff, IPTV, PMS or private network");
    else if (n <= range(home.subnet!).start + 1 || n >= range(home.subnet!).end) fail("Enter the address of another device, not this one");
    const blocks = (f.sources ?? []).map((s) => range(s.includes("/") ? s : s + "/32")).sort((a, b) => a.start - b.start);
    if (blocks.some((b, k) => !b.valid || b.value !== b.start || (k && blocks[k - 1].end >= b.start)))
      fail("Enter each allowed source once, as an address or a network");
  }
  for (const [i, rule] of rules.entries()) {
    const from = ports.find((p) => p.portId === rule.from),
      to = ports.find((p) => p.portId === rule.to);
    if (
      !from?.subnet ||
      !to ||
      from === to ||
      (rule.action === "accept" &&
        (from.role !== "CORPORATE" || !["PMS", "IPTV", "LAN"].includes(to.role))) ||
      (rule.action === "drop" && (to.role !== "WAN" || !from.internet))
    )
      errors.push(
        "Rule " + (i + 1) + " · Allow the staff network to PMS, IPTV or LAN, or block an enabled internet service",
      );
    if (rule.destinationList) {
      const blocks = lists.get(rule.destinationList);
      const target = to?.subnet && range(to.subnet);
      if (!blocks || (target && blocks.some((b) => b.start < target.start || b.end > target.end)))
        errors.push("Rule " + (i + 1) + " · Choose a valid list within the destination network");
    }
    once([rule.from, rule.to, rule.protocol, rule.port, rule.destinationList ?? "*"].join(" "));
  }
  return errors;
}
