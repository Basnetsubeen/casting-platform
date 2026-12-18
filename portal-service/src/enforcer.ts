import { promises as fs } from "node:fs";
import path from "node:path";
import {
  inSubnet,
  classMinor,
  dnsmasqConf,
  guestNetFrom,
  isBestEffort,
  nftRuleset,
  tcAddDevice,
  tcChangeDevice,
  tcDelDevice,
  tcSetupCommands,
} from "./generators.js";
import { parseLeases, parseNeigh, parseTcClassStats } from "./parsers.js";
import type { CommandRunner } from "./runner.js";
import { GUEST_SUBNET, IFB, type AllowEntry, type GuestNet, type PortRoleEntry } from "./types.js";

export interface EnforcerPaths {
  nftPath: string;
  dnsmasqConfPath: string;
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
  readonly guestSubnet?:string;
  readonly ready?:boolean;
  apply(entries: AllowEntry[]): Promise<void>;
  counters(): Promise<DeviceCounters[]>;
  lookup(ip: string): Promise<string | null>;
  /** Guest-subnet IP a MAC holds now, for devices the hotel lets through without signing in. */
  ipOf(mac: string): Promise<string | null>;
}

/**
 * Keeps the kernel in step with the backend's allowlist. Fail closed: the allow set is empty
 * from start() until the first apply().
 */
