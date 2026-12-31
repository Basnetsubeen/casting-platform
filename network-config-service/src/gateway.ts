import { connectionCapacity } from "./capacity.js";
import { LoopGuard } from "./loop-guard.js";
import { AdaptiveBfd } from "./adaptive-bfd.js";
import { execFile } from "node:child_process";
import { RouteWatch } from "./route-watch.js";
import { startRouting, stopRouting, inspectRouting, routingReady } from "./live-routing.js";
import { describeChanges } from "./describe.js";
import { leases, Uplinks } from "./uplinks.js";
import { existsSync, promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { resolve4, resolve6 } from "node:dns/promises";
import { get } from "node:http";
import { z } from "zod";
import { readMulticast } from "./multicast.js";
import { readGuestCheck } from "./guest-check.js";
import { askPair, type PairStatus } from "./pair.js";
import { joinedLinks, layout, rebuild, staleLinks } from "./bonds.js";
import { applyPortsConfig, type ApplyPaths, type CommandRunner } from "./apply.js";
import { generateNetworkdFiles } from "./generators/networkd.js";
import { generateNftablesRuleset } from "./generators/nftables.js";
import { loadPortsConfig, savePortsConfig } from "./store.js";
import { sixNow } from "./ipv6.js";
import { cuts, modern, hostLists, hostsScript, timedItems, timedScript } from "./objects.js";
import { checkPlan, numberOf, range, upgrade } from "./plan.js";
import { APPS_PORT, defaultPortsConfig, networks, PHYSICAL_PORTS, USB_PORT, VPN_INTERFACE, type PortsConfig, type ZoneConfig } from "./types.js";
import { TunnelKeys, tunnelLinks, writeTunnels } from "./ipsec.js";
import { dial, trouble, type Trouble } from "./pppoe.js";
import { ensureVpnKey } from "./vpn.js";
import { routingKeys, writeRouting } from "./routing.js";
import { forget, keep, kept } from "./kept.js";

const pathIndex = z.number().int().min(0).max(5).nullable();
const relayReading = z.object({
  at: z.number().int().positive(), active: pathIndex, ready: z.boolean(),
  paths: z.array(z.object({
    relay: z.union([z.literal(1), z.literal(2)]), line: z.string().regex(/^(?:port|pppoe)[1-6]$/),
    healthy: z.boolean(), upstreamDown: z.boolean().optional(), latencyMs: z.number().nonnegative().nullable(),
  })).min(4).max(6),
  events: z.array(z.object({ at: z.number().int().positive(), previous: pathIndex, current: pathIndex })).max(12),
});
export function parseRelay(text: string, now = Date.now()) {
  try {
    const data = relayReading.parse(JSON.parse(text));
    const paths = data.paths;
    const width = paths.length / 2;
    const invalid = (i:number|null) => i !== null && i >= paths.length;
    if (!Number.isInteger(width) || invalid(data.active) || data.events.some(e=>invalid(e.previous)||invalid(e.current))
      || new Set(paths.slice(0,width).map(p=>p.line.slice(-1))).size !== width || paths.some((p,i) =>
      p.relay !== 1 + Math.floor(i/width) || p.line !== paths[i%width].line)) return null;
    const stale = data.at > now || now - data.at > 3000;
    const ready = !stale && data.ready && data.active !== null && paths[data.active].healthy;
    return { ...data, stale, ready };
  } catch { return null; }
}
const relayStatus = () => fs.readFile("/run/aurora-continuity/status.json", "utf8").then(text => parseRelay(text), () => null);

const revision = (config: PortsConfig) => createHash("sha256").update(JSON.stringify(config)).digest("hex");
type Draft = { id: string; actor: string; time: number; base: string; plan: PortsConfig };
type Pending = { id: string; deadline: number; previous: PortsConfig; attempted?: PortsConfig; restarting?: boolean; actor: string; firewallOnly?: boolean; guestsUntouched?: boolean };
/** The ports built into the box, which a change can never add to or take from. */
const jacks = (ports: { portId: string }[]) => ports.map((p) => p.portId).filter((id) => id !== USB_PORT && id !== APPS_PORT).join();
type Entry = { actor: string; event: string; time: number; changes: string[] };
export interface GatewayOptions {
  simulation: boolean;
  loopGuard?: boolean;
  guestPath: string;
  vpnKeyPath?: string;
  tunnelKeysPath?: string;
  tunnelConfPath?: string;
  routingConfPath?: string;
  multicastPath?: string;
  pairSocket?: string;
  guestCheckDir?: string;
  timeoutMs?: number;
  resolve?: (name: string) => Promise<string[]>;
}
export async function inventory(simulation: boolean) {
  return Promise.all(
    [...PHYSICAL_PORTS.map((p) => p.portId), USB_PORT].map(async (portId) => {
      if (simulation) return { portId, present: true, state: "simulated", mac: "", speed: "" };
      const read = (key: string) =>
        fs
          .readFile("/sys/class/net/" + portId + "/" + key, "utf8")
          .then((t) => t.trim())
          .catch(() => "");
      const [state, mac, speed, rx, tx, droppedIn, droppedOut] = await Promise.all(
        [
          "operstate",
          "address",
          "speed",
          "statistics/rx_bytes",
          "statistics/tx_bytes",
          "statistics/rx_dropped",
          "statistics/tx_dropped",
        ].map(read),
      );
      return {
        portId,
        present: !!mac,
        counters:
          rx && tx ? { rx: Number(rx), tx: Number(tx), drops: Number(droppedIn) + Number(droppedOut) } : null,
        // Most USB drivers never say more than "unknown" about a link that works.
        state: portId === USB_PORT && state === "unknown" ? "up" : state || "missing",
        mac,
        speed: Number(speed) > 0 ? speed : "",
      };
    }),
  );
}
const command = z
  .object({
    action: z.enum(["saveDraft", "deleteDraft", "preview", "apply", "confirm", "revert", "factory"]),
    actor: z.string().min(1).max(200),
    base: z.string(),
    plan: z.unknown().optional(),
    changeId: z.string().optional(),
    draftId: z.guid().optional(),
  })
  .strict();
async function read<T>(path: string, fallback: T): Promise<T> {
  return (await kept(path, (text) => JSON.parse(text, modern) as T)) ?? fallback;
}
async function write(path: string, data: unknown) {
  await keep(path, JSON.stringify(data));
}
// A cold portal loads Node, DHCP and the traffic shaper before opening its
// socket. Restarting it every 13s can prevent a busy appliance from ever
// recovering. Hold the switch firewall until the exact policy is ready.
export async function probePortal(expected: string, socketPath: string, timeoutMs: number) {
  return new Promise<boolean>((resolve) => {
    const req = get({ socketPath, path: "/ready", agent: false }, (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk;
        if (data.length > 4096) {
          finish(false);
          req.destroy();
        }
      });
      res.on("error", () => finish(false));
      res.on("end", () => {
        try {
          const value = JSON.parse(data);
          finish(
            res.statusCode === 200 &&
              value.ready === true &&
              (value.subnets?.join(",") ?? value.subnet) === expected,
          );
        } catch {
          finish(false);
        }
      });
    });
    const timer = setTimeout(() => {
      req.destroy();
      finish(false);
    }, timeoutMs);
    function finish(ok: boolean) {
      clearTimeout(timer);
      resolve(ok);
    }
    req.on("error", () => finish(false));
  });
}

