import { fileURLToPath } from "node:url";
import { readFile, lstat } from "node:fs/promises";
import { z } from "zod";
import type { CommandRunner } from "./apply.js";
import type { PortsConfig } from "./types.js";

const port = z.string().regex(/^port[1-6]$/);
const scan = z.object({
  links: z.record(port, z.tuple([z.number().int().positive(), z.number().int().nonnegative()])),
  pairs: z.array(z.tuple([port, port])).max(15),
  seen: z.array(port).max(6),
});
type Sample = z.infer<typeof scan>;
type Row = { port: string; peer: string; status: "protected" | "isolated" | "checking" | "failed"; clean: number };
function decode(text: string): Sample {
  const links: Sample["links"] = {},
    pairs: Sample["pairs"] = [];
  const lines = text.trim().split("\n");
  const [tag, ...seen] = lines.pop()!.split(" ");
  if (tag !== "seen") throw Error("Partial probe report");
  for (const line of lines) {
    const [kind, a, b, c] = line.split(" ");
    if (kind === "link") links[port.parse(a)] = [Number(b), Number(c)];
    else if (kind === "pair") pairs.push([a, b]);
    else throw Error("Unknown probe report");
  }
  const sample = scan.parse({ links, pairs, seen });
  if (sample.pairs.some(([a, b]) => a >= b || !links[a] || !links[b] || !seen.includes(a) || !seen.includes(b)))
    throw Error("Incomplete cable evidence");
  return sample;
}
type RecordEvent = (event: string, changes: string[]) => Promise<void>;
type Held = { name: string; port: string; peer: string; index: number; down: number; cycle?: number; clean: number };
const helper = fileURLToPath(new URL("./aurora-port-check", import.meta.url));
const prefix = "aurora_cable_";

// Only access ports with no infrastructure duties can be cut automatically.
export function candidates(config: PortsConfig) {
  const blocked = new Set([
    ...config.ports.flatMap((p) => p.bond?.with ?? []),
    ...(config.routes ?? []).flatMap((r) => [r.portId, r.alternate]),
    config.dynamic?.link,
  ]);
  const preference = ["SPARE", "IPTV", "HOTSPOT"];
  return config.ports
    .filter(
      (p) =>
        config.version === 2 &&
        port.safeParse(p.portId).success &&
        p.interfaceName === p.portId &&
        p.mode === "ACCESS" &&
        !p.off &&
        !p.bond &&
        !p.tags?.length &&
        !p.vlanIds.length &&
        !blocked.has(p.portId) &&
        preference.includes(p.role),
    )
    .sort((a, b) => preference.indexOf(a.role) - preference.indexOf(b.role) || b.portId.localeCompare(a.portId))
    .map((p) => p.portId);
}

async function tables(runner: CommandRunner): Promise<Held[]> {
  const { stdout } = await runner.run("nft", ["-j", "list", "tables"], 900);
  const found: Held[] = [];
  for (const { table } of JSON.parse(stdout).nftables) {
    if (table?.family !== "netdev" || !table.name.startsWith(prefix)) continue;
    const m = /^aurora_cable_(port[1-6])_(port[1-6])_(\d+)_(\d+)$/.exec(table.name);
    if (!m || m[1] === m[2] || found.some((h) => h.port === m[1])) throw Error("Unrecognized quarantine");
    found.push({ name: m[0], port: m[1], peer: m[2], index: Number(m[3]), down: Number(m[4]), clean: 0 });
  }
  return found;
}

async function verify(runner: CommandRunner, h: Held) {
  // Older nft JSON omits the bound device even for a netdev hook.
  const { stdout } = await runner.run("nft", ["list", "table", "netdev", h.name], 900);
  for (const hook of ["ingress", "egress"]) {
    const chain = stdout
      .split("chain guard_" + hook + " {")[1]
      ?.split("}")[0]
      ?.replaceAll('"', "");
    if (
      !chain?.includes("hook " + hook + " device " + h.port + " priority ") ||
      !chain.includes("policy drop;") ||
      !chain.includes("01:80:c2:00:00:0e") ||
      !chain.includes("0x88b5")
    )
      throw Error("Quarantine hooks missing");
  }
}

async function unchanged(id: string, [index, down]: number[]) {
  const root = "/sys/class/net/" + port.parse(id) + "/";
  for (const key of ["master", "bridge"]) {
    if (
      await lstat(root + key).catch((e) => {
        if (e.code !== "ENOENT") throw e;
        return null;
      })
    )
      return false;
  }
  return (
    Number(await readFile(root + "ifindex")) === index &&
    (await readFile(root + "operstate", "utf8")).trim() === "up" &&
    Number(await readFile(root + "carrier_down_count")) === down
  );
}

// Netdev hooks keep carrier up. Only the link-local probe can cross the quarantine.
// Submit both directions in one transaction, without replacing the hotel firewall.
function rules(h: Held) {
  return (
    "create table netdev " +
    h.name +
    "; " +
    ["ingress", "egress"]
      .map(
        (hook) =>
          `add chain netdev ${h.name} guard_${hook} { type filter hook ${hook} device "${h.port}" priority -500; policy drop; }; ` +
          `add rule netdev ${h.name} guard_${hook} ether daddr 01:80:c2:00:00:0e ether type 0x88b5 accept; ` +
          `add rule netdev ${h.name} guard_${hook} counter drop;`,
      )
      .join(" ")
  );
}

