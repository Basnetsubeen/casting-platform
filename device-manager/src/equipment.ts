import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { dayOf } from "./cast-live.js";
import { mapLimit } from "./net.js";
import { inside, isPrivate } from "./setup.js";
import { openSnmp, SnmpRefused, type Snmp, type SnmpTarget } from "./snmp.js";

/**
 * Switches, access points and other network equipment, read over SNMP.
 * It only ever reads: nothing here can change a setting on any of them.
 */
export const EQUIPMENT_KINDS = ["switch", "ap", "controller", "router", "other"] as const;
export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number];

const ip = z.string().trim().regex(/^(\d{1,3}\.){3}\d{1,3}$/, "Enter an address like 10.10.10.2").refine((v) => v.split(".").every((n) => Number(n) <= 255), "Enter an address like 10.10.10.2");
const key = z.string().min(8, "SNMP passwords have at least 8 characters").max(128);
const about = { name: z.string().trim().min(1, "Give it a name").max(80), kind: z.enum(EQUIPMENT_KINDS), place: z.string().trim().max(80).optional(), address: ip, port: z.number().int().min(1).max(65535).optional() };
const v3 = { version: z.literal("3"), user: z.string().trim().min(1, "Enter the user name").max(64), auth: z.enum(["sha", "sha256", "sha512"]), authKey: key, priv: z.enum(["aes", "aes256b", "aes256r"]), privKey: key };
const v2 = { version: z.literal("2c"), community: z.string().min(1, "Enter the community name").max(64) };
export const equipmentBody = z.discriminatedUnion("version", [z.strictObject({ ...about, ...v3 }), z.strictObject({ ...about, ...v2 })]);
/** Passwords left out stay as they are. */
export const equipmentChange = z.strictObject({ ...about, version: z.enum(["2c", "3"]), user: v3.user, auth: v3.auth, authKey: key, priv: v3.priv, privKey: key, community: v2.community }).partial();
export const whereQuery = z.object({ mac: z.string().transform((v) => v.split(",")).pipe(z.array(z.string().regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i, "Send MAC addresses like AA:BB:CC:DD:EE:FF")).min(1).max(500)) });

type Item = z.infer<typeof equipmentBody> & { id: string };
type Counters = { at: number; in: number; out: number; errors: number };
type Port = { index: number; name: string; label: string; enabled: boolean; up: boolean; mbps: number; half: boolean; inMbps: number | null; outMbps: number | null; errors: number | null; count: Counters; neighbour: string | null; devices: number; history: [number, number, number][] };
type Neighbour = { port: number; name: string; address: string | null; kind: EquipmentKind | null };
type Issue = { id: string; level: "warning" | "critical"; text: string };
type Reading = { at: number; name: string; description: string; location: string; uptime: number; ports: Map<number, Port>; power: { unit: number; budget: number; used: number }[] };
/** What is only read now and then, because it is large or hardly changes. */
type Slow = { at: number; macs: Map<string, number>; neighbours: Neighbour[]; model: string; serial: string; software: string };
type Live = { reading?: Reading; /** The last one before it stopped, for what was plugged in where. */ last?: Reading; slow?: Slow; misses: number; status: "online" | "offline" | "unknown"; since: number; lastSeen?: number; problem?: string; uplinks: Map<number, { name: string; at: number }> };
type Happened = { id: string; at: number; kind: "down" | "up" | "restarted"; equipment: string; name: string; type: EquipmentKind; minutes?: number };
type Day = [checks: number, answered: number];
type Saved = { items: Item[]; days: Record<string, Record<string, Day>>; events: Happened[] };

export class EquipmentError extends Error { constructor(message: string, readonly taken = false) { super(message); } }
export interface EquipmentDeps { open?: (to: SnmpTarget) => Snmp; guestNetworks(): Promise<string[] | null>; now?: () => number }