export async function portalReady(expected: string, probe = probePortal) {
  const deadline = performance.now() + 90_000;
  let pause = 250;
  while (performance.now() < deadline) {
    const timeout = Math.min(2500, deadline - performance.now());
    if (await probe(expected, "/run/portal-service/portal.sock", timeout)) {
      if (performance.now() <= deadline) return;
      break;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(pause, remaining)));
    pause = Math.min(2000, pause * 2);
  }
  throw Error("Portal did not confirm the guest policy");
}
export function firstBootPlan(ids: string[], zones: ZoneConfig): PortsConfig {
  const defaults = upgrade(defaultPortsConfig(), zones);
  const present = defaults.ports.filter((p) => ids.includes(p.portId));
  if (present.length < 3 || present[0].portId !== "port1" || present[1].portId !== "port2")
    throw Error("Check the appliance port map. WAN and guest require port1 and port2 on first boot.");
  // Port 5 remains management on larger boards. A three-port unit has no spare IPTV trunk.
  if (!present.some((p) => p.role === "CORPORATE")) {
    const last = present.length - 1;
    const id = present[last].portId;
    present[last] = { ...defaults.ports.find((p) => p.role === "CORPORATE")!, portId: id, interfaceName: id };
  }
  // The last port nothing else needs becomes the on-site management port.
  const spare = present.map((p) => p.role).lastIndexOf("SPARE");
  if (spare >= 0) present[spare] = { ...present[spare], role: "MGMT" };
  const config = { ...defaults, ports: present };
  const issues = checkPlan(config);
  if (issues.length) throw Error(issues.join(" · "));
  return config;
}

