// Mirrors device-manager/src/equipment.ts.
export type Kind = "switch" | "ap" | "controller" | "router" | "gateway" | "isp" | "other";
export const KIND: Record<Kind, string> = { switch: "Switch", ap: "Access point", controller: "Wi-Fi controller", router: "Router", gateway: "Gateway", isp: "ISP handoff", other: "Other equipment" };
export type Issue = { id: string; level: "warning" | "critical"; text: string };
export type Item = {
  asBuilt?: { tag:string; notes:string; document:string };
  id: string; name: string; kind: Kind; place: string; address: string; port?: number; version: "2c" | "3"; /** Its sockets may be switched off and on. */ restarts?: boolean; /** A socket with a stranger’s router may be switched off. */ closes?: boolean; /** A missing hotel network may be added to a socket. */ networks?: boolean; user?: string; auth?: string; priv?: string; status: "online" | "offline" | "unknown"; since: number; lastSeen?: number; problem?: string;
  system: { name: string; description: string; location: string; uptime: number; model: string; serial: string; software: string } | null; ports: { total: number; up: number } | null; power: { unit: number; budget: number; used: number }[]; issues: Issue[];
};
export type Port = { index: number; name: string; label: string; enabled: boolean; up: boolean; mbps: number; half: boolean; inMbps: number | null; outMbps: number | null; errors: number | null; neighbour: string | null; devices: number; /** The networks (VLANs) it carries, or null when the switch doesn’t say. */ networks?: number[] | null; history: [number, number, number][] };
export type Link = { from: string; port: string; to: string | null; name: string; kind: string | null };
export type View = { items: Item[]; links: Link[]; closed?: { equipment: string; port: string; label: string; at: number }[]; suggested: { address: string; name: string; kind: Kind; from: string; on: string; port: string }[] };
/** Mirrors GET /api/ops/path-care. */
export type Paths = { on: boolean; at: number | null; read: number | null; unread: string[]; points: number; added: number; waiting: number; networks: { vlan: number; name: string; guest: boolean; switches: number; points: number; missing: { kind: string; where: string; equipment: string }[] }[] };
export type Days = Record<string, [day: string, checks: number, answered: number][]>;
export type Where = Record<string, { equipment: string; name: string; port: string; label: string; through?: string }>;

export type Node = { id: string | null; name: string; kind: string | null; /** The socket on the one above, and on this one. */ port?: string; back?: string; under: Node[] };
/** What hangs off what. Each piece appears once, even when switches are joined in a ring. */
export function tree(items: { id: string; name: string; kind: string }[], links: Link[]): Node[] {
  const near = new Map(items.map((i) => [i.id, new Map<string, { port?: string; back?: string }>()])), strangers = new Map<string, Node[]>(), by = new Map(items.map((i) => [i.id, i]));
  for (const l of links) {
    if (l.to && near.has(l.to) && l.to !== l.from) {
      near.get(l.from)?.set(l.to, { back: undefined, ...near.get(l.from)!.get(l.to), port: l.port });
      near.get(l.to)!.set(l.from, { port: undefined, ...near.get(l.to)!.get(l.from), back: l.port });
    } else if (!l.to) strangers.set(l.from, [...(strangers.get(l.from) ?? []), { id: null, name: l.name, kind: l.kind, port: l.port, under: [] }]);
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
/** The share of checks answered. Rounded down, so 100 means every one. */
export function worked(days?: Days[string]): number | null {
  const all = (days ?? []).reduce((n, d) => n + d[1], 0), ok = (days ?? []).reduce((n, d) => n + d[2], 0);
  return all ? Math.floor((10_000 * ok) / all) / 100 : null;
}
export const span = (s: number) => (s >= 86_400 ? `${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min`);
