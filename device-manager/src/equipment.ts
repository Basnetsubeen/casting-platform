import { randomUUID } from "node:crypto";
import { z } from "zod";
import { dayOf } from "./cast-live.js";
import { mapLimit } from "./net.js";
import { inside, isPrivate } from "./setup.js";
import { openSnmp, SnmpRefused, type Snmp, type SnmpTarget } from "./snmp.js";
import { keep, kept } from "./kept.js";
import { cycle, findPower, PowerError, powerOn, StillOff } from "./socket-power.js";
import { FORBIDDEN, holds, readVlans, SET, UNTAGGED, withPort, type GatewayNetwork } from "./vlans.js";

/**
 * Switches, access points and other network equipment, read over SNMP.
 * It reads. It can change three things, each only on a switch where staff allowed that: a socket's power, off and on
 * again, one socket itself, when a stranger's router behind it hands out addresses, and a hotel network that a socket
 * should carry and doesn't. It adds that network, and never takes away one it didn't add. The sockets staff put on a
 * timetable are switched off and on as well.
 */
export const EQUIPMENT_KINDS = ["switch", "ap", "controller", "router", "gateway", "isp", "other"] as const;
export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number];

const ip = z.string().trim().regex(/^(\d{1,3}\.){3}\d{1,3}$/, "Enter an address like 10.10.10.2").refine((v) => v.split(".").every((n) => Number(n) <= 255), "Enter an address like 10.10.10.2");
const key = z.string().min(8, "SNMP passwords have at least 8 characters").max(128);
const asBuilt = z.strictObject({
  tag: z.string().trim().max(64),
  notes: z.string().trim().max(2000),
  document: z.string().trim().max(512).refine(v => {
    if (!v) return true;
    try {
      const u = new URL(v);
      return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash;
    } catch { return false; }
  }, "Use a permanent HTTPS document link without credentials or query parameters"),
});
const about = { asBuilt: asBuilt.optional(), name: z.string().trim().min(1, "Give it a name").max(80), kind: z.enum(EQUIPMENT_KINDS), place: z.string().trim().max(80).optional(), address: ip, port: z.number().int().min(1).max(65535).optional() };
const v3 = { version: z.literal("3"), user: z.string().trim().min(1, "Enter the user name").max(64), auth: z.enum(["sha", "sha256", "sha512"]), authKey: key, priv: z.enum(["aes", "aes256b", "aes256r"]), privKey: key, /** Its sockets may be switched off and on. */ restarts: z.boolean().optional(), /** A socket with a stranger's router may be switched off. */ closes: z.boolean().optional(), /** A hotel network that is missing on a socket may be added. */ networks: z.boolean().optional() };
const v2 = { version: z.literal("2c"), community: z.string().min(1, "Enter the community name").max(64) };
export const equipmentBody = z.discriminatedUnion("version", [z.strictObject({ ...about, ...v3 }), z.strictObject({ ...about, ...v2 })]);
/** Passwords left out stay as they are. */
export const equipmentChange = z.strictObject({ ...about, version: z.enum(["2c", "3"]), user: v3.user, auth: v3.auth, authKey: key, priv: v3.priv, privKey: key, community: v2.community, restarts: z.boolean(), closes: z.boolean(), networks: z.boolean() }).partial();
export const restartBody = z.strictObject({ mac: z.string().regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i, "Send a MAC address like AA:BB:CC:DD:EE:FF"), careful: z.boolean() });
export const reopenBody = restartBody.omit({ careful: true });
const networksList = z.array(z.strictObject({ vlan: z.number().int().min(1).max(4094), name: z.string().max(80), guest: z.boolean() })).max(200);
export const carriesBody = z.strictObject({ networks: networksList });
export const carryBody = z.strictObject({ networks: networksList, id: z.string().max(80), careful: z.boolean() });
export const restBody = z.strictObject({ off: z.array(z.strictObject({ equipment: z.string().max(80), name: z.string().min(1).max(200) })).max(500) });
export const uncarryBody = carryBody.pick({ id: true });
export const whereQuery = z.object({ mac: z.string().transform((v) => v.split(",")).pipe(z.array(z.string().regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i, "Send MAC addresses like AA:BB:CC:DD:EE:FF")).min(1).max(500)) });

type Item = z.infer<typeof equipmentBody> & { id: string };
type Counters = { at: number; in: number; out: number; errors: number };
type Port = { index: number; name: string; label: string; enabled: boolean; up: boolean; mbps: number; half: boolean; inMbps: number | null; outMbps: number | null; errors: number | null; count: Counters; neighbour: string | null; devices: number; history: [number, number, number][] };
type Neighbour = { port: number; name: string; address: string | null; kind: EquipmentKind | null };
type Issue = { id: string; level: "warning" | "critical"; text: string };
type Reading = { at: number; name: string; description: string; location: string; uptime: number; ports: Map<number, Port>; power: { unit: number; budget: number; used: number }[] };
/** What is only read now and then, because it is large or hardly changes. */
type Slow = { at: number; macs: Map<string, number>; /** By interface, the number the switch's own tables use. */ bridge: Map<number, number>; vlans: Map<number, Set<number>> | null; neighbours: Neighbour[]; model: string; serial: string; software: string };
type Live = { reading?: Reading; /** The last one before it stopped, for what was plugged in where. */ last?: Reading; slow?: Slow; misses: number; status: "online" | "offline" | "unknown"; since: number; lastSeen?: number; problem?: string; uplinks: Map<number, { name: string; at: number }> };
type Happened = { id: string; at: number; kind: "down" | "up" | "restarted"; equipment: string; name: string; type: EquipmentKind; minutes?: number };
type Day = [checks: number, answered: number];
type Socket = { on: string; port: number; at: number };
type Closed = { mac: string; on: string; port: number; name: string; label: string; at: number };
type Resting = { on: string; name: string; port: number; at: number };
type Added = { id: string; on: string; port: number; name: string; vlan: number; at: number };
export type Missing = { id: string; /** Towards this device, at the far end of that cable, at an access point, or on no switch at all. */ kind: "uplink" | "link" | "point" | "nowhere"; equipment: string; name: string; port: string; label: string; vlan: number; network: string; guest: boolean; /** Sockets behind it that use the network, or access points that have it. */ others: number; point?: string; /** The switch knows the network, so it can be added from here. */ able: boolean; allowed: boolean };
type Saved = { items: Item[]; days: Record<string, Record<string, Day>>; events: Happened[];
  /** Where each access point (by id) and hotel device (by MAC) was plugged in. A dead one drops off the switch's own list within minutes. */ sockets: Record<string, Socket>;
  /** When each was last restarted, and on which switch. */ restarted: Record<string, { at: number; on: string }>;
  /** Power this service took away and has not put back yet. */ cut: { on: string; power: string; name: string }[];
  /** Sockets this service switched off, until someone switches them on again. */ closed: Closed[];
  /** Sockets that are off because the timetable says so. */ resting: Resting[];
  /** Networks this service added to a socket, so only those can be taken away again. */ added: Added[] };

