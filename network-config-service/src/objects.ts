import { createHash } from "node:crypto";
import { networks, type PortsConfig, type Schedule } from "./types.js";

export type Rule = NonNullable<PortsConfig["rules"]>[number];
type Forward = NonNullable<PortsConfig["forwards"]>[number];
type Policies = Pick<PortsConfig, "ports" | "rules" | "forwards" | "zones" | "services" | "schedules" | "addressLists">;
export const TAG_MASK = "0x00ffffff";

/** The networks a policy side stands for. A line or a network is itself, "zone:Name" is every network in that zone. */
export const members = (c: Pick<PortsConfig, "zones">, side: string) =>
  side.startsWith("zone:") ? (c.zones?.find((z) => "zone:" + z.name === side)?.networks ?? []) : [side];

const number = (ip: string) => ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);
const inside = (entry: string, subnet: string) => {
  const [ip, bits = "32"] = entry.split("/"), [net, size] = subnet.split("/"), block = 2 ** (32 - Number(size));
  return Number(bits) >= Number(size) && Math.floor(number(ip) / block) === Math.floor(number(net) / block);
};
/** What one policy means for each pair of networks. Without `to` it is the internet. An address list counts only where its addresses live. */
export function pairs(c: Policies, r: Pick<Rule, "from" | "to" | "sourceList" | "destinationList">) {
  const all = networks(c), get = (side: string) => members(c, side).flatMap((id) => all.find((n) => n.id === id) ?? []);
  const list = (name?: string) => c.addressLists?.find((l) => l.name === name)?.entries ?? [];
  const at = (name: string | undefined, subnet: string) => (name ? list(name).filter((e) => inside(e, subnet)) : [subnet]);
  const to = get(r.to);
  return get(r.from).flatMap((from) =>
    (to.length ? to : [undefined]).flatMap((n) => {
      const sources = at(r.sourceList, from.subnet), targets = n ? at(r.destinationList, n.subnet) : list(r.destinationList);
      return n === from || !sources.length || (n && !targets.length) ? [] : [{ from: from.id, to: n?.id, sources, targets }];
    }),
  );
}
/** Each kind of traffic a policy covers. An empty protocol is everything. */
export function kinds(c: Pick<PortsConfig, "services">, r: Pick<Rule, "protocol" | "port" | "portEnd" | "service">): { protocol: "" | "tcp" | "udp" | "icmp"; ports: string[] }[] {
  if (r.protocol === "any") return [{ protocol: "", ports: [] }];
  if (r.protocol !== "group") return [{ protocol: r.protocol, ports: [r.port + (r.portEnd ? "-" + r.portEnd : "")] }];
  const g = c.services?.find((s) => s.name === r.service);
  return [...(g?.tcp ? [{ protocol: "tcp" as const, ports: g.tcp }] : []), ...(g?.udp ? [{ protocol: "udp" as const, ports: g.udp }] : []), ...(g?.ping ? [{ protocol: "icmp" as const, ports: [] }] : [])];
}

const hash = (v: unknown) => {
  const tag = createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 6);
  return "0x00" + (tag === "000000" ? "000001" : tag);
};
/** Put on every connection a policy lets through, so the ones it opened can be found again. Follows what it matches, not its name or place. */
export const tagOf = (c: Policies, r: Rule) => hash([pairs(c, r), kinds(c, r)]);
export const forwardTag = (f: Forward) => hash(["forward", f.wan, f.address, f.protocol, f.port, f.portEnd, f.to, f.toPort, f.sources]);
const byTag = (tag: string) => ["--mark", tag + "/" + TAG_MASK];

