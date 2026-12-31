import type { Knot } from "../components/scene/net";
// Mirrors device-manager/src/equipment.ts.
export type Kind = "switch" | "ap" | "controller" | "router" | "gateway" | "isp" | "other";
export const KIND: Record<Kind, string> = { switch: "Switch", ap: "Access point", controller: "Wi-Fi controller", router: "Router", gateway: "Gateway", isp: "ISP handoff", other: "Other equipment" };
export type Issue = { id: string; level: "warning" | "critical"; text: string };
export type Item = {
  asBuilt?: { tag:string; notes:string; document:string };
  id: string; name: string; kind: Kind; place: string; address: string; port?: number; version: "2c" | "3"; /** Its sockets may be switched off and on. */ restarts?: boolean; /** A socket with a stranger’s router may be switched off. */ closes?: boolean; /** A missing hotel network may be added to a socket. */ networks?: boolean; user?: string; auth?: string; priv?: string; status: "online" | "offline" | "unknown"; since: number; lastSeen?: number; problem?: string;
  system: { name: string; description: string; location: string; uptime: number; model: string; serial: string; software: string } | null; ports: { total: number; up: number } | null; power: { unit: number; budget: number; used: number }[]; issues: Issue[];
};
export type Port = { index: number; name: string; label: string; enabled: boolean; up: boolean; mbps: number; half: boolean; inMbps: number | null; outMbps: number | null; errors: number | null; neighbour: string | null; devices: number; /** Off because its timetable says so. */ resting?: boolean; /** The networks (VLANs) it carries, or null when the switch doesn’t say. */ networks?: number[] | null; history: [number, number, number][] };
/** The number printed at a socket: 12 for gi1/0/12. */
export const short = (name: string) => name.replace(/^.*?(\d+(?:\/\d+)*)$/, "$1").split("/").pop()!.slice(0, 5);
export type Link = { from: string; port: string; to: string | null; name: string; kind: string | null; /** Measured traffic both ways. Left out when nothing was measured. */ mbps?: number };
export type View = { items: Item[]; links: Link[]; closed?: { equipment: string; port: string; label: string; at: number }[]; suggested: { address: string; name: string; kind: Kind; from: string; on: string; port: string }[] };
/** Mirrors GET /api/ops/path-care. */
export type Paths = { on: boolean; at: number | null; read: number | null; unread: string[]; points: number; added: number; waiting: number; networks: { vlan: number; name: string; guest: boolean; switches: number; points: number; missing: { kind: string; where: string; equipment: string }[] }[] };
export type Days = Record<string, [day: string, checks: number, answered: number][]>;
export type Where = Record<string, { equipment: string; name: string; port: string; label: string; through?: string }>;

