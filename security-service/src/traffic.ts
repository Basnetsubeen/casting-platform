import { z } from "zod";
import { belongs, gatewayOf } from "./address.js";
import type { Use } from "./habits.js";
import { mayOpen, type Network } from "./networks.js";
import { text, type CommandRunner } from "./runner.js";

/** Bytes to and from the internet for one connection, as the kernel counts them. */
export interface Flow { key: string; proto: string; device: string; remote: string; port: number; up: number; down: number }

/** Reads `conntrack -L -o extended`. Each line gives the way out first, then the way back. */
export function parseFlows(out: string): Flow[] {
  const flows: Flow[] = [];
  for (const line of out.split("\n")) {
    const m = /^(?:\s*\[DESTROY\]\s+)?ipv[46]\s+\d+\s+(\w+)\s.*?src=(\S+) dst=(\S+)(?: sport=(\d+) dport=(\d+))?.*? bytes=(\d+) .*? bytes=(\d+)/.exec(line);
    if (m) flows.push({ key: `${m[1]} ${m[2]}:${m[4] ?? 0} ${m[3]}:${m[5] ?? 0}`, proto: m[1], device: m[2], remote: m[3], port: Number(m[5] ?? 0), up: Number(m[6]), down: Number(m[7]) });
  }
  return flows;
}
const HOUR = 3_600_000, DAY = 86_400_000, STEP = 5 * 60_000, KEEP_STEPS = 288, MAX_NAMES = 100_000;
/** The console collects every few minutes, so a few hours bridge a restart or an upgrade there. */
const KEEP_HOURS = 6;
/** Past this many in an hour, countries and devices are no longer told apart. The totals stay right. */
const MAX_ROWS = 3000;
const SERVICES: Record<string, string> = { "tcp 443": "web", "udp 443": "web", "tcp 80": "web", "udp 53": "names", "tcp 53": "names", "tcp 25": "mail", "tcp 465": "mail", "tcp 587": "mail", "tcp 993": "mail", "tcp 995": "mail" };

export const trafficState = z.object({
  /** "day network app" to [down, up] in bytes. */
  apps: z.record(z.string(), z.tuple([z.number(), z.number()])).catch(() => ({})),
  /** For each network, [time, down, up] in bytes for every five minutes of the last day. */
  history: z.record(z.string(), z.array(z.tuple([z.number(), z.number(), z.number()]))).catch(() => ({})),
  /** For each hour, "network app country device" to [down, up, new connections]. */
  hours: z.record(z.string(), z.record(z.string(), z.tuple([z.number(), z.number(), z.number()]))).catch(() => ({})).default({}),
}).prefault({ apps: {}, history: {} });
type State = z.infer<typeof trafficState>;
interface Device { ip: string; network: string; down: number; up: number; connections: number; apps: string[] }

/** Totals for each network and app. Only hotel-owned networks also list devices; guests are never listed. */
export class Traffic {
  private seen = new Map<string, { up: number; down: number }>();
  private names = new Map<string, string>();
  private at = 0;
  private now: { seconds: number; networks: { id: string; devices: number; connections: number; down: number; up: number }[]; devices: Device[] } = { seconds: 0, networks: [], devices: [] };
  error: string | null = null;
  constructor(private readonly runner: CommandRunner, private readonly clock: () => number, private readonly country: (ip: string) => string = () => "",
    /** A device goes by its IPv4 address, whichever kind it uses. */
    private readonly who: (ip: string) => string = (ip) => ip) {}
  private read = (out: string) => parseFlows(out).map((f) => ({ ...f, device: this.who(f.device), remote: this.who(f.remote) }));

