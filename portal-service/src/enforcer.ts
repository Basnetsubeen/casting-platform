import { promises as fs } from "node:fs";
import path from "node:path";
import { isIPv4 } from "node:net";
import {
  inSubnet,
  classMinor,
  dnsmasqConf,
  guestNetworks,
  isBestEffort,
  nftRuleset,
  sitesRuleset,
  sixKey,
  tcAddDevice,
  tcChangeDevice,
  tcDelDevice,
  tcSetupCommands,
  tcSixAdd,
  tcSixDel,
} from "./generators.js";
import { parseLeases, parseNeigh, parseTcClassStats } from "./parsers.js";
import type { CommandRunner } from "./runner.js";
import { GUEST_SUBNET, IFB, type AllowEntry, type GuestNet, type PortRoleEntry } from "./types.js";
import { keep, kept } from "./kept.js";

export interface EnforcerPaths {
  nftPath: string;
  dnsmasqConfPath: string;
  namesDir?: string;
  leasesPath: string;
  stateDir: string;
}

export interface DeviceCounters {
  mac: string;
  ip: string;
  down: number;
  up: number;
}

/** What the HTTP layer needs; the tests fake it. */
export interface EnforcerLike {
  readonly applied: boolean;
  readonly guestSubnet?: string;
  readonly guestSubnets?: string[];
  readonly ready?: boolean;
  apply(entries: AllowEntry[], blocked?: string[]): Promise<void>;
  counters(): Promise<DeviceCounters[]>;
  guestLeases?(): Promise<[string, string][]>;
  lookup(ip: string): Promise<string | null>;
  /** Guest-subnet IP a MAC holds now, for devices the hotel lets through without signing in. */
  ipOf(mac: string): Promise<string | null>;
}

/**
 * Keeps the kernel in step with the backend's allowlist. Fail closed: the allow set is empty
 * from start() until the first apply().
 */