export type Node = { id: string | null; name: string; kind: string | null; /** The socket on the one above, and on this one. */ port?: string; back?: string; mbps?: number; under: Node[] };
/** What hangs off what. Each piece appears once, even when switches are joined in a ring. */
export function tree(items: { id: string; name: string; kind: string }[], links: Link[]): Node[] {
  const near = new Map(items.map((i) => [i.id, new Map<string, { port?: string; back?: string; mbps?: number }>()])), strangers = new Map<string, Node[]>(), by = new Map(items.map((i) => [i.id, i]));
  for (const l of links) {
    const flow = l.mbps !== undefined && { mbps: l.mbps };
    if (l.to && near.has(l.to) && l.to !== l.from) {
      near.get(l.from)?.set(l.to, { back: undefined, ...near.get(l.from)!.get(l.to), port: l.port, ...flow });
      near.get(l.to)!.set(l.from, { port: undefined, ...near.get(l.to)!.get(l.from), back: l.port, ...flow });
    } else if (!l.to) strangers.set(l.from, [...(strangers.get(l.from) ?? []), { id: null, name: l.name, kind: l.kind, port: l.port, ...flow, under: [] }]);
  }
  const size = (id: string) => near.get(id)!.size, order = [...items].sort((a, b) => size(b.id) - size(a.id)), placed = new Set<string>();
  const top: Node[] = [];
  // Level by level, so everything sits as close to the top as its cables allow.
  for (const first of order) {
    if (placed.has(first.id)) continue;
    const root: Node = { id: first.id, name: first.name, kind: first.kind, under: [] }, queue = [root];
    placed.add(first.id); top.push(root);
    for (let at = queue.shift(); at; at = queue.shift()) {
      for (const [id, ends] of [...near.get(at.id!)!].sort(([a], [b]) => size(b) - size(a))) {
        if (placed.has(id)) continue;
        placed.add(id);
        const node: Node = { id, name: by.get(id)!.name, kind: by.get(id)!.kind, ...ends, under: [] };
        at.under.push(node); queue.push(node);
      }
      at.under.push(...(strangers.get(at.id!) ?? []));
    }
  }
  return top;
}
export type Piece = { key: string; parent: string | null; node: Node };
/** Every piece with the one above it. Equipment nobody added gets a key of its own. */
export const pieces = (nodes: Node[], parent: string | null = null): Piece[] => nodes.flatMap((node, i) => { const key = node.id ?? `?${parent}/${i}`; return [{ key, parent, node }, ...pieces(node.under, key)]; });
/** How many pieces lose their connection when this one stops. A ring of cables can still save them. */
export const behind = (node: Node): number => node.under.reduce((n, u) => n + 1 + behind(u), 0);
/** From the main switch to a piece. */
export function routeTo(all: Piece[], key: string): string[] {
  const by = new Map(all.map((p) => [p.key, p])), way: string[] = [];
  for (let at = by.get(key); at; at = by.get(at.parent ?? "")) way.unshift(at.key);
  return way;
}
/** The share of checks answered. Rounded down, so 100 means every one. */
export function worked(days?: Days[string]): number | null {
  const all = (days ?? []).reduce((n, d) => n + d[1], 0), ok = (days ?? []).reduce((n, d) => n + d[2], 0);
  return all ? Math.floor((10_000 * ok) / all) / 100 : null;
}
export const span = (s: number) => (s >= 86_400 ? `${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min`);

const s = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export type Follow = { network: Paths["networks"][number]; unread: string[] };
/** What the 3D map says about each piece: its own state, one network across all of them, or the way to a device. */
export function knots(all: Piece[], items: Pick<Item, "id" | "status" | "ports" | "issues" | "place">[], { network, unread, route }: Partial<Follow> & { route?: string[] } = {}): Knot[] {
  const by = new Map(items.map((i) => [i.id, i])), above = new Map(all.map((p) => [p.key, p]));
  return all.map(({ key, parent, node }) => {
    const i = by.get(key), stopped = i?.status === "offline", says: string[] = []; let tone: Knot["tone"];
    if (network) {
      const gaps = network.missing.filter((m) => m.equipment === key), told = i?.status === "online" && ["switch", "ap"].includes(node.kind ?? "") && !unread?.includes(node.name);
      tone = gaps.length ? "warn" : told ? "ok" : "none";
      says.push(...(gaps.length ? gaps.map((g) => `${network.name} is missing at ${g.where}`) : [told ? `${network.name}: nothing is missing here` : stopped ? "Not answering" : "It doesn’t say which networks it carries"]));
    } else {
      tone = stopped ? "bad" : i?.status !== "online" ? "none" : i.issues.length ? "warn" : "ok";
      says.push(!i ? "Not added" : stopped ? "Not answering" : i.status === "unknown" ? "Not read yet" : i.issues.length ? "Needs attention" : "Working", ...(i?.issues.map((f) => f.text) ?? []));
    }
    if (node.port) says.push(`Socket ${node.port}${node.back ? " to " + node.back : ""}`);
    if (node.mbps !== undefined) says.push(`${node.mbps >= 1000 ? +(node.mbps / 1000).toFixed(2) + " Gbps" : node.mbps + " Mbps"} now`);
    if (i?.ports) says.push(`${i.ports.up} of ${i.ports.total} sockets in use`);
    const over = above.get(parent ?? ""), lost = behind(node);
    if (stopped && by.get(over?.key ?? "")?.status === "offline") says.push(`It hangs off ${over!.node.name}, which doesn’t answer either.`);
    if (!network && i && !stopped && lost) says.push(`If it stops, ${s(lost, "piece")} ${lost === 1 ? "loses its" : "lose their"} connection.`);
    return { key, name: node.name, tone, says, flow: node.mbps ?? null, sockets: i?.ports, ...(route?.length && (route.includes(key) ? { lit: true } : { dim: true })) };
  });
}