export class EquipmentError extends Error { constructor(message: string, readonly taken = false) { super(message); } }
/** The order may have arrived. */
class Unsure extends EquipmentError {}
export interface EquipmentDeps { open?: (to: SnmpTarget) => Snmp; guestNetworks(): Promise<string[] | null>; /** The hotel's own TVs and Chromecasts. */ macs?: () => string[]; /** This device's own hardware addresses. */ self?: () => string[]; /** The one it has on a network. */ own?: (vlan: number) => string | null; now?: () => number; wait?: (ms: number) => Promise<unknown> }

const EVERY = 60_000, SLOW = 5 * 60_000, MISSES = 3, LEAST = 10_000, MAX_ITEMS = 500, MAX_EVENTS = 1000, KEEP_DAYS = 400, HISTORY = 60, DAY = 86_400_000, RESTART = 6 * 3_600_000, BUSY = 0.05, /** Without word from the timetable for this long, its sockets are switched on again. */ SILENCE = 15 * 60_000;
const num = (v: unknown): number => typeof v === "number" ? v : Buffer.isBuffer(v) && v.length ? Number(BigInt("0x" + v.toString("hex"))) : typeof v === "bigint" ? Number(v) : 0;
/** Text from a device is not trusted: control characters go, and it is cut short. */
const text = (v: unknown) => (v == null ? "" : String(v)).replace(/[\p{Cc}\p{Cf}\uFFFD]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 200);
const macOf = (index: string) => index.split(".").slice(-6).map((n) => Number(n).toString(16).padStart(2, "0")).join(":").toUpperCase();
/** Ethernet sockets, bundles of them, and radios. */
const TYPES = new Set([6, 62, 69, 71, 117, 161]);
const IF = "1.3.6.1.2.1.2.2.1.", IFX = "1.3.6.1.2.1.31.1.1.1.", LLDP = "1.0.8802.1.1.2.1.", ENTITY = "1.3.6.1.2.1.47.1.1.1.1.", POE = "1.3.6.1.2.1.105.1.3.1.1.";
const kindOf = (cap: unknown): EquipmentKind | null => { const c = Buffer.isBuffer(cap) ? cap[0] ?? 0 : 0; return c & 0x10 ? "ap" : c & 0x20 ? "switch" : c & 0x08 ? "router" : null; };

async function readNow(s: Snmp, now: number, before?: Reading): Promise<Reading> {
  const [description, ticks, name, location] = await s.get(["1.3.6.1.2.1.1.1.0", "1.3.6.1.2.1.1.3.0", "1.3.6.1.2.1.1.5.0", "1.3.6.1.2.1.1.6.0"]);
  const w = (oid: string) => s.walk(oid);
  // One after another: a small switch answers slowly and drops a burst.
  const types = await w(IF + "3"), descr = await w(IF + "2"), admin = await w(IF + "7"), oper = await w(IF + "8"), inErr = await w(IF + "14"), outErr = await w(IF + "20");
  const names = await w(IFX + "1"), labels = await w(IFX + "18"), speed = await w(IFX + "15"), inBytes = await w(IFX + "6"), outBytes = await w(IFX + "10"), duplex = await w("1.3.6.1.2.1.10.7.2.1.19");
  const budget = await w(POE + "2"), used = await w(POE + "4"), uptime = Math.floor(num(ticks) / 100), ports = new Map<number, Port>();
  const same = before && uptime >= before.uptime;
  for (const [i, type] of types) {
    if (!TYPES.has(num(type))) continue;
    const index = Number(i), old = before?.ports.get(index), up = num(oper.get(i)) === 1;
    const count = { at: now, in: num(inBytes.get(i)), out: num(outBytes.get(i)), errors: num(inErr.get(i)) + num(outErr.get(i)) }, seconds = old ? (now - old.count.at) / 1000 : 0;
    // A counter that went down was reset, so it says nothing about the time between.
    const rate = (k: "in" | "out" | "errors", per: number) => (same && old && seconds > 0 && count[k] >= old.count[k] ? ((count[k] - old.count[k]) / seconds) * per : null);
    // Read again within seconds, the reply times alone would decide the speed. The last one still stands.
    const soon = same && old && now - old.count.at < LEAST, round = (v: number | null) => v && Math.round(v * 100) / 100;
    const inMbps = soon ? old.inMbps : round(rate("in", 8 / 1e6)), outMbps = soon ? old.outMbps : round(rate("out", 8 / 1e6)), errors = soon ? old.errors : rate("errors", 60);
    ports.set(index, { index, name: text(names.get(i)) || text(descr.get(i)) || "Port " + i, label: text(labels.get(i)), enabled: num(admin.get(i)) !== 2, up, mbps: num(speed.get(i)), half: up && num(duplex.get(i)) === 2,
      inMbps, outMbps, errors: errors && Math.round(errors), count: soon ? old.count : count, neighbour: null, devices: 0,
      history: up || old?.history.length ? [...(old?.history ?? []), ...(soon || inMbps === null || outMbps === null ? [] : [[now, inMbps, outMbps] as [number, number, number]])].slice(-HISTORY) : [] });
  }
  return { at: now, name: text(name), description: text(description), location: text(location), uptime, ports, power: [...budget].filter(([, v]) => num(v) > 0).map(([i, v]) => ({ unit: Number(i), budget: num(v), used: num(used.get(i)) })) };
}