  /** Short connections come and go between two looks, so each one's last count arrives here as it ends. */
  ended(line: string, state: State, networks: Network[]) {
    const [f] = this.read(line), net = f && this.home(f, networks);
    if (!net) { if (f) this.inward(f, networks); return; }
    const before = this.seen.get(f.key), known = before && f.down >= before.down && f.up >= before.up ? before : { down: 0, up: 0 };
    this.seen.delete(f.key);
    // Connections older than the first look were never counted, so their total would be too much.
    if (!this.at) return;
    const app = this.appOf(f), down = f.down - known.down, up = f.up - known.up;
    this.add(state, net, app, down, up, f, !before);
    this.names.delete(f.key);
    if (this.late.length < 50_000) this.late.push({ net, device: f.device, app, down, up });
  }
  /** Ended since the last look, for the speeds shown next. */
  private late: { net: Network; device: string; app: string; down: number; up: number }[] = [];
  private home(f: Flow, networks: Network[]) {
    const net = networks.find((n) => belongs(f.device, n));
    // The gateway goes on from its own address when it opens a connection, which would count it twice.
    return !net || f.device === gatewayOf(net.subnet) || networks.some((n) => belongs(f.remote, n)) ? undefined : net;
  }
  /** What habits.ts learns from: hotel-owned devices only, and only while it is on. */
  learning = false;
  private uses = new Map<string, Use>();
  private calls = new Map<string, [string, string]>();
  taken() { const out = { uses: [...this.uses.values()], calls: [...this.calls.values()] }; this.uses.clear(); this.calls.clear(); return out; }
  private inward(f: Flow, networks: Network[]) {
    if (!this.learning || this.calls.size >= 50_000) return;
    const from = networks.find((n) => belongs(f.device, n)), to = networks.find((n) => belongs(f.remote, n));
    if (from && to && mayOpen(from) && f.device !== gatewayOf(from.subnet) && f.remote !== gatewayOf(to.subnet)) this.calls.set(f.device + " " + f.remote, [f.device, f.remote]);
  }
  /** Counting the rows of an hour again for every connection would be slow. */
  private sizes = new WeakMap<object, number>();
  private appOf = (f: Flow) => this.names.get(f.key) ?? SERVICES[`${f.proto} ${f.port}`] ?? "unknown";
  private add(state: State, net: Network, app: string, down: number, up: number, f: Flow, fresh: boolean) {
    if (!(down + up)) return;
    if (this.learning && mayOpen(net)) {
      const country = this.country(f.remote), key = `${f.device} ${f.proto} ${f.port} ${country}`, use = this.uses.get(key);
      if (use) use.up += up; else if (this.uses.size < 50_000) this.uses.set(key, { ip: f.device, service: `${f.proto} ${f.port}`, country, up });
    }
    const rows = (state.hours[Math.floor(this.clock() / HOUR) * HOUR] ??= {}), full = `${net.id} ${app} ${this.country(f.remote)} ${mayOpen(net) ? f.device : ""}`;
    this.sizes.set(rows, this.sizes.get(rows) ?? Object.keys(rows).length);
    const key = rows[full] || this.sizes.get(rows)! < MAX_ROWS ? full : `${net.id} ${app}  `;
    if (!rows[key]) { rows[key] = [0, 0, 0]; this.sizes.set(rows, this.sizes.get(rows)! + 1); }
    const row = rows[key];
    row[0] += down; row[1] += up; row[2] += fresh ? 1 : 0;
    const sum = (state.apps[[Math.floor(this.clock() / DAY), net.id, app].join(" ")] ??= [0, 0]);
    sum[0] += down; sum[1] += up;
  }

  /** The engine recognised an app on this connection. */
  name(device: string, port: number, remote: string, remotePort: number, proto: string, app: string) {
    if (this.names.size >= MAX_NAMES) this.names.delete(this.names.keys().next().value!);
    this.names.set(`${proto.toLowerCase()} ${device}:${port} ${remote}:${remotePort}`, app);
  }

  async start() { await this.runner.run("sysctl", ["-qw", "net.netfilter.nf_conntrack_acct=1"]); this.reset(); }
  reset() { this.taken(); this.seen.clear(); this.names.clear(); this.late = []; this.at = 0; this.now = { seconds: 0, networks: [], devices: [] }; }

