import { z } from "zod";
import { PHYSICAL_PORTS, PORT_ROLES, type PortsConfig, type ZoneConfig } from "./types.js";

const ip = z.string().ip({ version: "v4" });
const net = z.string().regex(/^[0-9.]{7,15}\/(?:[1-9]|[12]\d|3[012])$/);
const id = z.enum(["port1", "port2", "port3", "port4", "port5", "port6"]);
const vid = z.number().int().min(1).max(4094);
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
            tags: z
              .array(z.object({ id: vid, subnet: net }).strict())
              .max(64)
              .optional(),
            staticWan: z
              .object({ address: net, gateway: ip, dns: z.array(ip).min(1).max(3) })
              .strict()
              .optional(),
            pool: z
              .object({ start: ip, end: ip, lease: z.number().int().min(60).max(604800) })
              .strict()
              .optional(),
            internet: z.boolean().optional(),
          })
          .strict(),
      )
      .min(3)
      .max(PHYSICAL_PORTS.length),
    routes: z
      .array(
        z
          .object({ portId: id, destination: net, gateway: ip, metric: z.number().int().min(1).max(65535) })
          .strict(),
      )
      .max(64),
    rules: z
      .array(
        z
          .object({
            from: id,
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
export function checkPlan(c: PortsConfig): string[] {
  const parsed = schema.safeParse(c);
  if (!parsed.success) return parsed.error.issues.map((i) => i.path.join(".") + " · " + i.message);
  const { ports, routes, rules } = parsed.data;
  const errors: string[] = [];
  const seen = new Set<string>();
  function once(key: string) {
    if (seen.has(key)) errors.push("Duplicate " + key);
    seen.add(key);
  }
  for (const role of ["WAN", "HOTSPOT", "CORPORATE"])
    if (ports.filter((p) => p.role === role).length !== 1)
      errors.push(
        "Assign exactly one " + ({ HOTSPOT: "guest", CORPORATE: "management" }[role] || role) + " port",
      );
  if (ports.filter((p) => p.role === "PMS").length > 1)
    errors.push("Only one dedicated PMS link is supported");
  const segments: { start: number; end: number; label: string }[] = [];
  for (const p of ports) {
    const name = p.portId,
      role = p.role;
    once(name);
    const reject = (msg: string) => errors.push(name + " · " + msg);
    if (p.interfaceName !== name) reject("Invalid interface");
    const trunk = role === "VLAN_TRUNK";
    const access = !trunk && role !== "SPARE" && role !== "WAN";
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
      (p.pool && !["LAN", "IPTV", "CORPORATE"].includes(role)) ||
      (p.internet !== undefined && !["LAN", "IPTV", "CORPORATE", "HOTSPOT"].includes(role))
    )
      reject("Incompatible settings for " + role);
    for (const id of p.vlanIds) once("VLAN " + id);
    for (const cidr of [p.subnet, p.staticWan?.address, ...(p.tags ?? []).map((t) => t.subnet)]) {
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
      if (p.pool) {
        const start = numberOf(p.pool.start),
          end = numberOf(p.pool.end);
        if (!host(start) || !host(end) || start > end || start <= r.start + 1)
          reject("DHCP range must be ordered, within the subnet and exclude its gateway");
      }
      for (const other of segments)
        if (r.start <= other.end && r.end >= other.start) reject(cidr + " overlaps " + other.label);
      segments.push({ ...r, label: name + " " + cidr });
    }
  }
  for (const [i, route] of routes.entries()) {
    const p = ports.find((p) => p.portId === route.portId);
    const link = p?.subnet ?? p?.staticWan?.address;
    const dest = range(route.destination);
    const fail = (msg: string) => errors.push("Route " + (i + 1) + " · " + msg);
    if (!link || p?.role === "HOTSPOT") fail("Choose a static non-guest access port");
    else {
      const r = range(link),
        hop = numberOf(route.gateway);
      if (hop <= r.start || hop >= r.end || hop === (p?.staticWan ? r.value : r.start + 1))
        fail("Next hop must be another host on the selected link");
    }
    if (!dest.valid || dest.start !== dest.value || dest.bits < 8)
      fail("Enter a destination network /8 to /32");
    if (segments.some((r) => dest.start <= r.end && dest.end >= r.start))
      fail("Destination overlaps a connected network");
    once("route " + route.destination + " metric " + route.metric);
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
        "Rule " + (i + 1) + " · Allow management to PMS, IPTV or LAN, or block an enabled internet service",
      );
    once([rule.from, rule.to, rule.protocol, rule.port].join(" "));
  }
  return errors;
}