async function readSlow(s: Snmp, now: number, ports: Map<number, Port>): Promise<Slow> {
  const bridge = new Map([...(await s.walk("1.3.6.1.2.1.17.1.4.1.2"))].map(([p, v]) => [Number(p), num(v)]));
  let table = await s.walk("1.3.6.1.2.1.17.7.1.2.2.1.2", 20_000);
  if (!table.size) table = await s.walk("1.3.6.1.2.1.17.4.3.1.2", 20_000);
  const macs = new Map<string, number>();
  for (const [index, p] of table) { const at = num(p); if (at) macs.set(macOf(index), bridge.get(at) ?? at); }
  const ids = await s.walk(LLDP + "3.7.1.3"), descr = await s.walk(LLDP + "3.7.1.4"), names = await s.walk(LLDP + "4.1.1.9"), caps = await s.walk(LLDP + "4.1.1.12"), addresses = await s.walk(LLDP + "4.2.1.3");
  const byName = new Map([...ports.values()].flatMap((p) => [[p.name, p.index], ...(p.label ? [[p.label, p.index]] : [])] as [string, number][]));
  const neighbours = [...names].map(([index, name]): Neighbour => {
    const [time, local, remote] = index.split("."), at = `${time}.${local}.${remote}`, managed = [...addresses.keys()].find((k) => k.startsWith(at + ".1.4."));
    return { port: byName.get(text(ids.get(local))) ?? byName.get(text(descr.get(local))) ?? bridge.get(Number(local)) ?? Number(local), name: text(name), address: managed?.slice(at.length + 5) ?? null, kind: kindOf(caps.get(index)) };
  });
  const first = (m: Map<string, unknown>) => [...m.values()].map(text).find(Boolean) ?? "";
  return { at: now, macs, bridge: new Map([...bridge].map(([p, i]) => [i, p])), vlans: await readVlans(s, bridge), neighbours, model: first(await s.walk(ENTITY + "13")), serial: first(await s.walk(ENTITY + "11")), software: first(await s.walk(ENTITY + "10")) };
}

/** What staff should look at, in the words they would use. */
function issuesOf(live: Live): Issue[] {
  const r = live.reading, found: Issue[] = [];
  if (!r) return found;
  const uplink = (i: number) => live.slow?.neighbours.some((n) => n.port === i && n.kind) ?? false;
  for (const p of r.ports.values()) {
    const called = p.name + (p.label ? ` (${p.label})` : ""), was = live.uplinks.get(p.index);
    if (!p.up && p.enabled && was) found.push({ id: "uplink:" + p.index, level: "critical", text: `${called} lost its link to ${was.name}. Check the cable and the equipment at the other end.` });
    if (!p.up) continue;
    if (p.half) found.push({ id: "duplex:" + p.index, level: "warning", text: `${called} runs at half duplex, which slows everything behind it. Set both ends to automatic, or replace the cable.` });
    if (p.mbps && p.mbps <= 100 && uplink(p.index)) found.push({ id: "slow:" + p.index, level: "warning", text: `${called} links to other equipment at only ${p.mbps} Mbps. A damaged cable often causes this.` });
    if ((p.errors ?? 0) >= 10) found.push({ id: "errors:" + p.index, level: "warning", text: `${called} has ${p.errors!.toLocaleString("en")} faulty packets a minute. Replace the cable, then try another socket.` });
    if (p.mbps && Math.max(p.inMbps ?? 0, p.outMbps ?? 0) >= p.mbps * 0.9) found.push({ id: "full:" + p.index, level: "warning", text: `${called} is full. It carries ${Math.round(Math.max(p.inMbps ?? 0, p.outMbps ?? 0))} of ${p.mbps} Mbps.` });
  }
  for (const p of r.power) if (p.used >= p.budget * 0.9) found.push({ id: "power:" + p.unit, level: "warning", text: `${p.used} of ${p.budget} W of power for access points and phones is in use. The next one plugged in may not start.` });
  return found;
}

