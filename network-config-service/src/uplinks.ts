import { createConnection } from "node:net";
import type { CommandRunner } from "./apply.js";
import type { PortsConfig, PortConfig } from "./types.js";
import { checkPlan } from "./plan.js";

type Link = PortConfig & Required<Pick<PortConfig, "uplink" | "staticWan">>;
type Reading = {
  id: string;
  healthy: boolean;
  successes: number;
  failures: number;
  latency: number | null;
  active: boolean;
  checked: number;
};
type Probe = (port: Link) => Promise<number | null>;
const protocol = "196",
  metric = "42";
export function tcpProbe(runner: CommandRunner): Probe {
  return async (port) => {
    const { target, port: service } = port.uplink;
    const localAddress = port.staticWan.address.split("/")[0];
    // A missing policy route must never let a failed provider borrow its neighbour's path.
    const route = JSON.parse(
      (await runner.run("ip", ["-j", "-4", "route", "get", target, "from", localAddress])).stdout,
    )[0];
    if (route.dev !== port.interfaceName) return null;
    return new Promise((resolve) => {
      const start = performance.now();
      const socket = createConnection({ host: target, port: service, localAddress, family: 4 });
      const finish = (value: number | null) => {
        socket.destroy();
        resolve(value);
      };
      socket.setTimeout(1200, () => finish(null));
      socket.once("error", () => finish(null));
      socket.once("connect", () => finish(Math.round(performance.now() - start)));
    });
  };
}

// Called inside the same serialization boundary as gateway changes and rollback.
export class Uplinks {
  private fingerprint = "";
  private applied = "";
  private state: Reading[] = [];
  private error: string | null = null;
  private lastChange = 0;
  private cleaned = false;
  constructor(
    private runner: CommandRunner,
    private probe: Probe = tcpProbe(runner),
  ) {}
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
      if (!this.cleaned && (await ip("show", "default", "proto", protocol)).stdout.trim())
        await ip("flush", "exact", "default", "proto", protocol);
      this.cleaned = true;
      return;
    }
    if (c.version !== 2 || checkPlan(c).length) throw Error("Invalid multi-WAN configuration");
    const measured = await Promise.all(
      ports.map(async (p) => {
        const old = this.state.find((x) => x.id === p.portId);
        const latency = await this.probe(p).catch(() => null);
        const successes = latency === null ? 0 : (old?.successes ?? 0) + 1;
        const failures = latency === null ? (old?.failures ?? 0) + 1 : 0;
        // Start immediately on the first good sample. Require three consecutive
        // successes to rejoin after a fault, and two misses to leave.
        const healthy = !old ? latency !== null : old.healthy ? failures < 2 : successes >= 3;
        return { id: p.portId, healthy, successes, failures, latency, checked: Date.now(), active: false };
      }),
    );
    this.state = measured;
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
    const current = (await ip("show", "default", "proto", protocol)).stdout;
    const present =
      current.includes("metric " + metric) && active.every((p) => current.includes("dev " + p.interfaceName));
    if (key !== this.applied || (active.length ? !present : !!current.trim())) {
      if (active.length) await ip("replace", "default", "proto", protocol, "metric", metric, ...hops);
      else await ip("flush", "exact", "default", "proto", protocol);
      if (key !== this.applied) this.lastChange = Date.now();
      this.applied = key;
    }
    for (const r of measured) r.active = active.some((p) => p.portId === r.id);
  }
}