const EVERY = 60_000, SLOW = 5 * 60_000, MISSES = 3, LEAST = 10_000, MAX_ITEMS = 500, MAX_EVENTS = 1000, KEEP_DAYS = 400, HISTORY = 60, DAY = 86_400_000;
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
  return { at: now, macs, neighbours, model: first(await s.walk(ENTITY + "13")), serial: first(await s.walk(ENTITY + "11")), software: first(await s.walk(ENTITY + "10")) };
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
  private data: Saved = { items: [], days: {}, events: [] };
  private live = new Map<string, Live>();
  private timer?: NodeJS.Timeout;
  private busy?: Promise<void>;
  private writing: Promise<unknown> = Promise.resolve();
  private readonly open: (to: SnmpTarget) => Snmp;
  private readonly now: () => number;
  constructor(private readonly file: string, private readonly deps: EquipmentDeps) { this.open = deps.open ?? ((to) => openSnmp(to)); this.now = deps.now ?? Date.now; }

  async load() {
    try {
      const { items = [], days = {}, events = [] } = JSON.parse(await fs.readFile(this.file, "utf8")) as Partial<Saved>;
      this.data = { items, days, events };
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  /** It holds passwords, so only the service itself may read it. */
  save(): Promise<unknown> {
    return (this.writing = this.writing.catch(() => undefined).then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file + ".new", JSON.stringify(this.data), { mode: 0o600 });
      await fs.rename(this.file + ".new", this.file);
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
  async poll() { await mapLimit(this.data.items, 8, (item) => this.check(item)); }

  private find(id: string) { return this.data.items.find((i) => i.id === id); }
  private summary(item: Item) {
    const l = this.of(item.id), r = l.reading, ports = r && [...r.ports.values()];
    return { id: item.id, name: item.name, kind: item.kind, place: item.place ?? "", address: item.address, port: item.port, version: item.version, ...(item.version === "3" ? { user: item.user, auth: item.auth, priv: item.priv } : {}),
      status: l.status, since: l.since, lastSeen: l.lastSeen, problem: l.problem, system: r ? { name: r.name, description: r.description, location: r.location, uptime: r.uptime, model: l.slow?.model ?? "", serial: l.slow?.serial ?? "", software: l.slow?.software ?? "" } : null,
      ports: ports ? { total: ports.length, up: ports.filter((p) => p.up).length } : null, power: r?.power ?? [], issues: issuesOf(l) };
  }
  private ports(id: string) { const l = this.live.get(id); return (l?.reading ?? l?.last)?.ports; }
  private match(n: Neighbour) { return this.data.items.find((i) => i.address === n.address) ?? (n.name ? this.data.items.find((i) => [i.name, this.live.get(i.id)?.reading?.name].some((v) => v?.toLowerCase() === n.name.toLowerCase())) : undefined); }
  private heard() { return this.data.items.flatMap((from) => (this.live.get(from.id)?.slow?.neighbours ?? []).map((n) => ({ from, n, to: this.match(n), port: this.ports(from.id)?.get(n.port)?.name ?? "" }))); }

  view() {
    const heard = this.heard(), seen = new Set<string>();
    return { items: this.data.items.map((i) => this.summary(i)),
      links: heard.filter(({ to, n }) => to || n.kind).map(({ from, n, to, port }) => ({ from: from.id, port, to: to?.id ?? null, name: to?.name ?? (n.name || n.address || "Unnamed"), kind: to?.kind ?? n.kind })),
      suggested: heard.flatMap(({ from, n, to, port }) => { if (to || !n.kind || !n.address || !isPrivate(n.address + "/32") || seen.has(n.address)) return []; seen.add(n.address); return [{ address: n.address, name: n.name || n.address, kind: n.kind, from: from.id, on: from.name, port }]; }) };
  }
  detail(id: string) {
    const item = this.find(id);
    return item && { ...this.summary(item), list: [...(this.of(id).reading?.ports.values() ?? [])].sort((a, b) => a.index - b.index).map(({ count: _count, ...p }) => p) };
  }
  events() { return this.data.events; }
  /** Per piece of equipment: each day, how many checks there were and how many it answered. */
  days(n: number) { const from = dayOf(new Date(this.now() - (n - 1) * DAY)); return Object.fromEntries(this.data.items.map((i) => [i.id, Object.entries(this.data.days[i.id] ?? {}).filter(([d]) => d >= from).sort().map(([d, v]) => [d, ...v] as [string, number, number])])); }
  health() { const all = this.data.items.map((i) => this.of(i.id)); return { total: all.length, offline: all.filter((l) => l.status === "offline").length, faults: all.filter((l) => l.status === "online" && issuesOf(l).length).length, unknown: all.filter((l) => l.status === "unknown").length }; }

  /** The socket each device is plugged into. Every switch on the way knows it, so the one with the fewest others behind the same socket is the nearest. */
  where(macs: string[]) {
    const out: Record<string, { equipment: string; name: string; port: string; label: string; through?: string }> = {};
    for (const mac of macs.map((m) => m.toUpperCase())) {
      const best = this.data.items.flatMap((item) => { const p = this.ports(item.id)?.get(this.live.get(item.id)?.slow?.macs.get(mac) ?? -1); return p ? [{ item, p }] : []; }).sort((a, b) => a.p.devices - b.p.devices)[0];
      if (best) out[mac] = { equipment: best.item.id, name: best.item.name, port: best.p.name, label: best.p.label, ...(best.p.neighbour ? { through: best.p.neighbour } : {}) };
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
    const { id: _id, place: _place, ...signIn } = from;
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
    for (const k of version === "3" ? ["community"] : ["user", "auth", "authKey", "priv", "privKey"]) delete all[k];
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
    this.data.items = this.data.items.filter((i) => i.id !== id); delete this.data.days[id]; this.live.delete(id);
    await this.save();
    return true;
  }
}