export class Equipment {
  private data: Saved = { items: [], days: {}, events: [], sockets: {}, restarted: {}, cut: [], closed: [], resting: [], added: [] };
  private restarting = false;
  private told = 0;
  private live = new Map<string, Live>();
  private timer?: NodeJS.Timeout;
  private busy?: Promise<void>;
  private writing: Promise<unknown> = Promise.resolve();
  private readonly open: (to: SnmpTarget) => Snmp;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<unknown>;
  constructor(private readonly file: string, private readonly deps: EquipmentDeps) { this.open = deps.open ?? ((to) => openSnmp(to)); this.now = deps.now ?? Date.now; this.wait = deps.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms))); }

  async load() {
    const { items = [], days = {}, events = [], sockets = {}, restarted = {}, cut = [], closed = [], resting = [], added = [] } = (await kept(this.file, (t) => JSON.parse(t) as Partial<Saved>)) ?? {};
    this.data = { items, days, events, sockets, restarted, cut, closed, resting, added };
    this.told = this.now();
  }
  /** It holds passwords, so only the service itself may read it. */
  save(): Promise<unknown> {
    return (this.writing = this.writing.catch(() => undefined).then(async () => {
      await keep(this.file, JSON.stringify(this.data));
    }));
  }
  start() { let turn = 0; const run = () => { this.busy ??= this.poll().then(() => (++turn % 10 ? undefined : this.save())).then(() => undefined, () => undefined).finally(() => { this.busy = undefined; }); }; run(); this.timer = setInterval(run, EVERY); this.timer.unref(); }
  async stop() { clearInterval(this.timer); await this.busy; if (this.data.items.length) await this.save(); }

  private of(id: string): Live { let l = this.live.get(id); if (!l) this.live.set(id, (l = { misses: 0, status: "unknown", since: this.now(), uplinks: new Map() })); return l; }
  private log(item: Item, kind: Happened["kind"], minutes?: number) { this.data.events = [{ id: randomUUID(), at: this.now(), kind, equipment: item.id, name: item.name, type: item.kind, ...(minutes === undefined ? {} : { minutes }) }, ...this.data.events].slice(0, MAX_EVENTS); }

  /** A password must never be sent to a guest's device, or off the property. */
  private async safe(address: string) {
    if (!isPrivate(address + "/32")) throw new EquipmentError("Use the equipment's private address on a hotel network.");
    const guests = await this.deps.guestNetworks();
    if (!guests) throw new EquipmentError("The guest networks can't be read right now, so no password is sent. Try again in a minute.");
    if (guests.some((g) => inside(address, g))) throw new EquipmentError("That address is on a guest network. Equipment belongs on a hotel network.");
  }

  private async check(item: Item, slow = false) {
    const l = this.of(item.id), now = this.now();
    let session: Snmp | undefined;
    try {
      await this.safe(item.address);
      session = this.open(item);
      const before = l.reading, reading = await readNow(session, now, before);
      if (before && reading.uptime < before.uptime && before.uptime < 42_900_000) this.log(item, "restarted");
      if (slow || !l.slow || now - l.slow.at >= SLOW || l.slow.at > now) l.slow = await readSlow(session, now, reading.ports);
      for (const n of l.slow.neighbours) { const p = reading.ports.get(n.port); if (p) { p.neighbour = n.name || n.address || "Unnamed"; if (n.kind && p.up) l.uplinks.set(n.port, { name: p.neighbour, at: now }); } }
      for (const [port, was] of l.uplinks) if (now - was.at > DAY) l.uplinks.delete(port);
      for (const port of l.slow.macs.values()) { const p = reading.ports.get(port); if (p) p.devices++; }
      if (l.status === "offline") this.log(item, "up", Math.round((now - l.since) / 60_000));
      if (l.status !== "online") l.since = now;
      Object.assign(l, { reading, misses: 0, status: "online", lastSeen: now, problem: undefined });
    } catch (error) {
      l.misses++;
      l.problem = error instanceof EquipmentError ? error.message : error instanceof SnmpRefused ? "It answered but refused the sign-in. Check the user name, both passwords and their types."
        : "No answer. Check the address, that SNMP is on, and that it accepts this gateway." + (item.version === "2c" ? " A wrong community name also gives no answer." : "");
      if (l.misses >= MISSES && l.status === "online") { l.status = "offline"; l.since = now; l.last = l.reading; l.reading = undefined; this.log(item, "down"); }
    } finally { session?.close(); }
    const today = dayOf(new Date(now)), days = (this.data.days[item.id] ??= {}), d = (days[today] ??= [0, 0]);
    d[0]++; if (!l.misses) d[1]++;
    for (const old of Object.keys(days).sort().slice(0, -KEEP_DAYS)) delete days[old];
  }
  async poll() {
    if (!this.restarting) await this.powerBack();
    await mapLimit(this.data.items, 8, (item) => this.check(item));
    if (this.data.resting.length && this.now() - this.told > SILENCE) await this.wake([]);
    const now = this.now(), { sockets, restarted } = this.data, on = (i: string) => this.of(i).status === "online";
    for (const { from, n, to } of this.heard()) if (to?.kind === "ap" && on(from.id) && on(to.id)) sockets[to.id] = { on: from.id, port: n.port, at: now };
    for (const mac of this.deps.macs?.() ?? []) { const at = this.closest(mac); if (at && on(at.item.id) && !at.p.neighbour) sockets[mac.toUpperCase()] = { on: at.item.id, port: at.p.index, at: now }; }
    for (const [k, s] of Object.entries(sockets)) if (now - s.at > 30 * DAY || !this.find(s.on)) delete sockets[k];
    for (const [k, r] of Object.entries(restarted)) if (now - r.at > RESTART) delete restarted[k];
  }
  /** Power this service took must come back, also when it was stopped in between. */
  private async powerBack() {
    for (const c of [...this.data.cut]) {
      const item = this.find(c.on);
      let s: Snmp | undefined;
      try { if (item) { await this.safe(item.address); s = this.open(item); await powerOn(s, c.power, this.wait, 1); } this.data.cut = this.data.cut.filter((x) => x !== c); await this.save(); } catch { /* the next round tries again, and the fault is on the page */ } finally { s?.close(); }
    }
  }

  /** Restarts an access point or a hotel device by taking its socket's power away for five seconds. `careful` is for automatic use. */
  async restart(what: { id: string } | { mac: string }, careful: boolean) {
    const no = (text: string): never => { throw new EquipmentError(text); }, now = this.now(), key = "id" in what ? what.id : what.mac.toUpperCase();
    const ap = "id" in what ? this.find(what.id) : undefined;
    if ("id" in what && !ap) return undefined;
    if (ap && ap.kind !== "ap") no("Only an access point can be restarted this way.");
    const at = this.data.sockets[key] ?? no("It isn’t known which socket this is plugged into."), item = this.find(at.on) ?? no("It isn’t known which socket this is plugged into."), live = this.of(item.id);
    if (item.version !== "3" || !item.restarts) no(`${item.name} may not switch power. Allow it under Change, on that switch.`);
    const p = (live.status === "online" ? live.reading?.ports.get(at.port) : undefined) ?? no(`${item.name} doesn’t answer, so nothing was switched.`);
    const beside = [...(live.slow?.macs ?? [])].filter(([m, i]) => i === p.index && m !== key), near = live.slow?.neighbours.find((n) => n.port === p.index && (n.kind || n.name));
    // Behind an access point are its guests. Behind a TV there is nothing.
    if (near ? !ap || this.match(near)?.id !== ap.id : !ap && beside.length) no("Something else is plugged into that socket now.");
    if (careful && ap && p.up && Math.max(p.inMbps ?? 0, p.outMbps ?? 0) > BUSY) no("Not restarted, because it still carries traffic.");
    const last = this.data.restarted[key];
    if (last && now - last.at < (careful ? RESTART : 5 * 60_000)) no(careful ? "Not restarted again. It was tried in the last six hours." : "It was restarted a moment ago. Give it a few minutes.");
    // Many at once point at the switch or the hotel's power, and this would make that worse.
    if (careful && Object.values(this.data.restarted).filter((r) => r.on === item.id && now - r.at < 3_600_000).length >= 3) no(`Not restarted. Three were restarted on ${item.name} in the last hour, so look at the switch itself.`);
    if (this.restarting) no("Another one is being restarted. Try again in a minute.");
    this.restarting = true;
    let s: Snmp | undefined;
    const cut = { on: item.id, power: "", name: p.name };
    try {
      await this.safe(item.address); s = this.open(item);
      cut.power = await findPower(s, p.name, [...live.reading!.ports.values()].map((x) => x.name));
      // Written down before the power goes, so a stop in between neither forgets it nor repeats it.
      this.data.restarted[key] = { at: now, on: item.id }; this.data.cut.push(cut); await this.save();
      const right = await cycle(s, cut.power, p.index, p.up, this.wait);
      this.data.cut = this.data.cut.filter((c) => c !== cut);
      if (!right) { Object.assign(item, { restarts: false }); no(`${p.name} did not lose its link, so this switch numbers its power in another way. The power is on again, and ${item.name} is no longer used for this.`); }
      return { ok: true, message: `Power to ${item.name}, socket ${p.name}, was off for 5 seconds and is on again. It needs a few minutes to start.` };
    } catch (error) {
      if (!(error instanceof StillOff)) this.data.cut = this.data.cut.filter((c) => c !== cut);
      if (error instanceof PowerError) no(error.message);
      if (!(error instanceof EquipmentError)) no(`${item.name} doesn’t answer, so nothing was switched.`);
      throw error;
    } finally { this.restarting = false; s?.close(); await this.save(); }
  }

  /** Switches off the one socket a stranger's router is plugged into, so it no longer answers other rooms. `careful` is for automatic use. */
  async close({ mac, careful }: { mac: string; careful: boolean }) {
    const no = (text: string): never => { throw new EquipmentError(text); }, key = mac.toUpperCase(), own = new Set((this.deps.macs?.() ?? []).map((m) => m.toUpperCase()));
    if (own.has(key)) no("This is one of the hotel’s own devices.");
    // The list of devices can be five minutes old, and a router may have moved since.
    const first = this.closest(key); if (first) await this.check(first.item, true);
    const at = this.closest(key) ?? no("It isn’t known which socket this is plugged into."), { item, p } = at, live = this.of(item.id), now = this.now();
    if (item.version !== "3" || !item.closes) no(`${item.name} may not switch sockets off. Allow it under Change, on that switch.`);
    if (live.status !== "online" || live.misses) no(`${item.name} doesn’t answer, so nothing was switched.`);
    const near = live.slow?.neighbours.find((n) => n.port === p.index), beside = [...(live.slow?.macs ?? [])].filter(([m, i]) => i === p.index && m !== key).map(([m]) => m);
    // Many routers say what they are. That is the stranger itself, unless it is on our list.
    const itself = near && !this.match(near) && (!near.kind || near.kind === "router");
    if (!itself && (near || live.uplinks.has(p.index))) no(`It is behind ${near?.name || live.uplinks.get(p.index)?.name || "other equipment"}, so switching off the socket would take others away too.`);
    if (beside.some((m) => own.has(m)) || Object.values(this.data.sockets).some((s) => s.on === item.id && s.port === p.index)) no("One of the hotel’s own devices uses the same socket.");
    if (careful && beside.length > 5) no(`${beside.length} other devices use the same socket, so a person has to decide.`);
    if (careful && this.data.closed.filter((c) => c.on === item.id && now - c.at < 3_600_000).length >= 3) no(`Not switched off. Three were switched off on ${item.name} in the last hour, so look at the network itself.`);
    // Written down first, so a stop in between can't leave a dead socket nobody knows of.
    const closed: Closed = { mac: key, on: item.id, port: p.index, name: p.name, label: p.label, at: now };
    // The same router on another socket is a second entry, so the first socket is not forgotten.
    this.data.closed = [...this.data.closed.filter((c) => c.on !== item.id || c.port !== p.index), closed]; await this.save();
    try { await this.socket(item, p.index, false); }
    catch (error) { if (!(error instanceof Unsure)) this.data.closed = this.data.closed.filter((c) => c !== closed); await this.save(); throw error; }
    return { ok: true, equipment: item.id, name: item.name, port: p.name, label: p.label, message: `Socket ${p.name} on ${item.name} is switched off.` };
  }
  async reopen(mac: string) {
    const all = this.data.closed.filter((x) => x.mac === mac.toUpperCase() && this.find(x.on));
    if (!all.length) throw new EquipmentError("That socket is not switched off.");
    for (const c of all) { await this.socket(this.find(c.on)!, c.port, true); this.data.closed = this.data.closed.filter((x) => x !== c); await this.save(); }
    return { ok: true, message: all.map((c) => `Socket ${c.name} on ${this.find(c.on)!.name} is on again.`).join(" ") };
  }
  /** The sockets the timetable wants off now. All others it switched off come on again. */
  async rest(off: z.infer<typeof restBody>["off"]) {
    this.told = this.now();
    const late = await this.wake(off), sockets: { equipment: string; name: string; off: boolean; why?: string }[] = [];
    for (const s of off) sockets.push({ ...s, ...(await this.sleep(s.equipment, s.name)) });
    return { sockets: [...sockets, ...late] };
  }
  private async sleep(on: string, name: string): Promise<{ off: boolean; why?: string }> {
    const no = (why: string) => ({ off: false, why }), item = this.find(on), known = this.data.resting.find((r) => r.on === on && r.name === name);
    if (!item) return no("That switch is no longer on the list.");
    const l = this.of(on), p = [...(l.reading?.ports.values() ?? [])].find((x) => x.name === name);
    if (l.status !== "online" || l.misses) return { off: !!known, why: `${item.name} doesn’t answer.` };
    if (!p) return no(`${item.name} has no socket with that name any more.`);
    if (known) return p.enabled ? no("Someone switched it on at the switch, so it stays on this time.") : { off: true };
    if (item.version !== "3") return no(`${item.name} needs SNMP version 3 for this, because an order must be encrypted.`);
    if (!p.enabled) return { off: true, why: "It was already off, so it stays off afterwards." };
    if (!l.slow) return no("What is plugged in there isn’t known yet.");
    const macs = [...l.slow.macs].filter(([, i]) => i === p.index).map(([m]) => m), near = l.slow.neighbours.find((n) => n.port === p.index), has = (list?: string[]) => macs.some((m) => list?.some((o) => o.toUpperCase() === m));
    if (has(this.deps.self?.())) return no("It leads to this device.");
    if (near || l.uplinks.has(p.index)) return no(`It leads to ${near?.name || l.uplinks.get(p.index)?.name || "other equipment"}.`);
    if (has(this.deps.macs?.()) || Object.values(this.data.sockets).some((s) => s.on === on && s.port === p.index)) return no("One of the hotel’s own TVs, Chromecasts or access points uses it.");
    if (macs.length > 5) return no(`${macs.length} devices use it, so it probably leads to another switch.`);
    // Written down first, so a stop in between can't leave it off for good.
    const r: Resting = { on, name, port: p.index, at: this.now() };
    this.data.resting.push(r); await this.save();
    try { await this.socket(item, p.index, false); p.enabled = false; return { off: true }; }
    catch (error) { if (!(error instanceof Unsure)) this.data.resting = this.data.resting.filter((x) => x !== r); await this.save(); return no((error as Error).message); }
  }
  /** Switches on what is no longer listed, and names what it could not. */
  private async wake(keep: { equipment: string; name: string }[]) {
    const late: { equipment: string; name: string; off: boolean; why?: string }[] = [];
    for (const r of [...this.data.resting]) {
      if (keep.some((k) => k.equipment === r.on && k.name === r.name)) continue;
      const item = this.find(r.on), l = this.of(r.on), p = [...(l.reading?.ports.values() ?? [])].find((x) => x.name === r.name);
      if (item && !this.data.closed.some((c) => c.on === r.on && c.name === r.name)) {
        try {
          if (l.status === "offline") throw new EquipmentError(`${item.name} doesn’t answer. It is tried again every minute.`);
          await this.socket(item, p?.index ?? r.port, true); if (p) p.enabled = true;
        } catch (error) { late.push({ equipment: r.on, name: r.name, off: true, why: (error as Error).message }); continue; }
      }
      this.data.resting = this.data.resting.filter((x) => x !== r); await this.save();
    }
    return late;
  }
  private async socket(item: Item, port: number, on: boolean) {
    let s: Snmp | undefined, sent = false;
    try {
      await this.safe(item.address); s = this.open(item);
      const oid = IF + "7." + port, want = on ? 1 : 2;
      sent = true; await s.set(oid, want);
      if (num((await s.get([oid]))[0]) !== want) throw new EquipmentError(`${item.name} took the order, but the socket stayed ${on ? "off" : "on"}.`);
    } catch (error) {
      if (error instanceof EquipmentError) throw error;
      if (error instanceof SnmpRefused) throw new EquipmentError(`${item.name} refused, because its SNMP user may only read. Let that user write ifAdminStatus.`);
      throw sent && !on ? new Unsure(`${item.name} doesn’t answer, so it isn’t known whether the socket is off. Look at the switch.`) : new EquipmentError(`${item.name} doesn’t answer, so nothing was switched.`);
    } finally { s?.close(); }
  }

  /** Where one of this device's networks should be on a socket and isn't. Only from switches that were read a moment ago. */
  carries(networks: GatewayNetwork[]) {
    const all = this.data.items.filter((i) => i.kind !== "ap").map((item) => { const l = this.of(item.id); return { item, reading: l.status === "online" && !l.misses ? l.reading : undefined, slow: l.slow }; });
    const read = all.flatMap(({ item, reading, slow }) => (reading && slow?.vlans ? [{ item, ports: reading.ports, slow, vlans: slow.vlans }] : [])), unread = all.filter((a) => a.item.kind === "switch" && !read.some((r) => r.item === a.item)).map((a) => a.item.name);
    type Read = (typeof read)[number];
    const has = (r: Read, port: number, vlan: number) => !!r.vlans.get(vlan)?.has(port), next = (r: Read, port: number) => r.slow.neighbours.filter((n) => n.port === port && n.kind).map((n) => ({ n, item: this.match(n) }))[0];
    const say = (kind: Missing["kind"], r: Read, port: number, n: GatewayNetwork, others: number, point?: string): Missing => { const p = r.ports.get(port); return { id: `${r.item.id}/${port}/${n.vlan}`, kind, equipment: r.item.id, name: r.item.name, port: p?.name ?? String(port), label: p?.label ?? "", vlan: n.vlan, network: n.name, guest: n.guest, others, ...(point && { point }), able: r.vlans.has(n.vlan) && r.slow.bridge.has(port), allowed: r.item.version === "3" && !!r.item.networks }; };
    const points = read.flatMap((r) => [...r.ports.values()].flatMap((p) => { const at = p.up && r.slow.bridge.has(p.index) ? next(r, p.index) : undefined; return at && (at.item?.kind ?? at.n.kind) === "ap" ? [{ r, p, name: at.item?.name ?? at.n.name }] : []; }));
    const found = networks.flatMap((n): Missing[] => {
      const own = this.deps.own?.(n.vlan)?.toUpperCase(), out: Missing[] = [];
      const way = (r: Read) => { const port = own ? r.slow.macs.get(own) : undefined; return port !== undefined && r.slow.bridge.has(port) ? port : undefined; };
      for (const r of read) {
        const up = way(r); if (up === undefined) continue;
        // A trunk that carries everything proves nothing. Only sockets with a device of their own show that the network is wanted here.
        const used = [...r.ports.values()].filter((p) => p.up && p.index !== up && has(r, p.index, n.vlan) && !["switch", "router"].includes(next(r, p.index)?.n.kind ?? "")).length;
        if (!used) continue;
        if (!has(r, up, n.vlan)) out.push(say("uplink", r, up, n, used));
        const above = next(r, up)?.item, far = above && read.find((x) => x.item === above), end = far?.slow.neighbours.find((x) => this.match(x) === r.item)?.port;
        if (far && end !== undefined && far.slow.bridge.has(end) && !has(far, end, n.vlan)) out.push(say("link", far, end, n, used));
      }
      const having = points.filter((a) => has(a.r, a.p.index, n.vlan)).length;
      if (having >= 2 && having * 3 >= points.length * 2) for (const a of points) if (!has(a.r, a.p.index, n.vlan)) out.push(say("point", a.r, a.p.index, n, having, a.name));
      if (read.length && !unread.length && !read.some((r) => r.vlans.get(n.vlan)?.size)) { const first = read.find((r) => { const up = way(r); return up !== undefined && !next(r, up)?.item; }); if (first) out.push(say("nowhere", first, way(first)!, n, 0)); }
      return out;
    });
    return { found, read: read.length, unread, points: points.length, networks: networks.map((n) => ({ ...n, switches: read.filter((r) => r.vlans.get(n.vlan)?.size).length, points: points.filter((a) => has(a.r, a.p.index, n.vlan)).length })) };
  }
  /** Adds a missing network to the one socket that lacks it. `careful` is for automatic use. */
  async carry({ networks, id, careful }: { networks: GatewayNetwork[]; id: string; careful: boolean }) {
    const no = (text: string): never => { throw new EquipmentError(text); }, on = this.find(id.split("/")[0]) ?? no("That switch is no longer on the list.");
    if (on.version !== "3" || !on.networks) no(`${on.name} may not add networks to its sockets. Allow it under Change, on that switch.`);
    // What was missing five minutes ago may have been put right by hand since.
    await this.check(on, true);
    const m = this.carries(networks).found.find((f) => f.id === id) ?? no(this.of(on.id).misses ? `${on.name} doesn’t answer, so nothing was changed.` : "That network is no longer missing there."), port = Number(id.split("/")[1]), now = this.now();
    if (!m.able) no(`${on.name} doesn’t know VLAN ${m.vlan} yet. Create it on the switch first.`);
    // A socket that says it is an access point could be anyone's. A guest network is all they could get from it.
    if (careful && !m.guest) no(`${m.network} is not a guest network, so a person has to decide.`);
    if (careful && this.data.added.filter((a) => a.on === on.id && now - a.at < 3_600_000).length >= 5) no(`Not added. Five were added on ${on.name} in the last hour, so look at the switch itself.`);
    const added: Added = { id, on: on.id, port, name: m.port, vlan: m.vlan, at: now };
    this.data.added = [...this.data.added.filter((a) => a.id !== id), added].slice(-500); await this.save();
    try { await this.membership(on, port, m.vlan, true); } catch (error) { if (!(error instanceof Unsure)) this.data.added = this.data.added.filter((a) => a !== added); await this.save(); throw error; }
    await this.check(on, true);
    return { ok: true, message: `${m.network} (VLAN ${m.vlan}) now reaches socket ${m.port} on ${on.name}.` };
  }
  async uncarry({ id }: { id: string }) {
    const a = this.data.added.find((x) => x.id === id), on = a && this.find(a.on);
    if (!a || !on) throw new EquipmentError("That network wasn’t added from here.");
    await this.membership(on, a.port, a.vlan, false);
    this.data.added = this.data.added.filter((x) => x !== a); await this.save(); await this.check(on, true);
    return { ok: true, message: `VLAN ${a.vlan} is off socket ${a.name} on ${on.name} again.` };
  }
  private async membership(item: Item, port: number, vlan: number, on: boolean) {
    let s: Snmp | undefined, sent = false;
    try {
      await this.safe(item.address); s = this.open(item);
      const place = this.of(item.id).slow?.bridge.get(port), [set, forbidden, untagged] = await s.get([SET + vlan, FORBIDDEN + vlan, UNTAGGED + vlan]);
      if (place === undefined || !Buffer.isBuffer(set)) throw new EquipmentError(`${item.name} doesn’t keep VLAN ${vlan} in a list that can be changed from here. Change it on the switch.`);
      if (on && Buffer.isBuffer(forbidden) && holds(forbidden, place)) throw new EquipmentError(`${item.name} forbids VLAN ${vlan} on that socket. Someone set that on purpose, so nothing was changed.`);
      if (on && Buffer.isBuffer(untagged) && holds(untagged, place)) throw new EquipmentError(`${item.name} would send VLAN ${vlan} there without its number. Change it on the switch.`);
      sent = true; await s.set(SET + vlan, withPort(set, place, on));
      const after = (await s.get([SET + vlan]))[0];
      if (!Buffer.isBuffer(after) || holds(after, place) !== on) throw new EquipmentError(`${item.name} took the order, but did not keep it.`);
    } catch (error) {
      if (error instanceof EquipmentError) throw error;
      if (error instanceof SnmpRefused) throw new EquipmentError(`${item.name} refused, because its SNMP user may only read. Let that user write dot1qVlanStaticEgressPorts.`);
      throw sent ? new Unsure(`${item.name} doesn’t answer, so it isn’t known whether the network was changed. Look at the switch.`) : new EquipmentError(`${item.name} doesn’t answer, so nothing was changed.`);
    } finally { s?.close(); }
  }

  private find(id: string) { return this.data.items.find((i) => i.id === id); }
  private summary(item: Item) {
    const l = this.of(item.id), r = l.reading, ports = r && [...r.ports.values()];
    return { id: item.id, name: item.name, kind: item.kind, asBuilt: item.asBuilt, place: item.place ?? "", address: item.address, port: item.port, version: item.version, restarts: item.version === "3" && !!item.restarts, closes: item.version === "3" && !!item.closes, networks: item.version === "3" && !!item.networks, ...(item.version === "3" ? { user: item.user, auth: item.auth, priv: item.priv } : {}),
      status: l.status, since: l.since, lastSeen: l.lastSeen, problem: l.problem, system: r ? { name: r.name, description: r.description, location: r.location, uptime: r.uptime, model: l.slow?.model ?? "", serial: l.slow?.serial ?? "", software: l.slow?.software ?? "" } : null,
      ports: ports ? { total: ports.length, up: ports.filter((p) => p.up).length } : null, power: r?.power ?? [],
      issues: [...this.data.cut.filter((c) => c.on === item.id && !this.restarting).map((c): Issue => ({ id: "cut:" + c.power, level: "critical", text: `Power is still off at ${c.name}. It is tried again every minute. If that doesn’t help, switch it on at the switch.` })), ...issuesOf(l)] };
  }
  private ports(id: string) { const l = this.live.get(id); return (l?.reading ?? l?.last)?.ports; }
  private match(n: Neighbour) { return this.data.items.find((i) => i.address === n.address) ?? (n.name ? this.data.items.find((i) => [i.name, this.live.get(i.id)?.reading?.name].some((v) => v?.toLowerCase() === n.name.toLowerCase())) : undefined); }
  private heard() { return this.data.items.flatMap((from) => (this.live.get(from.id)?.slow?.neighbours ?? []).map((n) => ({ from, n, to: this.match(n), port: this.ports(from.id)?.get(n.port)?.name ?? "", now: this.live.get(from.id)?.reading?.ports.get(n.port) }))); }

  view() {
    const heard = this.heard(), seen = new Set<string>();
    return { items: this.data.items.map((i) => this.summary(i)), closed: this.data.closed.map(({ on, port: _port, name, ...c }) => ({ ...c, equipment: on, name: this.find(on)?.name ?? "", port: name })),
      // Traffic both ways. Left out until it was measured, and when the switch stopped answering.
      links: heard.filter(({ to, n }) => to || n.kind).map(({ from, n, to, port, now }) => ({ from: from.id, port, to: to?.id ?? null, name: to?.name ?? (n.name || n.address || "Unnamed"), kind: to?.kind ?? n.kind,
        ...(now?.up && now.inMbps !== null && now.outMbps !== null && { mbps: Math.round((now.inMbps + now.outMbps) * 10) / 10 }) })),
      suggested: heard.flatMap(({ from, n, to, port }) => { if (to || !n.kind || !n.address || !isPrivate(n.address + "/32") || seen.has(n.address)) return []; seen.add(n.address); return [{ address: n.address, name: n.name || n.address, kind: n.kind, from: from.id, on: from.name, port }]; }) };
  }
  detail(id: string) {
    const item = this.find(id), vlans = this.of(id).slow?.vlans;
    return item && { ...this.summary(item), list: [...(this.of(id).reading?.ports.values() ?? [])].sort((a, b) => a.index - b.index).map(({ count: _count, ...p }) => ({ ...p, ...(this.data.resting.some((r) => r.on === id && r.name === p.name) && { resting: true }), networks: vlans ? [...vlans].filter(([, on]) => on.has(p.index)).map(([v]) => v).sort((a, b) => a - b) : null })) };
  }
  events() { return this.data.events; }
  /** Per piece of equipment: each day, how many checks there were and how many it answered. */
  days(n: number) { const from = dayOf(new Date(this.now() - (n - 1) * DAY)); return Object.fromEntries(this.data.items.map((i) => [i.id, Object.entries(this.data.days[i.id] ?? {}).filter(([d]) => d >= from).sort().map(([d, v]) => [d, ...v] as [string, number, number])])); }
  health() { const all = this.data.items.map((i) => this.of(i.id)); return { total: all.length, offline: all.filter((l) => l.status === "offline").length, faults: all.filter((l) => l.status === "online" && issuesOf(l).length).length, unknown: all.filter((l) => l.status === "unknown").length }; }

  /** The socket a device is plugged into. Every switch on the way knows it, so the one with the fewest others behind the same socket is the nearest. */
  private closest(mac: string) {
    return this.data.items.flatMap((item) => { const p = this.ports(item.id)?.get(this.live.get(item.id)?.slow?.macs.get(mac.toUpperCase()) ?? -1); return p ? [{ item, p }] : []; }).sort((a, b) => a.p.devices - b.p.devices)[0];
  }
  nearest(mac: string) {
    const best = this.closest(mac);
    return best && { equipment: best.item.id, name: best.item.name, port: best.p.name, label: best.p.label, devices: best.p.devices, live: !!this.live.get(best.item.id)?.reading, ...(best.p.neighbour ? { through: best.p.neighbour } : {}) };
  }
  where(macs: string[]) {
    const out: Record<string, { equipment: string; name: string; port: string; label: string; through?: string }> = {};
    for (const mac of macs) {
      const at = this.nearest(mac);
      if (at) { const { devices: _devices, live: _live, ...place } = at; out[mac.toUpperCase()] = place; }
    }
    return out;
  }

  async add(body: z.infer<typeof equipmentBody>) {
    if (this.data.items.length >= MAX_ITEMS) throw new EquipmentError(`At most ${MAX_ITEMS} can be watched.`);
    if (this.data.items.some((i) => i.address === body.address)) throw new EquipmentError("That address is already on the list.", true);
    await this.safe(body.address);
    const item = { ...body, id: randomUUID() } as Item;
    this.data.items.push(item);
    await this.check(item, true); await this.save();
    return this.summary(item);
  }
  /** Adds equipment another switch named, with that switch's sign-in. */
  async accept(address: string) {
    const s = this.view().suggested.find((v) => v.address === address), from = s && this.find(s.from);
    if (!s || !from) throw new EquipmentError("That one is no longer on the list of equipment found.");
    // Only staff decide which switch may cut power.
    const { id: _id, place: _place, asBuilt: _docs, restarts: _restarts, closes: _closes, networks: _networks, ...signIn } = { restarts: false, closes: false, networks: false, ...from };
    return this.add({ ...signIn, name: s.name.slice(0, 80), kind: s.kind, address } as z.infer<typeof equipmentBody>);
  }
  async change(id: string, body: z.infer<typeof equipmentChange>) {
    const item = this.find(id);
    if (!item) return undefined;
    // A new address could be anyone's, so it never gets a password staff did not type for it.
    const { id: _id, ...old } = item, moved = body.address !== undefined && body.address !== item.address, version = body.version ?? item.version;
    if (moved && !(version === "3" ? body.authKey && body.privKey : body.community)) throw new EquipmentError("Enter the SNMP passwords again when the address changes.");
    if (moved && this.data.items.some((i) => i.address === body.address)) throw new EquipmentError("That address is already on the list.", true);
    const all = { ...old, ...body } as Record<string, unknown>;
    for (const k of version === "3" ? ["community"] : ["user", "auth", "authKey", "priv", "privKey", ...(body.restarts ? [] : ["restarts"]), ...(body.closes ? [] : ["closes"]), ...(body.networks ? [] : ["networks"])]) delete all[k];
    if (moved) for (const k of ["restarts", "closes", "networks"] as const) if (!body[k]) delete all[k];
    const parsed = equipmentBody.safeParse(all);
    if (!parsed.success) throw new EquipmentError(parsed.error.issues[0].message);
    await this.safe(parsed.data.address);
    const next = { ...parsed.data, id } as Item;
    this.data.items = this.data.items.map((i) => (i.id === id ? next : i));
    if (moved) this.live.delete(id);
    await this.check(next, true); await this.save();
    return this.summary(next);
  }
  async recheck(id: string) { const item = this.find(id); if (!item) return undefined; await this.check(item, true); return this.detail(id); }
  async remove(id: string) {
    if (!this.find(id)) return false;
    if (this.data.cut.some((c) => c.on === id)) await this.powerBack();
    // A switch that is gone can't be told any more, and must still come off the list.
    for (const c of this.data.closed.filter((x) => x.on === id)) await this.reopen(c.mac).catch(() => undefined);
    await this.wake(this.data.resting.filter((r) => r.on !== id).map((r) => ({ equipment: r.on, name: r.name })));
    this.data.resting = this.data.resting.filter((r) => r.on !== id); this.data.closed = this.data.closed.filter((c) => c.on !== id); this.data.added = this.data.added.filter((a) => a.on !== id);
    this.data.items = this.data.items.filter((i) => i.id !== id); delete this.data.days[id]; this.live.delete(id);
    await this.save();
    return true;
  }
}
