import { Sampler, type Link, type Probe } from "./sampler.js";
import type { CommandRunner } from "./apply.js";
import { LINE_MASK, lineMark, type PortsConfig } from "./types.js";
import { checkPlan } from "./plan.js";
import type { Tally } from "./lines.js";

type Reading = {
  id: string;
  healthy: boolean;
  successes: number;
  failures: number;
  latency: number | null;
  active: boolean;
  checked: number;
};
const protocol = "196",
  metric = "42";
const table = (portId: string) => 12400 + Number(portId.slice(4));
/**
 * Sends connections marked for a line out on that line, while it is healthy. Everything inside the hotel is
 * looked up first (the main table without its default route), so a mark never pulls local traffic outside.
 */
export const lineRules = (healthy: string[]) => [
  ["priority", "12300", "lookup", "main", "suppress_prefixlength", "0"],
  ...healthy.map((id) => ["priority", String(table(id) - 90), "fwmark", lineMark(id) + "/" + LINE_MASK, "lookup", String(table(id))]),
];
// Called inside the same serialization boundary as gateway changes and rollback.
export class Uplinks {
  private fingerprint = "";
  private validated = "";
  private applied = "";
  private steered: string | null = null;
  private state: Reading[] = [];
  private error: string | null = null;
  private lastChange = 0;
  private cleaned = false;
  private sampler = new Sampler();
  private auditAt = 0;
  private tally: Tally = new Map();
  /** The line a speed test is filling, if any. */
  held: string | null = null;
  constructor(
    private runner: CommandRunner,
    private probe: Probe = this.sampler.sample,
    private auditInterval = 2000,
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
    return { links: this.state, error: this.error, lastChange: this.lastChange };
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
  private async steer(healthy: string[]) {
    const rule = (...args: string[]) => this.runner.run("ip", ["-4", "rule", ...args]);
    this.steered = null;
    if ((await rule("show", "proto", protocol)).stdout.trim()) await rule("flush", "proto", protocol);
    if (healthy.length) for (const r of lineRules(healthy)) await rule("add", ...r, "proto", protocol);
    this.steered = healthy.join();
  }
  private async update(c: PortsConfig) {
    const ports = c.ports.filter((p) => p.role === "WAN" && p.uplink && p.staticWan) as Link[];
    const next = JSON.stringify(ports);
    if (this.fingerprint !== next) {
      this.state = [];
      this.applied = "";
      this.fingerprint = next;
      this.cleaned = false;
    }
    const ip = (...args: string[]) => this.runner.run("ip", ["-4", "route", ...args]);
    if (!ports.length) {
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
    }
    const samples = await this.probe(ports);
    const measured = ports.map((p, i) => {
      const old = this.state.find((x) => x.id === p.portId);
      const latency = typeof samples[i] === "number" ? samples[i] : null;
      // Our own speed test makes a line slow. Only a lost link counts against it then.
      if (this.held === p.portId && samples[i] !== "down" && old) return { ...old, latency, checked: Date.now(), active: false };
      const t = this.tally.get(p.portId) ?? { checks: 0, lost: 0, total: 0 };
      this.tally.set(p.portId, { checks: t.checks + 1, lost: t.lost + Number(latency === null), total: t.total + (latency ?? 0) });
      // Too slow counts as not answering, but the reading is still shown.
      const failed = latency === null || latency > (p.uplink.maxMs ?? Infinity);
      const successes = failed ? 0 : (old?.successes ?? 0) + 1;
      const failures = failed ? (old?.failures ?? 0) + 1 : 0;
      // Carrier loss is definitive. Debounce silent or refusing targets.
      const healthy =
        samples[i] !== "down" && (!old ? !failed : old.healthy ? failures < 2 : successes >= 3);
      return { id: p.portId, healthy, successes, failures, latency, checked: Date.now(), active: false };
    });
    const healthy = ports.filter((_, i) => measured[i].healthy);
    const tier = Math.min(...healthy.map((p) => p.uplink.tier));
    const active = healthy.filter((p) => p.uplink.tier === tier);
    const hops = active.flatMap((p) => [
      "nexthop",
      "via",
      p.staticWan.gateway,
      "dev",
      p.interfaceName,
      "weight",
      String(p.uplink.weight),
    ]);
    const key = JSON.stringify(hops);
    const changed = key !== this.applied;
    let repair = false;
    // Do not queue an ip process between consecutive confirmation probes.
    const settling = measured.some((r) => (r.healthy ? r.failures === 1 : r.successes > 0));
    const lines = healthy.map((p) => p.portId).sort();
    if (!changed && !settling && performance.now() >= this.auditAt) {
      // networkd clears rules it did not make when a port is reconfigured.
      if ((await this.runner.run("ip", ["-4", "rule", "show", "proto", protocol])).stdout.trim().split("\n").filter(Boolean).length !== (lines.length ? lines.length + 1 : 0))
        await this.steer(lines);
      const current = (await ip("show", "default", "proto", protocol)).stdout.trim();
      const devices: string[] = current.match(/\bdev \S+/g) ?? [];
      repair =
        active.length === 0
          ? !!current
          : !/\bmetric 42\b/.test(current) ||
            devices.length !== active.length ||
            !active.every((p) => devices.includes("dev " + p.interfaceName));
      if (!repair) this.auditAt = performance.now() + this.auditInterval;
    }
    if (changed || repair) {
      if (active.length) await ip("replace", "default", "proto", protocol, "metric", metric, ...hops);
      else await ip("flush", "exact", "default", "proto", protocol);
      this.auditAt = performance.now() + this.auditInterval;
      if (changed) this.lastChange = Date.now();
      this.applied = key;
    }
    // After the default route, so a slow rule change never holds up failover.
    if (this.steered !== lines.join()) await this.steer(lines);
    this.state = measured;
    for (const r of measured) r.active = active.some((p) => p.portId === r.id);
  }
}
