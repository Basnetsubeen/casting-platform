import { reselectSitePaths } from "./vpn.js";
import { Sampler, type Link, type Probe } from "./sampler.js";
import type { CommandRunner } from "./apply.js";
import { limited, LINE_MASK, lineMark, REFUSE_SIX, USB_PORT, type PortConfig, type PortsConfig } from "./types.js";
import { checkPlan } from "./plan.js";
import type { Tally } from "./lines.js";

type Reading = {
  id: string;
  /** Answering, and within the limits set for it. */
  healthy: boolean;
  successes: number;
  failures: number;
  latency: number | null;
  /** Over the last half minute. Null until there is enough to go on. */
  jitter: number | null;
  loss: number | null;
  /** How a call would sound, 1 to 4.4. */
  score: number | null;
  forecast?: { delay: number; risk: boolean } | null;
  preferred?: boolean;
  active: boolean;
  /** Seconds until this recovered line can take new traffic again. */
  stabilizing?: number;
  checked: number;
};
const WINDOW = 120, ENOUGH = 20, BETTER = 0.1;
/** Delay, jitter and loss as one call score (a short form of the ITU-T G.107 E-model). */
export function quality(seen: (number | null)[]) {
  const got = seen.filter((v) => v !== null), steps = got.slice(1).map((v, i) => Math.abs(v - got[i]));
  const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
  const loss = (1 - got.length / seen.length) * 100, jitter = mean(steps), delay = mean(got) / 2 + jitter * 2 + 10;
  const r = Math.max(0, 93.2 - (delay < 160 ? delay / 40 : (delay - 120) / 10) - loss * 2.5);
  return { loss: Math.round(loss * 10) / 10, jitter: Math.round(jitter * 10) / 10, score: got.length ? 1 + 0.035 * r + 0.000007 * r * (r - 60) * (100 - r) : 1 };
}
// Three short windows must agree. A single delayed probe or a gap cannot
// project a trend. Extrapolate one window and cap the extra delay at 100 ms.
function forecast(samples: (number | null)[], limit = 200) {
  if (samples.length < 24) return null;
  const median = (end: number) => {
    const values = samples.slice(end - 8, end).filter(v => v !== null).sort((a,b) => a-b);
    return values.length >= 7 ? values[3] : null;
  };
  const n = samples.length, a = median(n - 16), b = median(n - 8), c = median(n);
  if (a === null || b === null || c === null) return null;
  const rise = Math.min(b - a, c - b, 100);
  if (rise < Math.max(5, limit * 0.04)) return null;
  const delay = Math.round(c + rise);
  return { delay, risk: delay >= limit };
}

const protocol = "196",
  metric = "42";
/** How often a USB line that only waits is checked. At the usual four times a second the checks alone would use about 3 GB of mobile data a month. */
const RESTING = 10_000;
const table = (portId: string) => 12400 + Number(portId.slice(4));
/**
 * Sends connections marked for a line out on that line, while it is healthy. Everything inside the hotel is
 * looked up first (the main table without its default route), so a mark never pulls local traffic outside.
 * Anything this computer sends from a line's own address always uses that line: line checks, speed tests and VPN
 * replies. Without it the kernel would also drop the answer to the first check, having no route back yet.
 */