export class LoopGuard {
  private held = new Map<string, Held>();
  private rows: Row[] = [];
  private sampledAt = 0;
  private checked: string[] = [];
  private error = false;
  private busy = false;
  private generation = 0;
  private started = -Infinity;
  private ready?: { plan: string; at: number; sample?: Sample; owned?: Held[] };
  private last = -Infinity;
  constructor(private runner: CommandRunner) {}
  snapshot() {
    return {
      sampledAt: this.sampledAt,
      checked: this.checked,
      rows: this.rows,
      phase: this.error
        ? "error"
        : !this.sampledAt
          ? "starting"
          : performance.now() - this.last > 12000
            ? "stale"
            : "live",
    };
  }
  async validateChange(next: PortsConfig) {
    const allowed = candidates(next);
    return (await tables(this.runner)).every((h) => allowed.includes(h.port));
  }
  private reset() {
    for (const h of this.held.values()) h.clean = 0;
  }
  async tick(config: PortsConfig, pending: boolean, record: RecordEvent) {
    if (pending) {
      this.generation++;
      this.started = -Infinity;
      this.ready = undefined;
      this.reset();
      return;
    }
    const plan = JSON.stringify(config);
    const result = this.ready;
    this.ready = undefined;
    if (result && result.plan === plan) {
      try {
        if (!result.sample || !result.owned || performance.now() - result.at > 3500) throw Error("Incomplete check");
        if (performance.now() - this.last > 12000) this.reset();
        await this.reconcile(config, result.sample, result.owned, record);
        this.checked = Object.keys(result.sample.links);
        this.last = performance.now();
        this.sampledAt = Date.now();
        if (this.error) await record("Cable monitoring resumed", []);
        this.error = false;
      } catch (e) {
        this.reset();
        if (!this.error) {
          this.error = true;
          console.error("Cable guard failed", (e as Error).message);
          await record("Cable protection needs attention", ["Check probe permissions and netdev firewall hooks."]);
        }
      }
    }
    // Do not wait inside the WAN/rollback mutex for either probe window.
    if (this.busy || performance.now() - this.started < 3000) return;
    this.started = performance.now();
    const ids = config.ports.map((p) => port.parse(p.portId));
    const generation = this.generation;
    this.busy = true;
    void Promise.all([
      this.runner.run("/usr/bin/python3", ["-I", helper, "--scan", ...ids], 2500),
      tables(this.runner),
    ])
      .then(([probe, owned]) => {
        if (generation !== this.generation) return;
        this.ready = { plan, owned, sample: decode(probe.stdout), at: performance.now() };
      })
      .catch(() => {
        if (generation !== this.generation) return;
        this.ready = { plan, at: performance.now() };
      })
      .finally(() => {
        this.busy = false;
      });
  }
  private async reconcile(config: PortsConfig, s: Sample, owned: Held[], record: RecordEvent) {
    const eligible = candidates(config);
    const rows: Row[] = [];
    const seen = new Set(s.seen);
    for (const h of this.held.values())
      if (!owned.some((t) => t.name === h.name)) {
        // A firewall reload is not evidence of recabling. Reassert only on
        // the same eligible device, never on replacement hardware.
        h.clean = 0;
        const link = s.links[h.port];
        if (!eligible.includes(h.port) || !link || link[0] !== h.index || !(await unchanged(h.port, link)))
          throw Error("Quarantine removed externally");
        await this.runner.run("nft", [rules(h)], 900);
        await verify(this.runner, h);
        owned.push(h);
        await record("Port isolation repaired", [h.port, h.peer]);
      }
    for (const item of owned) {
      const h = this.held.get(item.port) ?? item;
      this.held.set(h.port, h);
      await verify(this.runner, h);
      const link = s.links[h.port];
      if (!eligible.includes(h.port) || (link && link[0] !== h.index)) throw Error("Isolated port changed");
      if (!link || seen.has(h.port)) {
        h.clean = 0;
        if (link) h.down = link[1];
      } else if (link[1] > h.down) {
        // A second bounce invalidates samples from the previous connection.
        if (h.cycle !== link[1]) h.clean = 0;
        h.cycle = link[1];
        h.clean++;
        if (h.clean >= 3) {
          if (!(await unchanged(h.port, link))) throw Error("Port changed during recovery");
          await this.runner.run("nft", ["delete", "table", "netdev", h.name], 900);
          if ((await tables(this.runner)).some((t) => t.name === h.name)) throw Error("Release failed");
          this.held.delete(h.port);
          await record("Port restored", [h.port, h.peer, "Carrier cycled and three clean cable checks passed."]);
          continue;
        }
      }
      rows.push({ port: h.port, peer: h.peer, clean: h.clean, status: h.clean ? "checking" : "isolated" });
    }
    for (const pair of s.pairs) {
      if (pair.some((p) => this.held.has(p))) continue;
      const target = eligible.find((p) => pair.includes(p));
      const [a, b] = pair;
      if (!target) {
        rows.push({ port: a, peer: b, status: "protected", clean: 0 });
        if (!this.rows.some((r) => r.port === a && r.peer === b && r.status === "protected"))
          await record("Cable loop on protected ports", pair);
        continue;
      }
      const peer = target === a ? b : a;
      const [index, down] = s.links[target];
      const h = { port: target, peer, index, down, clean: 0, name: [prefix + target, peer, index, down].join("_") };
      if (!(await unchanged(target, s.links[target])) || !(await unchanged(peer, s.links[peer])))
        throw Error("Patch changed");
      const row: Row = { port: target, peer, status: "failed", clean: 0 };
      rows.push(row);
      this.rows = rows;
      await this.runner.run("nft", [rules(h)], 900);
      await verify(this.runner, h);
      this.held.set(target, h);
      row.status = "isolated";
      await record("Port isolated", [target, peer, "Reciprocal cable probes confirmed twice."]);
    }
    this.rows = rows;
  }
}