  async sample(state: State, networks: Network[]) {
    const result = await this.runner.run("conntrack", ["-L", "-o", "extended"], { timeoutMs: 20_000 });
    this.error = result.code === 0 ? null : "Traffic could not be measured.";
    if (this.error) return;
    const now = this.clock(), seconds = this.at ? (now - this.at) / 1000 : 0, day = Math.floor(now / DAY), step = Math.floor(now / STEP) * STEP;
    const next = new Map<string, { up: number; down: number }>(), totals = new Map(networks.map((n) => [n.id, { devices: new Set<string>(), connections: 0, down: 0, up: 0 }])), devices = new Map<string, Device>();
    const tally = (net: Network, ip: string, app: string, down: number, up: number) => {
      const total = totals.get(net.id)!, d = devices.get(ip) ?? { ip, network: net.id, down: 0, up: 0, connections: 0, apps: [] };
      total.devices.add(ip); total.down += down; total.up += up;
      if (mayOpen(net)) devices.set(ip, d);
      d.down += down; d.up += up;
      if (!d.apps.includes(app)) d.apps.push(app);
      return d;
    };
    for (const f of this.read(text(result))) {
      const net = this.home(f, networks);
      if (!net) { this.inward(f, networks); continue; }
      next.set(f.key, { up: f.up, down: f.down });
      const before = this.seen.get(f.key), total = totals.get(net.id)!;
      // A reused address and port starts counting again. The first look has nothing to compare with.
      const grown = (a: number, b?: number) => (!this.at ? 0 : b === undefined || a < b ? a : a - b);
      const down = grown(f.down, before?.down), up = grown(f.up, before?.up), app = this.appOf(f);
      this.add(state, net, app, down, up, f, !before);
      total.connections++;
      tally(net, f.device, app, down, up).connections++;
    }
    for (const l of this.late) if (totals.has(l.net.id)) tally(l.net, l.device, l.app, l.down, l.up);
    this.late = [];
    for (const key of this.names.keys()) if (!next.has(key) && this.seen.has(key)) this.names.delete(key);
    const mbps = (bytes: number) => (seconds ? Math.round((bytes * 8) / seconds / 10_000) / 100 : 0);
    this.now = {
      seconds,
      networks: [...totals].map(([id, t]) => ({ id, devices: t.devices.size, connections: t.connections, down: mbps(t.down), up: mbps(t.up) })),
      devices: [...devices.values()].map((d) => ({ ...d, down: mbps(d.down), up: mbps(d.up), apps: d.apps.slice(0, 6) })).sort((a, b) => b.down + b.up - a.down - a.up).slice(0, 100),
    };
    for (const [id, t] of totals) {
      const list = (state.history[id] ??= []), last = list.at(-1);
      if (last?.[0] === step) { last[1] += t.down; last[2] += t.up; } else list.push([step, t.down, t.up]);
      list.splice(0, Math.max(0, list.length - KEEP_STEPS));
    }
    for (const id of Object.keys(state.history)) if (!totals.has(id)) delete state.history[id];
    for (const key of Object.keys(state.apps)) if (Number(key.split(" ")[0]) <= day - 7) delete state.apps[key];
    for (const key of Object.keys(state.hours)) if (Number(key) <= now - KEEP_HOURS * HOUR) delete state.hours[key];
    this.seen = next;
    this.at = now;
  }

  /** Each row is hour, network, app, country, device, bytes down, bytes up and new connections. Guests' devices are never in it. */
  hours(state: State, after = 0) {
    return Object.entries(state.hours).filter(([at]) => Number(at) >= after).sort(([a], [b]) => Number(a) - Number(b)).flatMap(([at, rows]) => Object.entries(rows).map(([key, n]) => { const [network, app, country, device] = key.split(" "); return [Number(at), network, app, country, device, ...n] as const; }));
  }

  view(state: State) {
    const sums = new Map<string, [number, number]>();
    for (const [key, [down, up]] of Object.entries(state.apps)) {
      const [, network, app] = key.split(" "), sum = sums.get(network + " " + app) ?? [0, 0];
      sums.set(network + " " + app, [sum[0] + down, sum[1] + up]);
    }
    return {
      measured: this.at || null, error: this.error, ...this.now, history: state.history,
      apps: [...sums].map(([key, [down, up]]) => ({ network: key.split(" ")[0], app: key.split(" ")[1], down, up })).sort((a, b) => b.down + b.up - a.down - a.up),
    };
  }
}