export const lineRules = (healthy: string[], lines: { id: string; from: string }[]) => [
  ["priority", "12300", "lookup", "main", "suppress_prefixlength", "0"],
  ...healthy.map((id) => ["priority", String(table(id) - 90), "fwmark", lineMark(id) + "/" + LINE_MASK, "lookup", String(table(id))]),
  ...lines.map(({ id, from }) => ["priority", String(table(id) - 80), "from", from, "lookup", String(table(id))]),
];
export type Lease = { address: string | null; router: string | null };
/** What the automatic lines have been given. */
export async function leases(runner: CommandRunner, ports: PortConfig[]): Promise<Map<string, Lease>> {
  const [addresses, routes] = await Promise.all([["addr", "show"], ["route", "show", "table", "all", "exact", "default"]].map((a) => runner.run("ip", ["-j", "-4", ...a]).then((r) => JSON.parse(r.stdout || "[]") as Record<string, unknown>[])));
  return new Map(ports.map((p) => {
    const at = addresses.find((v) => v.ifname === p.interfaceName) as { addr_info?: { local?: string; scope?: string }[] } | undefined;
    return [p.portId, {
      address: at?.addr_info?.find((v) => v.scope === "global")?.local ?? null,
      router: (routes.find((v) => v.dev === p.interfaceName && v.gateway && (!p.uplink || String(v.table) === String(table(p.portId))))?.gateway as string) ?? null,
    }];
  }));
}
const keyOf = (healthy: Link[], lines: Link[]) => healthy.map((p) => p.portId).join() + "/" + lines.map((p) => p.portId + " " + p.from).join();
// iproute2 prints one line per nexthop for ECMP and may omit weight on a single route.
// Match each gateway to its device, even when the kernel reorders equivalent hops.
export function matchesDefault(current: string, active: Pick<Link, "interfaceName" | "via" | "uplink">[]) {
  if (!active.length) return !current;
  if (!/\bmetric 42\b/.test(current) || (current.match(/\bdefault\b/g) ?? []).length !== 1) return false;
  const parts = current.split(/\bnexthop\b/);
  const hops = parts.length === 1 ? parts : parts.slice(1);
  return hops.length === active.length && active.every((p) => hops.some((hop) =>
    /\bdev (\S+)/.exec(hop)?.[1] === p.interfaceName &&
    (/\bvia (\S+)/.exec(hop)?.[1] ?? null) === p.via &&
    (active.length === 1 || Number(/\bweight (\d+)/.exec(hop)?.[1] ?? 1) === p.uplink.weight)
  ));
}
// Called inside the same serialization boundary as gateway changes and rollback.
export class Uplinks {
  private vpnPath = "";
  private fingerprint = "";
  private instability = new Map<string, { drops:number[]; until:number }>();
  private validated = "";
  private applied = "";
  private steered: string | null = null;
  private repairs = 0;
  private state: Reading[] = [];
  private seen = new Map<string, { samples: (number | null)[]; answers: boolean; good: number; bad: number; over: boolean }>();
  private chains = new Map<string, string>();
  private best: string | null = null;
  private candidate = "";
  private confirmations = 0;
  private error: string | null = null;
  private lastChange = 0;
  private cleaned = false;
  private sampler = new Sampler();
  private auditAt = 0;
  private given = new Map<string, Lease>();
  private givenAt = -Infinity;
  private tally: Tally = new Map();
  /** The line a speed test is filling, if any. */
  private testing: string | null = null;
  private silent = 0;
  get held() { return this.testing; }
  set held(id: string | null) {
    if (id !== this.testing) this.silent = 0;
    this.testing = id;
  }
  constructor(
    private runner: CommandRunner,
    private probe: Probe = this.sampler.sample,
    private auditInterval = 2000,
    private monotonic = () => performance.now(),
  ) {}
  close() {
    this.sampler.close();
  }
  /** What was checked since the last call. */
  take() {
    const seen = this.tally;
    this.tally = new Map();
    return seen;
  }
  snapshot() {
    return { links: this.state, error: this.error, lastChange: this.lastChange, repairs: this.repairs };
  }
  async refresh(c: PortsConfig) {
    try {
      await this.update(c);
      this.error = null;
    } catch (error) {
      this.error = "WAN routing update failed. Retrying.";
      throw error;
    }
  }
  /** Lines with an address now. The others count as down. */
  private async ready(lines: PortConfig[]): Promise<Link[]> {
    const auto = lines.filter((p) => !p.staticWan);
    // Read again now and then, and four times as often while one of them isn't answering.
    const missing = auto.some((p) => !this.given.get(p.portId)?.address || this.state.find((s) => s.id === p.portId)?.latency == null);
    if (auto.length && performance.now() - this.givenAt >= this.auditInterval / (missing ? 4 : 1)) {
      this.given = await leases(this.runner, auto);
      this.givenAt = performance.now();
    }
    return lines.flatMap((p) => {
      const lease = this.given.get(p.portId), [from, via] = p.staticWan ? [p.staticWan.address.split("/")[0], p.staticWan.gateway] : [lease?.address, lease?.router ?? null];
      return from && (via || p.pppoe) ? [{ ...p, uplink: p.uplink!, from, via }] : [];
    });
  }
  private async steer(healthy: Link[], lines: Link[] = [], audit = false) {
    // Some iproute2 versions return unrelated rules even for "show proto".
    // Own only our reserved priorities AND protocol. Never flush the policy database.
    const rule = (...args: string[]) => this.runner.run("ip", ["-4", "rule", ...args]);
    const desired = lines.length ? lineRules(healthy.map(p => p.portId), lines.map(p => ({ id: p.portId, from: p.from }))) : [];
    const wanted = new Map(desired.map(r => [r[1], r]));
    const normalize = (line: string) => line.trim().replace(/\s+/g, " ")
      .replace(/^(\d+): /, "priority $1 ").replace(" from all ", " ")
      .replace(" lookup 254 ", " lookup main ").replace(/0x0+(?=[a-f0-9])/gi, "0x");
    const { stdout } = await this.runner.run("ip", ["-N", "-4", "rule", "show"]);
    const current = new Map<string, string[]>();
    for (const line of stdout.split("\n").map(normalize)) {
      const priority = /^priority (12300|123[12][1-6]) /.exec(line)?.[1];
      if (!priority || /\bproto (\S+)/.exec(line)?.[1] !== protocol) continue;
      const entries = current.get(priority) ?? [];
      entries.push(line);
      current.set(priority, entries);
    }
    let modified = false;
    this.steered = null;
    for (const priority of new Set([...wanted.keys(), ...current.keys()])) {
      const args = wanted.get(priority);
      const entries = current.get(priority) ?? [];
      if (args && entries.length === 1 && entries[0] === normalize([...args, "proto", protocol].join(" "))) continue;
      for (let i = 0; i < entries.length; i++) await rule("del", "priority", priority, "proto", protocol);
      if (args) await rule("add", ...args, "proto", protocol);
      modified = true;
    }
    this.steered = keyOf(healthy, lines);
    if (audit && modified) this.repairs++;
  }
  private async update(c: PortsConfig) {
    const all = c.ports.filter((p) => p.role === "WAN" && p.uplink);
    const next = JSON.stringify(all);
    if (this.fingerprint !== next) {
      this.state = [];
      this.seen.clear();
      this.instability.clear();
      this.vpnPath = "";
      this.silent = 0;
      this.best = null;
      this.confirmations = 0;
      this.applied = "";
      this.fingerprint = next;
      this.given.clear();
      this.givenAt = -Infinity;
      this.cleaned = false;
    }
    const ip = (...args: string[]) => this.runner.run("ip", ["-4", "route", ...args]);
    if (!all.length) {
      this.close();
      if (!this.cleaned && (await ip("show", "default", "proto", protocol)).stdout.trim())
        await ip("flush", "exact", "default", "proto", protocol);
      if (!this.cleaned) await this.steer([]);
      this.cleaned = true;
      return;
    }
    // Validate the entire plan again whenever any input changes.
    const plan = JSON.stringify(c);
    if (this.validated !== plan) {
      if (c.version !== 2 || checkPlan(c).length) throw Error("Invalid multi-WAN configuration");
      this.validated = plan;
      // New rules begin with their own first choice.
      this.chains.clear();
    }
    const ports = await this.ready(all);
    const resting = (p: Link) => { const r = this.state.find((v) => v.id === p.portId); return p.portId === USB_PORT && !!r?.healthy && !r.active && !r.failures && Date.now() - r.checked < RESTING; };
    const asked = ports.filter((p) => !resting(p)), rest = ports.find(resting)?.portId;
    const seen = asked.length ? await this.probe(asked) : [], samples = all.map((p) => { const i = asked.findIndex((v) => v.portId === p.portId); return i < 0 ? ("down" as const) : seen[i]; });
    const measured: Reading[] = all.map((p, i) => {
      const old = this.state.find((x) => x.id === p.portId);
      if (rest === p.portId) return { ...old!, active: false };
      const latency = typeof samples[i] === "number" ? samples[i] : null;
      // A speed test can delay probes. Give it four misses of grace, then
      // let the normal two-miss threshold withdraw a silent upstream. A
      // disconnected cable never gets grace. Allow a failed path to recover.
      const s = this.seen.get(p.portId) ?? { samples: [], answers: latency !== null, good: 0, bad: 0, over: false };
      this.seen.set(p.portId, s);
      if (this.held === p.portId) {
        this.silent = samples[i] === null ? this.silent + 1 : 0;
        if (old?.healthy && samples[i] !== "down" && this.silent <= 4) {
          if (latency !== null) s.bad = 0;
          return { ...old, failures: latency === null ? old.failures : 0,
            preferred: false, forecast: null, latency, checked: Date.now(), active: false };
        }
      }
      const t = this.tally.get(p.portId) ?? { checks: 0, lost: 0, total: 0 };
      this.tally.set(p.portId, { checks: t.checks + 1, lost: t.lost + Number(latency === null), total: t.total + (latency ?? 0) });
      s.good = latency === null ? 0 : s.good + 1;
      s.bad = latency === null ? s.bad + 1 : 0;
      s.answers = samples[i] !== "down" && (s.answers ? s.bad < 2 : s.good >= 3);
      s.samples = [...s.samples, latency].slice(-WINDOW);
      const q = s.samples.length < ENOUGH ? null : quality(s.samples), { maxJitter = Infinity, maxLoss = Infinity } = p.uplink!;
      // Out when over a limit, and back at half of it, so a line on the edge doesn't come and go.
      s.over = !!q && [[q.jitter, maxJitter], [q.loss, maxLoss]].some(([v, limit]) => v > (s.over ? limit / 2 : limit));
      // Too slow counts as not answering, but the reading is still shown.
      const failed = latency === null || latency > (p.uplink!.maxMs ?? Infinity);
      const successes = failed ? 0 : (old?.successes ?? 0) + 1;
      const failures = failed ? (old?.failures ?? 0) + 1 : 0;
      // Carrier loss is definitive. Debounce silent or refusing targets.
      const healthy =
        !s.over && samples[i] !== "down" && (!old ? !failed : old.healthy ? failures < 2 : successes >= 3);
      return { id: p.portId, healthy, successes, failures, latency, forecast: healthy && !failed ? forecast(s.samples, p.uplink!.maxMs) : null, jitter: q?.jitter ?? null, loss: q?.loss ?? null, score: q ? Math.round(q.score * 100) / 100 : null, checked: Date.now(), active: false };
    });
    const answering = ports.filter((p) => this.seen.get(p.portId)!.answers), within = ports.filter((p) => measured.find((r) => r.id === p.portId)!.healthy);
    // A third confirmed outage in a minute delays failback. Continue probing.
    // Never delay withdrawal or withhold the last usable route.
    const now = this.monotonic();
    for (const r of measured) {
      delete r.stabilizing;
      const dropped = !r.healthy && this.state.some(old => old.id === r.id && old.healthy);
      const history = this.instability.get(r.id) ?? { drops: [], until: 0 };
      if (dropped) {
        history.drops = [...history.drops.filter(t => now - t < 60000), now].slice(-3);
        this.instability.set(r.id, history);
        if (history.drops.length === 3) history.until = now + 15000;
      }
      if (history.until) {
        if (!r.healthy || r.failures) history.until = now + 15000;
        else if (now >= history.until) history.until = 0;
      }
    }
    const stable = within.filter(p => !this.instability.get(p.portId)?.until);
    if (stable.length) {
      for (const r of measured) {
        const until = this.instability.get(r.id)?.until;
        if (until && r.healthy) r.stabilizing = Math.ceil((until - now) / 1000);
      }
    }
    // Keep established flows on answering paths. Steer new flows to stable ones.
    const healthy = stable.length ? stable : within.length ? within : answering;
    const tier = Math.min(...healthy.map((p) => p.uplink.tier));
    const active = healthy.filter((p) => p.uplink.tier === tier);
    const hops = active.flatMap((p) => [
      "nexthop",
      ...(p.via ? ["via", p.via] : []),
      "dev",
      p.interfaceName,
      "weight",
      String(p.uplink.weight),
      // An automatic line's own network is only in its own table.
      ...(p.via && !p.staticWan ? ["onlink"] : []),
    ]);
    const key = JSON.stringify(hops);
    const changed = key !== this.applied;
    let repair = false;
    // Do not queue an ip process between consecutive confirmation probes.
    const settling = measured.some((r) => (r.healthy ? r.failures === 1 : r.successes > 0 && r.successes < 3));
    // Connections already on a line over its limit may finish there.
    const lines = ports.filter((p) => healthy.includes(p) || answering.includes(p));
    if (!changed && !settling && performance.now() >= this.auditAt) {
      // networkd clears rules it did not make when a port is reconfigured.
      if (this.steered === keyOf(lines, ports)) await this.steer(lines, ports, true);
      for (const [chain, mark] of this.chains)
        if ((/ct mark set (0x\w+)|reject/.exec((await this.runner.run("nft", ["list", "chain", "inet", "hotelgw", chain])).stdout)?.reduce((all, one) => one ?? all) ?? "") !== mark) this.chains.delete(chain);
      const current = (await ip("show", "default", "proto", protocol)).stdout.trim();
      repair = !matchesDefault(current, active);
      if (!repair) this.auditAt = performance.now() + this.auditInterval;
    }
    if (changed || repair) {
      if (active.length) await ip("replace", "default", "proto", protocol, "metric", metric, ...hops);
      else await ip("flush", "exact", "default", "proto", protocol);
      this.auditAt = performance.now() + this.auditInterval;
      if (changed) this.lastChange = Date.now();
      else this.repairs++;
      this.applied = key;
    }
    // After the default route, so a slow rule change never holds up failover.
    if (this.steered !== keyOf(lines, ports)) await this.steer(lines, ports);
    this.state = measured;
    for (const r of measured) r.active = active.some((p) => p.portId === r.id);
    await this.choose(c, healthy, measured, lines);
    if (!active.length) this.vpnPath = "";
    else if (this.vpnPath !== key) {
      await reselectSitePaths(this.runner, new Set(c.vpn?.sites.map(s => s.publicKey)));
      this.vpnPath = key;
    }
  }
  /** Points the line rules at the lines that suit them now. */
  private async choose(c: PortsConfig, usable: Link[], read: Reading[], up: Link[]) {
    const score = (id: string) => read.find((r) => r.id === id)!.score ?? 0, rules = (c.steering ?? []).filter((s) => !s.only), want = new Map<string, string>();
    if (usable.length && rules.some((s) => s.wan === "best")) {
      const eligible = usable.map(p => read.find(r => r.id === p.portId)!);
      const incumbent = eligible.find(r => r.id === this.best);
      const reliable = eligible.filter(r => r.healthy && !r.failures && r.score !== null && !r.forecast?.risk && r.id !== this.held);
      const rank = (a: Reading, b: Reading) => score(b.id) - score(a.id);
      const top = eligible.sort(rank)[0], alternative = reliable.sort(rank)[0];
      // A hard failure bypasses the trend debounce. Forecasts only steer
      // new "best" connections, never pinned services or the default route.
      if (!incumbent) {
        this.best = top.id;
        this.confirmations = 0;
      } else if (incumbent.forecast?.risk && alternative && score(alternative.id) >= score(incumbent.id) - BETTER) {
        this.confirmations = this.candidate === alternative.id ? this.confirmations + 1 : 1;
        this.candidate = alternative.id;
        if (this.confirmations >= 3) this.best = alternative.id;
      } else {
        this.confirmations = 0;
        const next = alternative ?? top;
        if (score(next.id) >= score(incumbent.id) + BETTER) this.best = next.id;
      }
      read.find(r => r.id === this.best)!.preferred = true;
      want.set("best_line", lineMark(this.best!));
    } else {
      this.best = null;
      this.confirmations = 0;
    }
    for (const { wan } of rules)
      if (wan !== "best" && limited(c.ports.find((p) => p.portId === wan))) want.set("line_" + wan, !usable.length || usable.some((p) => p.portId === wan) ? lineMark(wan) : "");
    // Not over another line: the addresses belong to this one. Devices use IPv4 until it is back.
    if (c.ipv6 && c.ports.filter((p) => p.role === "WAN").length > 1) want.set("six_line", up.some((p) => p.portId === c.ipv6!.wan) ? "" : "reject");
    // Publish every affected class in one nft transaction. A failed write
    // leaves the last good marks in place and the entire batch retryable.
    const changes = [...want].filter(([chain, mark]) => this.chains.get(chain) !== mark);
    if (!changes.length) return;
    const commands = changes.flatMap(([chain, mark]) => {
      const name = "inet hotelgw " + chain;
      return ["flush chain " + name, ...(mark === "reject" ? REFUSE_SIX.map((r) => `add rule ${name} ${r}`) : mark ? [`add rule ${name} ct mark set ${mark} meta mark set ${mark} accept`] : [])];
    });
    await this.runner.run("nft", [commands.join("; ") + ";"]);
    for (const [chain, mark] of changes) this.chains.set(chain, mark);
  }
}
