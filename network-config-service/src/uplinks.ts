import { Sampler, type Link, type Probe } from "./sampler.js";
import type { CommandRunner } from "./apply.js";
import type { PortsConfig } from "./types.js";
import { checkPlan } from "./plan.js";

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
// Called inside the same serialization boundary as gateway changes and rollback.
export class Uplinks {
  private fingerprint = "";
  private validated = "";
  private applied = "";
  private state: Reading[] = [];
  private error: string | null = null;
  private lastChange = 0;
  private cleaned = false;
  private sampler = new Sampler();
  private auditAt = 0;
  constructor(
    private runner: CommandRunner,
    private probe: Probe = this.sampler.sample,
    private auditInterval = 2000,
  ) {}
  close() {
    this.sampler.close();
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
      const successes = latency === null ? 0 : (old?.successes ?? 0) + 1;
      const failures = latency === null ? (old?.failures ?? 0) + 1 : 0;
      // Carrier loss is definitive. Debounce silent or refusing targets.
      const healthy =
        samples[i] !== "down" && (!old ? latency !== null : old.healthy ? failures < 2 : successes >= 3);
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
    if (!changed && !settling && performance.now() >= this.auditAt) {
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
    this.state = measured;
    for (const r of measured) r.active = active.some((p) => p.portId === r.id);
  }
}