export class Enforcer implements EnforcerLike {
  private net: GuestNet | null = null;
  /** Shaped devices, by IP (a tc class belongs to an address). */
  private shaped = new Map<string, AllowEntry>();
  private firstApplyDone = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly runner: CommandRunner,
    private readonly readPorts: () => Promise<PortRoleEntry[]>,
    private readonly paths: EnforcerPaths,
  ) {}

  get guestSubnet(){return this.net?.subnet??GUEST_SUBNET}
  get ready(){return !!this.net}
  get applied(): boolean {
    return this.firstApplyDone;
  }

  private get savedPath(): string {
    return path.join(this.paths.stateDir, "allowlist.json");
  }

  start(): Promise<void> {
    return this.serial(async () => {
      const net = guestNetFrom(await this.readPorts());
      // Block first: guests only get addresses (dnsmasq) once unsigned traffic is dropped.
      await this.loadNft(net, []);
      await this.setup(net);
      // Then put back the last list so a restart doesn't cut off guests with time left; the
      // backend's next push (within a minute) corrects anything that ended meanwhile.
      // Missing or unreadable (cut short by a power loss) means nothing to restore.
      const saved = await fs
        .readFile(this.savedPath, "utf8")
        .then((t) => JSON.parse(t) as AllowEntry[])
        .catch((): AllowEntry[] => []);
      if (saved.length)
        await this.enforce(saved, false).catch((error) => console.error(`restore failed: ${(error as Error).message}`));
    });
  }

  apply(entries: AllowEntry[]): Promise<void> {
    return this.serial(() => this.enforce(entries, true));
  }

  /** `confirmed`: the list came from the backend (not restored from disk). */
  private async enforce(entries: AllowEntry[], confirmed: boolean): Promise<void> {
    const net = guestNetFrom(await this.readPorts());
    if(entries.some(e=>!inSubnet(e.ip,net.subnet)))throw Error("Device outside current guest subnet");
    if (!this.net || this.net.subnet!==net.subnet || this.net.guestIf !== net.guestIf || this.net.wanIf !== net.wanIf) await this.setup(net);
    await this.loadNft(net, entries);

    const next = new Map(entries.map((e) => [e.ip, e]));
    const failed: string[] = [];
    for (const ip of [...this.shaped.keys()]) {
      if (next.has(ip)) continue;
      await this.runAll(tcDelDevice(net, ip), true);
      this.shaped.delete(ip);
    }
    for (const e of entries) {
      const prev = this.shaped.get(e.ip);
      if (prev && prev.downKbps === e.downKbps && prev.upKbps === e.upKbps) {
        this.shaped.set(e.ip, e);
        continue;
      }
      const ok = await this.runAll(prev ? tcChangeDevice(net, e) : tcAddDevice(net, e), false);
      if (ok) this.shaped.set(e.ip, e);
      else failed.push(e.ip);
    }
    if (confirmed) this.firstApplyDone = true;
    // Temp file then rename, so a power loss leaves the old list or the new one, never half.
    await fs.writeFile(`${this.savedPath}.tmp`, JSON.stringify(entries));
    await fs.rename(`${this.savedPath}.tmp`, this.savedPath);
    // The device is allowed but unshaped; it is retried on the next apply.
    if (failed.length) throw new Error(`Speed shaping failed for ${failed.join(", ")}`);
  }

  async counters(): Promise<DeviceCounters[]> {
    const net = this.net;
    if (!net) return [];
    const read = async (dev: string) =>
      parseTcClassStats(
        (await this.runner.run("tc", ["-s", "-j", "class", "show", "dev", dev])).stdout.toString("utf8"),
      );
    const [down, up] = [await read(net.guestIf), await read(IFB)];
    return [...this.shaped.values()].map((e) => {
      const minor = classMinor(e.ip, net.subnet);
      return {
        mac: e.mac,
        ip: e.ip,
        down: down.get(minor) ?? 0,
        up: up.get(minor) ?? 0,
      };
    });
  }

  async lookup(ip: string): Promise<string | null> {
    // Only guests get sessions; the neighbour table also holds management-LAN machines.
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || !inSubnet(ip, this.guestSubnet)) return null;
    const leases = await fs.readFile(this.paths.leasesPath, "utf8").catch(() => "");
    const fromLease = parseLeases(leases).get(ip);
    if (fromLease) return fromLease;
    const dev = this.net?.guestIf;
    const res = await this.runner.run("ip", ["-j", "neigh", "show", ...(dev ? ["dev", dev] : [])]);
    return parseNeigh(res.stdout.toString("utf8")).get(ip) ?? null;
  }

  async ipOf(mac: string): Promise<string | null> {
    if (!/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac)) return null;
    const ok = (ip: string) => inSubnet(ip, this.guestSubnet);
    const leases = await fs.readFile(this.paths.leasesPath, "utf8").catch(() => "");
    for (const [ip, m] of parseLeases(leases)) if (m === mac && ok(ip)) return ip;
    const dev = this.net?.guestIf;
    const res = await this.runner.run("ip", ["-j", "neigh", "show", ...(dev ? ["dev", dev] : [])]);
    for (const [ip, m] of parseNeigh(res.stdout.toString("utf8"))) if (m === mac && ok(ip)) return ip;
    return null;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async setup(net: GuestNet): Promise<void> {
    await fs.mkdir(path.dirname(this.paths.dnsmasqConfPath), {
      recursive: true,
    });
    await fs.writeFile(this.paths.dnsmasqConfPath, dnsmasqConf(net, this.paths.stateDir), "utf8");
    const restart = await this.runner.run("systemctl", ["restart", "dnsmasq"], {
      timeoutMs: 20_000,
    });
    if (restart.code !== 0) throw new Error(`dnsmasq restart failed: ${restart.stderr.trim()}`);
    for (const cmd of tcSetupCommands(net)) {
      const res = await this.runner.run(cmd[0], cmd.slice(1));
      if (res.code !== 0 && !isBestEffort(cmd)) throw new Error(`${cmd.join(" ")} failed: ${res.stderr.trim()}`);
    }
    this.net = net;
    this.shaped.clear();
  }

  private async loadNft(net: GuestNet, entries: AllowEntry[]): Promise<void> {
    await fs.mkdir(path.dirname(this.paths.nftPath), { recursive: true });
    await fs.writeFile(this.paths.nftPath, nftRuleset(net, entries), "utf8");
    // nft -f is one transaction: on failure the previously loaded rules stay in force.
    const res = await this.runner.run("nft", ["-f", this.paths.nftPath]);
    if (res.code !== 0) throw new Error(`nft refused the portal ruleset: ${res.stderr.trim()}`);
  }

  /** Runs every command; returns false if any non-best-effort one failed. */
  private async runAll(cmds: string[][], bestEffort: boolean): Promise<boolean> {
    let ok = true;
    for (const cmd of cmds) {
      const res = await this.runner.run(cmd[0], cmd.slice(1));
      if (res.code !== 0 && !bestEffort) ok = false;
    }
    return ok;
  }
}