const FEW = 64;
/** The connections a block policy forbids, as arguments for conntrack. */
function forbidden(c: Policies, r: Rule): string[][] {
  const services = kinds(c, r).flatMap(({ protocol, ports }) => {
    const p = protocol ? ["-p", protocol] : [];
    const each = ports.flatMap((v) => { const [a, b = a] = v.split("-").map(Number); return b - a < FEW ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [0]; });
    // One of these too many only means the connection is looked at again, and carries on when a policy allows it.
    return each.length && !each.includes(0) && each.length <= FEW ? each.map((port) => [...p, "--dport", String(port)]) : [p];
  });
  return pairs(c, r).flatMap(({ sources, targets }) => sources.flatMap((s) => (targets.length ? targets : [null]).flatMap((t) => services.map((v) => ["-s", s, ...(t ? ["-d", t] : []), ...v]))));
}
/** Which connections to end after a change. The firewall lets a connection that is already open carry on, so without this a block would only count for new ones. */
export function cuts(was: Policies, now: Policies): string[][] {
  const live = (c: Policies) => (c.rules ?? []).filter((r) => !r.off).map((r) => ({ r, tag: tagOf(c, r) + r.action }));
  const a = live(was), b = live(now), open = (c: Policies, l: typeof a) => [...l.filter((x) => x.r.action === "accept").map((x) => tagOf(c, x.r)), ...(c.forwards ?? []).filter((f) => !f.off).map(forwardTag)];
  const kept = open(now, b), at = (l: typeof a, tag: string) => l.findIndex((x) => x.tag === tag);
  const gone = [...new Set(open(was, a))].filter((t) => !kept.includes(t)).map(byTag);
  const blocks = b.filter((x, i) => {
    if (x.r.action !== "drop") return false;
    const old = at(a, x.tag);
    // Also when it moved above a policy that used to decide first.
    return old < 0 || b.some((y, j) => j > i && y.r.action === "accept" && at(a, y.tag) >= 0 && at(a, y.tag) < old);
  });
  return [...gone, ...blocks.filter((x) => !x.r.when && !x.r.until).flatMap((x) => forbidden(now, x.r))];
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** On the hotel's own clock. Hours that pass midnight belong to the day they began. The same time twice is the whole day. */
export function inHours(s: Schedule, now: number): boolean {
  const part = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: s.timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]));
  const day = DAYS.indexOf(part.weekday), time = part.hour + ":" + part.minute;
  if (s.from < s.to) return s.days.includes(day) && time >= s.from && time < s.to;
  return (s.days.includes(day) && time >= s.from) || (s.from !== s.to && s.days.includes((day + 6) % 7) && time < s.to);
}

export type Timed = { set: string; ports: string[]; on: boolean; opens: boolean; key: string; cut: string[][] };
/** Every policy and forward that depends on the time, with whether it counts now. `cut` is what to end when it starts blocking or stops allowing. */
export function timedItems(c: Policies, now: number): Timed[] {
  const wans = c.ports.filter((p) => p.role === "WAN");
  const due = (v: { when?: string; until?: number }) => (!v.until || now < v.until) && (!v.when || (c.schedules ?? []).some((s) => s.name === v.when && inHours(s, now)));
  return [
    ...(c.rules ?? []).flatMap((r, i): Timed[] => r.off || !(r.when || r.until) ? [] : [{
      set: `policy_${i}_on`, ports: [...new Set(pairs(c, r).map((p) => p.from))], on: due(r), opens: r.action === "accept",
      key: [tagOf(c, r), r.action, r.when, r.until].join(), cut: r.action === "accept" ? [byTag(tagOf(c, r))] : forbidden(c, r),
    }]),
    ...(c.forwards ?? []).flatMap((f, i): Timed[] => f.off || !f.until ? [] : [{
      set: `forward_${i}_on`, ports: [(wans.find((w) => w.portId === f.wan) ?? wans[0]).interfaceName], on: due(f), opens: true, key: [forwardTag(f), f.until].join(), cut: [byTag(forwardTag(f))],
    }]),
  ];
}
/** Sent again every half minute. What opens something lapses by itself if that ever stops, and what blocks stays. */
export const timedScript = (items: Timed[]) =>
  items.map((t) => `flush set inet hotelgw ${t.set}` + (t.on && t.ports.length ? `; add element inet hotelgw ${t.set} { ${t.ports.map((p) => `"${p}"` + (t.opens ? " timeout 2m" : "")).join(", ")} }` : "")).join("; ");