export class Enforcer implements EnforcerLike {
  private nets: GuestNet[] = [];
  get guestSubnets() {
    return this.nets.map((n) => n.subnet);
  }
  private network(ip: string) {
    return this.nets.find((n) => inSubnet(ip, n.subnet));
  }
  portalUrl(ip: string) {
    return (this.network(ip) ?? this.nets[0])?.portalUrl;
  }
  /** Shaped devices, by IP (a tc class belongs to an address). */
  private shaped = new Map<string, AllowEntry>();
  /** Devices whose class also counts their IPv6, with that class. Only these may use it. */
  private six = new Map<string, number>();
  /** Devices staff blocked. Only networks without sign-in need the list. */
  private blocked: string[] = [];
  private firstApplyDone = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly runner: CommandRunner,
    private readonly readPorts: () => Promise<PortRoleEntry[]>,
    private readonly paths: EnforcerPaths,
  ) {}

  get guestSubnet() {
    return this.nets[0]?.subnet ?? GUEST_SUBNET;
  }
  get ready() {
    return !!this.nets.length;
  }
  get applied(): boolean {
    return this.firstApplyDone;
  }

  private get savedPath(): string {
    return path.join(this.paths.stateDir, "allowlist.json");
  }

  start(): Promise<void> {
    return this.serial(async () => {
      const net = guestNetworks(await this.readPorts());
      // Block first: guests only get addresses (dnsmasq) once unsigned traffic is dropped.
      await this.loadNft(net, []);
      await this.setup(net);
      // Then put back the last list so a restart doesn't cut off guests with time left; the
      // backend's next push (within a minute) corrects anything that ended meanwhile.
      // Missing or unreadable (cut short by a power loss) means nothing to restore.
      const text = await kept(this.savedPath, (t) => JSON.parse(t) as AllowEntry[] | { entries: AllowEntry[]; blocked: string[] }).catch(() => null);
      // Older versions saved the list alone.
      const saved = Array.isArray(text) ? text : (text?.entries ?? []);
      this.blocked = Array.isArray(text) ? [] : (text?.blocked ?? []);
      if (saved.length || this.blocked.length)
        await this.enforce(
          saved.filter((e) => this.network(e.ip)),
          false,
        ).catch((error) => console.error(`restore failed: ${(error as Error).message}`));
    });
  }

  apply(entries: AllowEntry[], blocked: string[] = []): Promise<void> {
    return this.serial(() => {
      this.blocked = blocked;
      return this.enforce(entries, true);
    });
  }

  /** `confirmed`: the list came from the backend (not restored from disk). */
  private async enforce(entries: AllowEntry[], confirmed: boolean): Promise<void> {
    const net = guestNetworks(await this.readPorts());
    if (entries.some((e) => !net.some((n) => inSubnet(e.ip, n.subnet))))
      throw Error("Device outside current guest subnet");
    if (JSON.stringify(this.nets) !== JSON.stringify(net)) {
      await this.loadNft(net, []);
      await this.setup(net);
    }
    // Remove revoked sessions first. New devices stay closed until both traffic classes exist. A device whose
    // speed changes keeps its classes meanwhile, so it stays online: busy hours change every guest at once.
    const open = entries.filter((e) => this.shaped.get(e.ip)?.mac === e.mac);
    await this.loadNft(net, open);

    const next = new Set(entries.map((e) => e.ip));
    const gone = [...this.shaped.keys()].filter((ip) => !next.has(ip));
    // Before the classes: the kernel keeps a class that a filter still points to.
    const moved = await this.unshapeSix(entries);
    await this.runAll(gone.flatMap((ip) => tcDelDevice(this.network(ip)!, ip)), true);
    for (const ip of gone) this.shaped.delete(ip);

    const work: AllowEntry[] = [];
    for (const e of entries) {
      const prev = this.shaped.get(e.ip);
      if (prev && prev.downKbps === e.downKbps && prev.upKbps === e.upKbps) this.shaped.set(e.ip, e);
      else work.push(e);
    }
    const add = (e: AllowEntry) => tcAddDevice(this.network(e.ip)!, e);
    const change = (e: AllowEntry) => tcChangeDevice(this.network(e.ip)!, e);
    const remove = async (e: AllowEntry) => {
      const net = this.network(e.ip)!, minor = classMinor(e.ip, net.subnet);
      for (const [key, at] of this.six) if (at === minor && key.startsWith(net.guestIf + " ")) { await this.runAll(tcSixDel(net, minor), true); this.six.delete(key); }
      await this.runAll(tcDelDevice(net, e.ip), true);
    };
    // Many at once go as one batch. If the kernel refuses any of it, each device is set on its own.
    const batched = work.length > 8;
    const done = batched && (await this.runAll(work.flatMap((e) => (this.shaped.has(e.ip) ? change(e) : add(e))), false));
    const failed: string[] = [];
    for (const e of work) {
      const had = this.shaped.has(e.ip);
      let ok = done || (had && (await this.runAll(change(e), false)));
      if (!ok) {
        if (had || batched) await remove(e);
        ok = await this.runAll(add(e), false);
      }
      if (ok) this.shaped.set(e.ip, e);
      else {
        failed.push(e.ip);
        await remove(e);
        this.shaped.delete(e.ip);
      }
    }
    const admitted = entries.filter((e) => this.shaped.has(e.ip));
    const added = await this.shapeSix(admitted);
    if (failed.length || admitted.length !== open.length || moved || added) await this.loadNft(net, admitted);
    if (confirmed && !failed.length) this.firstApplyDone = true;
    await keep(this.savedPath, JSON.stringify({ entries: admitted, blocked: this.blocked }));
    // Retry failed clients on the next reconciliation.
    if (failed.length) throw new Error(`Speed shaping failed for ${failed.join(", ")}`);
  }

  /** Where each device's IPv6 belongs. A device with several addresses uses the class of the first. */
  private sixPlaces(entries: AllowEntry[]) {
    const places = new Map<string, { net: GuestNet; mac: string; minor: number }>();
    for (const { ip, mac } of entries) {
      const net = this.network(ip)!;
      if (net.six && !net.open && !places.has(sixKey(net, mac))) places.set(sixKey(net, mac), { net, mac, minor: classMinor(ip, net.subnet) });
    }
    return places;
  }
  private async unshapeSix(entries: AllowEntry[]) {
    const places = this.sixPlaces(entries), gone = [...this.six].filter(([key, minor]) => places.get(key)?.minor !== minor);
    await this.runAll(gone.flatMap(([key, minor]) => tcSixDel(this.nets.find((n) => key.startsWith(n.guestIf + " "))!, minor)), true);
    for (const [key] of gone) this.six.delete(key);
    return gone.length > 0;
  }
  /** A device this fails for keeps its IPv4 and stays without IPv6 until the next round. */
  private async shapeSix(entries: AllowEntry[]) {
    const work = [...this.sixPlaces(entries)].filter(([key]) => !this.six.has(key));
    const done = work.length > 8 && (await this.runAll(work.flatMap(([, w]) => tcSixAdd(w.net, w.mac, w.minor)), false));
    let added = false;
    for (const [key, { net, mac, minor }] of work) {
      if (!done && work.length > 8) await this.runAll(tcSixDel(net, minor), true);
      if (done || (await this.runAll(tcSixAdd(net, mac, minor), false))) { this.six.set(key, minor); added = true; }
      else {
        await this.runAll(tcSixDel(net, minor), true);
        console.error("IPv6 stays off for a device: its speed limit could not be set");
      }
    }
    return added;
  }

  async counters(): Promise<DeviceCounters[]> {
    if (!this.nets.length) return [];
    const read = async (dev: string) =>
      parseTcClassStats(
        (await this.runner.run("tc", ["-s", "-j", "class", "show", "dev", dev])).stdout.toString("utf8"),
      );
    return (
      await Promise.all(
        this.nets.map(async (net) => {
          const [down, up] = await Promise.all([read(net.guestIf), read(net.ifb ?? IFB)]);
          return [...this.shaped.values()]
            .filter((e) => this.network(e.ip) === net)
            .map((e) => {
              const minor = classMinor(e.ip, net.subnet);
              return {
                mac: e.mac,
                ip: e.ip,
                down: down.get(minor) ?? 0,
                up: up.get(minor) ?? 0,
              };
            });
        }),
      )
    ).flat();
  }

  // One snapshot per monitoring cycle, independent of the number of guests.
  async guestLeases() {
    const leases = await fs.readFile(this.paths.leasesPath, "utf8");
    return [...parseLeases(leases)].filter(([ip]) => isIPv4(ip) && this.network(ip) && !this.network(ip)?.noDhcp);
  }

  async lookup(ip: string): Promise<string | null> {
    // Only guests get sessions; the neighbour table also holds management-LAN machines.
    if (!isIPv4(ip) || !this.network(ip)) return null;
    const leases = await fs.readFile(this.paths.leasesPath, "utf8").catch(() => "");
    const fromLease = parseLeases(leases).get(ip);
    if (fromLease && !this.network(ip)?.noDhcp) return fromLease;
    const dev = this.network(ip)?.guestIf;
    const res = await this.runner.run("ip", ["-j", "neigh", "show", ...(dev ? ["dev", dev] : [])]);
    return parseNeigh(res.stdout.toString("utf8")).get(ip) ?? null;
  }

  async ipOf(mac: string): Promise<string | null> {
    if (!/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac)) return null;
    const leases = await fs.readFile(this.paths.leasesPath, "utf8").catch(() => "");
    for (const [ip, m] of parseLeases(leases)) if (m === mac && this.network(ip) && !this.network(ip)?.noDhcp) return ip;
    for (const net of this.nets) {
      const res = await this.runner.run("ip", ["-j", "neigh", "show", "dev", net.guestIf]);
      for (const [ip, m] of parseNeigh(res.stdout.toString("utf8"))) if (m === mac && this.network(ip) === net) return ip;
    }
    return null;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async setup(net: GuestNet[]): Promise<void> {
    await fs.mkdir(path.dirname(this.paths.dnsmasqConfPath), {
      recursive: true,
    });
    // dnsmasq refuses to start without this folder, whether or not security-service has written to it.
    if (this.paths.namesDir) await fs.mkdir(path.join(this.paths.namesDir, "hosts"), { recursive: true });
    await fs.writeFile(this.paths.dnsmasqConfPath, dnsmasqConf(net, this.paths.stateDir, this.paths.namesDir), "utf8");
    await this.nft(this.paths.nftPath + ".sites", sitesRuleset(net));
    const restart = await this.runner.run("systemctl", ["restart", "dnsmasq"], {
      timeoutMs: 20_000,
    });
    if (restart.code !== 0) throw new Error(`dnsmasq restart failed: ${restart.stderr.trim()}`);
    for (const segment of net)
      for (const cmd of tcSetupCommands(segment)) {
        const res = await this.runner.run(cmd[0], cmd.slice(1));
        if (res.code !== 0 && !isBestEffort(cmd))
          throw new Error(`${cmd.join(" ")} failed: ${res.stderr.trim()}`);
      }
    this.nets = net;
    this.shaped.clear();
    this.six.clear();
  }

  private loadNft(net: GuestNet[], entries: AllowEntry[]): Promise<void> {
    return this.nft(this.paths.nftPath, nftRuleset(net, entries, this.blocked, this.six));
  }

  private async nft(file: string, rules: string): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, rules, "utf8");
    // nft -f is one transaction: on failure the previously loaded rules stay in force.
    const res = await this.runner.run("nft", ["-f", file]);
    if (res.code !== 0) throw new Error(`nft refused the portal ruleset: ${res.stderr.trim()}`);
  }

  /** Runs every tc command, many of them as one batch; returns false if any non-best-effort one failed. */
  private async runAll(cmds: string[][], bestEffort: boolean): Promise<boolean> {
    if (cmds.length > 48) {
      const file = path.join(this.paths.stateDir, "shaping.batch");
      await fs.writeFile(file, cmds.map((c) => c.slice(1).join(" ") + "\n").join(""), "utf8");
      const res = await this.runner.run("tc", [...(bestEffort ? ["-force"] : []), "-batch", file], { timeoutMs: 60_000 });
      return bestEffort || res.code === 0;
    }
    let ok = true;
    for (const cmd of cmds) {
      const res = await this.runner.run(cmd[0], cmd.slice(1));
      if (res.code !== 0 && !bestEffort) ok = false;
    }
    return ok;
  }
}