type Version = { id: string; time: number; actor: string | null; changes: string[]; plan: PortsConfig };
const VERSIONS = 40;
type Given = { id: string; address: string | null; router: string | null; clash: string | null; trouble: Trouble };
export class Gateway {
  constructor(
    private paths: ApplyPaths,
    private zones: ZoneConfig,
    private runner: CommandRunner,
    private options: GatewayOptions,
  ) {
    this.uplinks = new Uplinks(runner);
    if (options.loopGuard && !options.simulation) this.guard = new LoopGuard(runner);
  }
  private guard?: LoopGuard;
  private uplinks: Uplinks;
  private syncStatus: "yes" | "no" | "unknown" = "unknown";
  private lastSyncCheck = -Infinity;
  private checkClock() {
    const now = performance.now();
    if (now - this.lastSyncCheck < 30000) return;
    this.lastSyncCheck = now;
    execFile("timedatectl", ["show", "--property=NTPSynchronized", "--value"],
      {timeout: 1500, maxBuffer: 1024}, (err, output) => {
        const value = output.trim();
        this.syncStatus = !err && (value === "yes" || value === "no") ? value : "unknown";
      });
  }
  private adaptive = new AdaptiveBfd();
  private routeWatch = new RouteWatch();
  close() {
    this.adaptive.reset();
    this.routeWatch.close();
    this.uplinks.close();
  }
  multicast = () => fs.readFile(this.options.multicastPath ?? "/run/hotel-multicast/status.json", "utf8").then((text) => readMulticast(text), () => null);
  get guestCheckDir() {
    return this.options.guestCheckDir ?? "/run/hotel-guest-check";
  }
  guestCheck = () => fs.readFile(this.guestCheckDir + "/status.json", "utf8").then((text) => readGuestCheck(text), () => null);
  get pairSocket() {
    return this.options.pairSocket ?? "/run/hotel-pair/pair.sock";
  }
  /** Null when the service can't be asked. */
  pair = () => askPair(this.pairSocket, "/status").then((r) => (r.status === 200 ? (r.body as PairStatus) : null), () => null);
  checks() {
    return this.uplinks.take();
  }
  hold(portId: string | null) {
    this.uplinks.held = portId;
  }
  monitorPeriod() {
    return this.uplinks.snapshot().links.length ? 250 : 2000;
  }
  async monitor() {
    if (this.options.simulation) return;
    this.checkClock();
    await this.routeWatch.tick((event, changes) => this.record("system",event,changes));
    const previous = this.uplinks.snapshot();
    const live = await loadPortsConfig(this.paths.portsConfigPath);
    await this.uplinks.refresh(live);
    const pending = (this.guard || live.dynamic?.bfdAdaptive) && !!(await read<Pending | null>(this.marker, null));
    await this.guard?.tick(live, !!pending, (event, changes) => this.record("system", event, changes));
    if (live.dynamic?.bfdAdaptive && !pending) {
      await this.adaptive.tick(live.dynamic, this.runner, (event, changes) => this.record("system",event,changes));
    } else this.adaptive.reset();
    await this.times(live).catch((error) => console.error("Policies with hours were not updated", (error as Error).message));
    // The rules may be replaced while it asks. The next minute puts that right.
    void this.names(live)?.catch((error) => console.error("Names in address lists were not updated", (error as Error).message));
    const next = this.uplinks.snapshot();
    if (previous.repairs !== next.repairs)
      await this.record("system", "WAN routing repaired", ["Restored gateway-managed routing after a change outside the approved configuration."]);
    if (previous.lastChange !== next.lastChange)
      await this.record(
        "system",
        "WAN paths changed",
        next.links.map((l) => l.id + " · " + (l.active ? "routing" : l.healthy ? "standby" : "down")),
      );
  }
  /** What the names in address lists last meant: each address, and when it was last given. */
  private hosts = new Map<string, Map<string, number>>();
  private asked = 0;
  /** Asks every minute, without holding up the checks of the internet lines. An address counts for an hour after it was last given, because many services take turns with several. */
  private names(c: PortsConfig, now = Date.now()): Promise<void> | null {
    const lists = c.version === 2 ? hostLists(c) : [], wanted = new Set(lists.flatMap((l) => l.hosts));
    for (const name of this.hosts.keys()) if (!wanted.has(name)) this.hosts.delete(name);
    if (!lists.length || now - this.asked < 60_000) return null;
    this.asked = now;
    return (async () => {
      const fresh = new Map<string, string[]>(), look = this.options.resolve ?? (async (name: string) => (await Promise.all([resolve4(name), c.ipv6 ? resolve6(name) : []].map((v) => Promise.resolve(v).catch(() => [])))).flat());
      await Promise.all([...wanted].map(async (name) => {
        const known = this.hosts.get(name) ?? new Map<string, number>(), found = await look(name).catch(() => []);
        fresh.set(name, found.filter((a) => !known.has(a)));
        for (const a of found) known.set(a, now);
        for (const [a, seen] of known) if (now - seen > 3_600_000) known.delete(a);
        this.hosts.set(name, known);
      }));
      await this.fill(c);
      // A block also ends what was open to an address that wasn't known yet.
      await this.cut(lists.flatMap((l) => l.blocked.flatMap((s) => l.hosts.flatMap((h) => (fresh.get(h) ?? []).map((a) => ["-s", s, "-d", a])))), c);
    })();
  }
  private async fill(c: PortsConfig) {
    for (const { set, hosts } of c.version === 2 ? hostLists(c) : []) {
      const found = [...new Set(hosts.flatMap((h) => [...(this.hosts.get(h)?.keys() ?? [])]))];
      await this.runner.run("nft", [hostsScript(set, found.filter((a) => !a.includes(":")))]);
      if (c.ipv6) await this.runner.run("nft", [hostsScript(set + "_six", found.filter((a) => a.includes(":")))]);
    }
  }
  private timed = { at: 0, on: new Map<string, boolean>() };
  /** Opens and closes what depends on the time, and ends the connections that must not go on. */
  private async times(c: PortsConfig, force = false) {
    const now = Date.now(), items = c.version === 2 ? timedItems(c, now) : [], moved = items.filter((t) => this.timed.on.get(t.key) !== t.on);
    if (!items.length || (!force && !moved.length && Math.abs(now - this.timed.at) < 30_000)) return;
    await this.runner.run("nft", [timedScript(items)]);
    this.timed = { at: now, on: new Map(items.map((t) => [t.key, t.on])) };
    await this.cut(moved.filter((t) => t.on !== t.opens).flatMap((t) => t.cut), c);
  }
  /** conntrack also reports failure when there was nothing to end. */
  private async cut(found: string[][], c?: PortsConfig) {
    for (const args of found) if (!args.some((a) => a.includes(":"))) await this.runner.run("conntrack", ["-D", "-f", "ipv4", ...args]).catch(() => {});
    // IPv6 connections aren't known by a device's IPv4 address, so all are looked at again. The ones still allowed carry on.
    if (c?.ipv6 && found.length) await this.runner.run("conntrack", ["-D", "-f", "ipv6"]).catch(() => {});
  }
  private get marker() {
    return this.paths.portsConfigPath + ".pending";
  }
  private get draftPath() {
    return this.paths.portsConfigPath + ".draft";
  }
  private get audit() {
    return this.paths.portsConfigPath + ".history";
  }
  private get versionsPath() {
    return this.paths.portsConfigPath + ".versions";
  }
  /** Everything staff kept, newest first, with what the hotel had before the oldest. */
  async versions() {
    const live = revision(await loadPortsConfig(this.paths.portsConfigPath));
    let found = false;
    return (await read<Version[]>(this.versionsPath, [])).map(({ plan, ...v }) => ({ ...v, current: !found && (found = revision(plan) === live) }));
  }
  version = async (id: string) => (await read<Version[]>(this.versionsPath, [])).find((v) => v.id === id)?.plan ?? null;
  private async remember(actor: string, plan: PortsConfig, previous: PortsConfig) {
    const old = await read<Version[]>(this.versionsPath, []), at = Date.now();
    const next = { id: randomUUID(), time: at, actor, changes: describeChanges(upgrade(previous, this.zones), plan), plan };
    // Moving to the current settings format can't be undone by going back, so the version before it is saved in the new format.
    const before = old.length ? old : [{ id: randomUUID(), time: at, actor: null, changes: ["Before the first saved change"], plan: upgrade(previous, this.zones) }];
    await write(this.versionsPath, [next, ...before].slice(0, VERSIONS));
  }
  private async record(actor: string, event: string, changes: string[] = []) {
    const history = await read<Entry[]>(this.audit, []);
    await write(this.audit, [{ actor, event, time: Date.now(), changes }, ...history.slice(0, 199)]);
  }
  async state() {
    const live = await loadPortsConfig(this.paths.portsConfigPath);
    const config = upgrade(live, this.zones);
    // Kept while nothing is plugged in, unlike a jack this board doesn't have. The one for containers is never plugged in.
    const usb = config.ports.filter((p) => p.portId === USB_PORT), apps = config.ports.filter((p) => p.portId === APPS_PORT);
    const ports = (await inventory(this.options.simulation)).filter((p) => p.portId !== USB_PORT || p.present || usb.length);
    // New boards can have fewer jacks than the six-slot factory image.
    config.ports = ports
      .filter((p) => p.present && p.portId !== USB_PORT)
      .map<PortsConfig["ports"][number]>(
        (p) =>
          config.ports.find((x) => x.portId === p.portId) ?? {
            portId: p.portId,
            interfaceName: p.portId,
            mode: "ACCESS",
            role: "SPARE",
            vlanIds: [],
          },
      )
      .concat(usb, apps);
    const pending = await read<Pending | null>(this.marker, null);
    const draft = await read<Draft | null>(this.draftPath, null);
    const base = revision(live);
    const stale =
      draft &&
      (draft.base !== base ||
        jacks(draft.plan.ports) !== jacks(config.ports));
    const history = (await read<Entry[]>(this.audit, [])).slice(0,30);
    const transit=config.dynamic && !this.options.simulation ?
      await inspectRouting(config.dynamic,this.runner).catch(()=>null) : null;
    return {
      draft: draft && { ...draft, stale },
      ports,
      config,
      base,
      simulation: this.options.simulation,
      capacity: this.options.simulation ? undefined : await connectionCapacity(),
      sampledAt: Date.now(),
      hosts: Object.fromEntries([...this.hosts].map(([name, found]) => [name, [...found.keys()]])),
      routing: !config.dynamic ? "off" : this.options.simulation ? "simulation" :
        transit?.ready ? "learned" : "waiting",
      loopGuard: this.guard && {
        ...this.guard.snapshot(),
        // The staff monitor polls less often than the gateway. Preserve short incidents.
        restored: history.filter(e=>e.actor==="system" && e.event==="Port restored")
          .map(e=>({port:e.changes[0],peer:e.changes[1],at:e.time})),
      },
      timeSynchronized: this.options.simulation || performance.now()-this.lastSyncCheck > 60000 ? "unknown" : this.syncStatus,
      routingPeers:transit?.peers,
      routingWatch:this.routeWatch.snapshot(),
      uplinks: this.uplinks.snapshot(),
      relay: this.options.simulation ? null : await relayStatus(),
      relayExpected: !this.options.simulation && await fs.readFile("/etc/aurora-continuity/edge.env", "utf8")
        .then(text => /^OPTIONS=.*--secondary\b/m.test(text), () => false),
      given: await this.given(live),
      ...(live.ipv6 && !this.options.simulation ? { six: await sixNow(live, this.runner).catch(() => null) } : {}),
      joined: this.options.simulation ? [] : await joinedLinks(live),
      multicast: !live.multicast ? "off" : this.options.simulation || await this.multicast() ? "running" : "stopped",
      ...(await this.pair().then((p) => p?.paired ? { pair: { role: p.role, problem: p.problem ?? p.sessionProblem ?? null } }
        : !p && !this.options.simulation && config.ports.some((v) => v.role === "PAIR") ? { pair: { role: "unknown", problem: "The spare device service does not answer." } } : {})),
      pending: pending ? { id: pending.id, deadline: pending.deadline, actor: pending.actor } : null,
      legacy: live.version !== 2,
      history,
    };
  }
  /** Same order as portal-service reads them, which confirms the list when it is ready. */
  private guests(c: PortsConfig) {
    if (c.version !== 2) return [this.zones.guestSubnet];
    return networks(c).filter((n) => n.role === "HOTSPOT").map((n) => n.subnet);
  }
  private async protect(c: PortsConfig, previous?: PortsConfig) {
    if (!this.options.simulation)
      await write(this.options.guestPath, {
        active: this.guests(c)[0],
        subnets: this.guests(c),
        headends: c.ports.flatMap((p) =>
          p.role === "IPTV" || p.role === "WAN" || p.role === "CORPORATE"
            ? [p.portId]
            : p.role === "VLAN_TRUNK"
              ? (p.tags?.filter((t) => !t.service).map((t) => t.id) ?? p.vlanIds).map((id) => "vlan" + id)
              : [],
        ),
        protected: [...new Set([...this.guests(c), ...(previous ? this.guests(previous) : [])])],
      });
  }
  private async install(next: PortsConfig, old: PortsConfig, firewallOnly = false, guestsUntouched = false, restoring = false) {
    const reroute = !this.options.simulation && !!(next.dynamic || old.dynamic) && (restoring || !isDeepStrictEqual(next.dynamic, old.dynamic) || !isDeepStrictEqual(next.ports, old.ports));
    if (reroute) {
      this.adaptive.reset();
      this.routeWatch.close();
      await stopRouting(this.runner);
    }
    await this.installNetwork(next, old, firewallOnly, guestsUntouched);
    // The new rules begin with every timed policy closed.
    await this.times(next, true);
    // And with empty name lists. What is known goes back at once, and anything new is asked for straight away.
    await this.fill(next);
    this.asked = 0;
    if (old.version === 2 && next.version === 2) {
      const ended = cuts(old, next), moved = !isDeepStrictEqual(old.ipv6, next.ipv6);
      // Without its own chains, IPv6 that is already open would carry on.
      await this.cut(moved ? [...ended, []] : ended, old.ipv6 ? old : next);
    }
    if (reroute) {
      if (next.dynamic) await startRouting(next, this.runner);
      this.routeWatch.configure(next.dynamic);
    }
  }
  private async dropChangedVpn(old: PortsConfig, next: PortsConfig) {
    if (this.options.simulation || isDeepStrictEqual(old.vpn, next.vpn)) return;
    const there = await fs.access("/sys/class/net/" + VPN_INTERFACE).then(
      () => true,
      (error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return false; },
    );
    if (there) await this.runner.run("networkctl", ["delete", VPN_INTERFACE]);
  }
  private async installNetwork(next: PortsConfig, old: PortsConfig, firewallOnly: boolean, guestsUntouched: boolean) {
    // nft replaces our tables in one transaction. A rule change has no reason
    // to interrupt guest DHCP, rebuild shapers or restart the portal.
    if (firewallOnly) {
      await applyPortsConfig(next, this.zones, this.runner, this.paths, "firewall");
      return;
    }
    // The VPN device keeps its old peers until it is made again.
    if (next.vpn && !this.options.simulation) await ensureVpnKey(this.options.vpnKeyPath);
    const dropTunnels = async () => {
      if (this.options.simulation) return;
      for (const link of tunnelLinks(old).filter((l) => !tunnelLinks(next).includes(l)))
        if (await fs.access("/sys/class/net/" + link).then(() => true, () => false)) await this.runner.run("networkctl", ["delete", link]);
    };
    // Routes, NAT and VPN leave guests signed in: no portal restart, no traffic hold.
    if (guestsUntouched) {
      await this.dropChangedVpn(old, next);
      await applyPortsConfig(next, this.zones, this.runner, this.paths);
      await dropTunnels();
      await this.tunnels(next);
      await this.swapRoutes(next);
      await this.dial(next);
      await this.monitor();
      return;
    }
    await this.protect(next, old);
    // During reassignment never carry an old portal ACL over to a new set of interfaces.
    if (!this.options.simulation) {
      const guard = this.paths.nftablesConfPath + ".switch";
      await fs.writeFile(
        guard,
        'table inet hotelgw_switch {}\ndelete table inet hotelgw_switch\ntable inet hotelgw_switch {\n chain forward { type filter hook forward priority -60; policy accept; iifname { "port*", "pppoe*", "vlan*" } drop; }\n}\n',
      );
      await this.runner.run("nft", ["-f", guard]);
    }
    await this.dropChangedVpn(old, next);
    await applyPortsConfig(next, this.zones, this.runner, this.paths);
    await dropTunnels();
    await this.tunnels(next);
    await this.swapRoutes(next);
    await this.dial(next);
    if (!this.options.simulation) {
      const stale = staleLinks(old, next);
      for (const link of stale)
        if (await fs.access("/sys/class/net/" + link).then(() => true, () => false)) await this.runner.run("networkctl", ["delete", link]);
      const links = rebuild(old, next).filter((link) => existsSync("/sys/class/net/" + link));
      const bonds = (c: PortsConfig) => c.ports.map(layout);
      // After a reload networkd can still point a port at a joined link that was deleted, so it has to start again.
      if (!isDeepStrictEqual(bonds(old), bonds(next))) await this.runner.run("systemctl", ["restart", "systemd-networkd.service"]);
      else if (links.length) await this.runner.run("networkctl", ["reconfigure", ...links]);
      for (const oldGuest of old.ports.filter((p) => p.role === "HOTSPOT").map((p) => p.interfaceName))
        if (
          oldGuest &&
          /^port[1-6]$/.test(oldGuest) &&
          !next.ports.some((p) => p.role === "HOTSPOT" && p.interfaceName === oldGuest)
        ) {
          // Release the portal's old traffic shaper when its port moves.
          for (const q of ["ingress", "root"])
            await this.runner.run("tc", ["qdisc", "del", "dev", oldGuest, q]).catch(() => {});
        }
      await this.runner.run("systemctl", ["restart", "portal-service.service"]);
      await portalReady(this.guests(next).join(","));
      await this.monitor();
      await this.runner.run("nft", ["delete", "table", "inet", "hotelgw_switch"]);
    }
  }
  /** Restarts IPsec only when its own settings changed, so other changes never cut a link. */
  private async tunnels(c: PortsConfig) {
    if (this.options.simulation || !(await writeTunnels(c, this.options.tunnelConfPath, this.options.tunnelKeysPath))) return;
    await this.runner.run("systemctl", [c.tunnels?.length ? "restart" : "stop", "strongswan.service"]);
  }
  private async swapRoutes(c: PortsConfig) {
    if (this.options.simulation || !(await writeRouting(c, this.options.routingConfPath, this.options.tunnelKeysPath))) return;
    await this.runner.run("systemctl", [c.routing ? "restart" : "stop", "frr.service"]);
  }
  private async dial(c: PortsConfig) {
    if (!this.options.simulation) await dial(c, c.ports.some((p) => p.pppoe) ? await TunnelKeys(this.options.tunnelKeysPath) : {}, this.runner);
  }
  /** What each automatic or PPPoE line has been given, and what is wrong with it. */
  private async given(c: PortsConfig): Promise<Given[]> {
    const lines = c.ports.filter((p) => p.role === "WAN" && !p.staticWan);
    if (!lines.length || this.options.simulation) return [];
    const got = await leases(this.runner, lines).catch(() => null);
    return Promise.all(lines.map(async (p) => {
      const lease = got?.get(p.portId), n = lease?.address ? numberOf(lease.address) : null;
      const clash = n === null ? undefined : networks(c).find((v) => { const r = range(v.subnet); return n >= r.start && n <= r.end; });
      return { id: p.portId, address: lease?.address ?? null, router: lease?.router ?? null, clash: clash?.id ?? null, trouble: lease?.address || !p.pppoe ? null : await trouble(this.runner, p.portId.slice(4)) };
    }));
  }
  /** Saved twice, so the copy kept beside it isn't the change that was just undone. */
  private async settle(config: PortsConfig) {
    for (let i = 0; i < 2; i++) await savePortsConfig(config, this.paths.portsConfigPath);
  }
  async recover(atStartup = false) {
    const pending = await read<Pending | null>(this.marker, null);
    if (!pending || (!atStartup && pending.deadline > Date.now())) return;
    if (atStartup) {
      if (!this.options.simulation) {
        // networkd may already have loaded the trial files. Preserve that topology
        // across retries before replacing ports.json, including for older markers.
        const attempted = pending.attempted ?? await loadPortsConfig(this.paths.portsConfigPath);
        await write(this.marker, { ...pending, attempted, restarting: true, deadline: 0 });
        await this.dropChangedVpn(attempted, pending.previous);
        await this.settle(pending.previous);
        return;
      }
      await this.settle(pending.previous);
      await this.record("system", "Restored after restart", [pending.id]);
      await forget(this.marker);
    } else await this.revert(pending, "system", pending.restarting ? "Restored after restart" : "Confirmation timed out");
  }
  async startup() {
    await this.recover(true);
    if (!this.options.simulation) {
      // Only initialise an empty disk. Never renumber an existing site's roles on reboot.
      // A start that saw too few ports runs on a stand-in, which is no site's choice until somebody changes it.
      const file = this.paths.portsConfigPath, standIn = file + ".stand-in";
      const empty = (await kept(file, () => true)) === null;
      const untouched = async () => !(await read(this.marker, null)) && isDeepStrictEqual(await loadPortsConfig(file), await read(standIn, null));
      if (empty || (await untouched())) {
        await this.runner.run("udevadm", ["settle", "--timeout=15"]);
        const ids = (await inventory(false)).filter((p) => p.present && p.portId !== USB_PORT).map((p) => p.portId);
        if (ids.length >= 3) {
          await savePortsConfig(firstBootPlan(ids, this.zones), file);
          await forget(standIn);
        } else if (empty) await write(standIn, defaultPortsConfig());
      }
    }
    const live = await loadPortsConfig(this.paths.portsConfigPath);
    await this.protect(live);
    if(!this.options.simulation)this.routeWatch.configure(live.dynamic);
    // A change that was undone by a restart left its own links behind. A missing key must not stop the hotel's internet.
    await this.tunnels(live).catch((error) => console.error("IPsec links could not be set up", (error as Error).message));
    await this.swapRoutes(live).catch((error) => console.error("Dynamic routing could not be set up", (error as Error).message));
    await this.dial(live).catch((error) => console.error("PPPoE lines could not be started", (error as Error).message));
  }
  private async revert(p: Pending, actor: string, reason: string) {
    const current = p.attempted ?? await loadPortsConfig(this.paths.portsConfigPath);
    await this.install(p.previous, current, p.firewallOnly, p.guestsUntouched, true);
    await this.protect(p.previous);
    await this.settle(p.previous);
    await this.record(actor, reason, [p.id]);
    await forget(this.marker);
  }
  async run(raw: unknown) {
    const parsed = command.safeParse(raw);
    if (!parsed.success) return { status: 400, body: { message: "Invalid change request" } };
    const { actor, action, plan, base, changeId } = parsed.data;
    const error = (message: string, status = 409) => ({ status, body: { message } });
    await this.recover();
    const current = await this.state();
    if (current.base !== base) return error("The configuration changed. Reload before editing.");
    const pending = await read<Pending | null>(this.marker, null);
    if (action === "confirm" || action === "revert") {
      if (
        action === "confirm" &&
        jacks(current.config.ports) !== jacks((await loadPortsConfig(this.paths.portsConfigPath)).ports)
      )
        return error("Port inventory changed. Revert and check connections.");
      if (!pending || changeId !== pending.id) return error("This change is no longer pending.");
      if (action === "revert") await this.revert(pending, actor, "Reverted");
      else {
        if (
          !this.options.simulation &&
          current.config.ports.some((p) => p.uplink) &&
          (this.uplinks.snapshot().error || !this.uplinks.snapshot().links.some((l) => l.active))
        )
          return error("Wait for a healthy uplink or revert the trial.");
        if (current.config.dynamic && !this.options.simulation && !await routingReady(current.config.dynamic,this.runner).catch(()=>false))
          return error("Waiting for the first approved prefix and all configured peers.");
        if (pending.deadline <= Date.now()) return error("Confirmation window expired.");
        await this.protect(current.config);
        await this.record(actor, "Confirmed", [pending.id]);
        await forget(this.marker);
        await this.remember(actor, current.config, pending.previous).catch((err) => console.error("This version was not kept", (err as Error).message));
        // A saved draft stays available through a revert or timeout.
        if (current.draft && revision(current.draft.plan) === base)
          await forget(this.draftPath).catch((err) => console.error("Draft cleanup failed", err));
      }
      return { status: 200, body: await this.state() };
    }
    if (pending) return error("Confirm or revert the pending change first.");
    if (action === "saveDraft" || action === "deleteDraft") {
      if (current.draft?.id !== parsed.data.draftId)
        return error("Another administrator changed the draft. Reload before saving.");
      if (action === "deleteDraft") {
        if (!current.draft) return error("There is no saved draft.");
        await forget(this.draftPath);
        await this.record(actor, "Draft deleted", [current.draft.id]);
        return { status: 200, body: await this.state() };
      }
    }
    const next = action === "factory"
      ? firstBootPlan(current.config.ports.map((p) => p.portId), this.zones)
      : (modern("", plan) as PortsConfig);
    if (current.config.dynamic?.peers && next.dynamic && !next.dynamic.peers)
      return error("Remove the authenticated profile before setting up a plaintext link.",400);
    const issues = checkPlan(next);
    if (issues.length) return error(issues.join(" · "), 400);
    const keys = next.tunnels?.length ? await TunnelKeys(this.options.tunnelKeysPath) : {}, keyless = next.tunnels?.find((t) => !keys[t.key]);
    if (keyless) return error(`Enter or create the shared key for ${keyless.name}.`, 400);
    const swapped = routingKeys(next), known = swapped.length ? await TunnelKeys(this.options.tunnelKeysPath) : {};
    if (swapped.some((k) => !known[k])) return error("Enter or create the key for the other router.", 400);
    const dialled = next.ports.filter((p) => p.pppoe), secrets = dialled.length ? await TunnelKeys(this.options.tunnelKeysPath) : {}, locked = dialled.find((p) => !secrets[p.pppoe!.key]);
    if (locked) return error(`Enter the PPPoE password for ${locked.name || "port " + locked.portId.slice(4)}.`, 400);
    if (jacks(next.ports) !== jacks(current.config.ports))
      return error("Physical port inventory changed. Reload the port list.");
    const spare = await this.pair();
    if (spare?.paired && next.ports.find((p) => p.portId === spare.port)?.role !== "PAIR")
      return error("Remove the spare device first. Port " + spare.port!.slice(4) + " is its cable.");
    const changes = describeChanges(current.config, next);
    if (!isDeepStrictEqual(current.config.dynamic,next.dynamic))
      changes.push(next.dynamic ? "Dynamic routing · " + JSON.stringify(next.dynamic) : "Disable dynamic routing");
    // Never hide a difference the wording above does not know about.
    if (!changes.length && !isDeepStrictEqual(next, current.config)) changes.push("Other settings");
    if (current.legacy) changes.push("Move to the current settings format. Remote login from the internet closes, and single-network ports stop using VLAN tags");
    if (!changes.length) return error("There are no changes to apply.", 400);
    if (action === "saveDraft") {
      const draft: Draft = { id: randomUUID(), actor, time: Date.now(), base, plan: next };
      await write(this.draftPath, draft);
      await this.record(actor, "Draft saved", [draft.id, ...changes]);
      return { status: 200, body: await this.state() };
    }
    if (action === "preview") {
      const files = generateNetworkdFiles(next, this.zones);
      return { status: 200, body: { changes, files, firewall: generateNftablesRuleset(next, this.zones) } };
    }
    const previous = await loadPortsConfig(this.paths.portsConfigPath);
    // A draft may be prepared offline. Never switch users to an uncommissioned relay.
    const added = next.nat?.filter(n => n.wan === "relay" && !previous.nat?.some(r => r.from === n.from && r.wan === "relay"));
    if (added?.length && !this.options.simulation) {
      const sessions = await this.runner.run("wg", ["show", "all", "latest-handshakes"], 1500).catch(() => null);
      const recent = (sessions?.stdout ?? "").trim().split("\n").flatMap(row => {
        const [dev, , stamp] = row.split(/\s+/);
        const age = Date.now() / 1000 - Number(stamp);
        return age >= 0 && age < 180 ? [dev] : [];
      });
      const pair = await relayStatus();
      const commissioned = pair?.ready && recent.filter(dev => dev === "au-relay").length === pair.paths.length &&
        pair.paths.every(path => path.healthy && next.ports.some(p =>
          p.interfaceName === path.line && p.role === "WAN" && p.uplink));
      const mirrored = !pair && ["au-path1", "au-path2", "au-relay"].every(dev => recent.includes(dev));
      if (!commissioned && !mirrored)
        return error("Connect the encrypted relay and verify all configured internet lines before enabling it.", 409);
      if (networks(next).some(n => n.role === "HOTSPOT" && added.some(r => r.from === n.id))) {
        const portal = await this.runner.run("nft", ["list", "chain", "inet", "hotelgw_portal", "forward"], 1500).catch(() => null);
        if (!portal?.stdout.includes("aurora-relay-guard"))
          return error("Update the guest portal service before enabling the relay.", 409);
      }
    }
    if (this.guard && !(await this.guard.validateChange(next)))
      return error("Resolve cable isolation before reassigning an isolated port.");
    // Record the scope before any side effects. A full installation may fail
    // before the new ports file is written, so never infer scope during recovery.
    // The guest DNS learns the addresses of these names, so it has to read a new list.
    const names = (c: PortsConfig) => (c.steering ?? []).flatMap((s) => (s.sites ? [s.sites] : []));
    const guestsUntouched = previous.version === 2 && next.version === 2 &&
      isDeepStrictEqual(previous.ports, next.ports) && isDeepStrictEqual(previous.guestDns, next.guestDns) && isDeepStrictEqual(previous.ipv6, next.ipv6) && isDeepStrictEqual(names(previous), names(next));
    const marker = {
      guestsUntouched,
      firewallOnly: guestsUntouched && isDeepStrictEqual(generateNetworkdFiles(previous, this.zones), generateNetworkdFiles(next, this.zones)),
      id: randomUUID(),
      actor,
      previous,
      attempted: next,
      deadline: Date.now() + (this.options.timeoutMs ?? 120000),
    };
    await this.record(actor, "Apply requested", [marker.id, ...changes]);
    await write(this.marker, marker);
    try {
      await this.install(next, previous, marker.firewallOnly, marker.guestsUntouched);
      marker.deadline = Date.now() + (this.options.timeoutMs ?? 120000);
      await write(this.marker, marker);
      return { status: 200, body: await this.state() };
    } catch {
      try {
        await this.revert(marker, actor, "Apply failed · restored");
      } catch {
        await write(this.marker, { ...marker, deadline: 0 });
        return error("Restore incomplete. Automatic retry active. Check the appliance console.", 503);
      }
      return error("Apply failed. Previous configuration restored.", 500);
    }
  }
}
