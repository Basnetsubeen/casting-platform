import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { z } from "zod";
import type { Identity } from "./identify.js";
import { mapLimit } from "./net.js";
import { DuplicateDeviceError, type Monitor } from "./monitor.js";
import type { DeviceStore } from "./store.js";
import { DEFAULT_BRAND, DEVICE_KINDS, PLATFORMS, normalizeMac, type Arrival, type Device, type Expected, type StoreData } from "./types.js";

export interface Sighting { ip: string; mac?: string; castId?: string }
export interface SetupDeps {
  /** Devices the appliance has recently talked to. */
  sightings(): Promise<Sighting[]>;
  identify(ip: string): Promise<Identity>;
  /** Guest networks, or null when they can't be read. */
  guestNetworks(): Promise<string[] | null>;
  now?: () => number;
}

const RECHECK = 10 * 60_000;
const KEEP = 30 * 86_400_000;
const MAX_ARRIVALS = 500;
const MAX_READS = 40;

const toNumber = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
function span(cidr: string): [number, number] {
  const [ip, bits] = cidr.split("/");
  const size = 2 ** (32 - Number(bits));
  const start = Math.floor(toNumber(ip) / size) * size;
  return [start, start + size - 1];
}
export const inside = (ip: string, cidr: string) => { const [a, b] = span(cidr); const n = toNumber(ip); return n >= a && n <= b; };
const overlap = (x: string, y: string) => { const [a, b] = span(x), [c, d] = span(y); return a <= d && c <= b; };
export const isPrivate = (cidr: string) => ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"].some((p) => { const [a, b] = span(p), [c, d] = span(cidr); return c >= a && d <= b; });

const network = z.string().regex(/^(\d{1,3}\.){3}\d{1,3}\/(1[6-9]|2\d|30)$/, "Use a network such as 10.10.30.0/24")
  .refine((v) => v.split("/")[0].split(".").every((n) => Number(n) <= 255) && isPrivate(v), "Use a private network such as 10.10.30.0/24");
export const networksBody = z.object({ networks: z.array(network).max(32) }).strict();
const room = z.string().trim().min(1, "Enter a room").max(20);
const name = z.string().trim().min(1).max(80).optional();
export const expectedItem = z.object({
  roomNumber: room,
  kind: z.enum(DEVICE_KINDS),
  name,
  mac: z.string().trim().regex(/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i, "Enter a MAC address like AA:BB:CC:DD:EE:FF")
    .transform(normalizeMac).refine((m) => (parseInt(m.slice(0, 2), 16) & 1) === 0 && m !== "00:00:00:00:00:00", "That is not a device's MAC address").optional(),
  serial: z.string().transform((s) => s.replace(/\s+/g, "").toUpperCase()).pipe(z.string().regex(/^[A-Z0-9][A-Z0-9._/-]{3,39}$/, "Enter the serial number from the label")).optional(),
}).strict().refine((v) => v.mac || v.serial, "Enter a serial number or a MAC address");
export const expectedBody = z.object({ items: z.array(z.unknown()).min(1).max(1000) }).strict();
export const assignBody = z.object({ roomNumber: room, kind: z.enum(DEVICE_KINDS), platform: z.enum(PLATFORMS).optional(), name }).strict();
export const ignoreBody = z.object({ ignored: z.boolean() }).strict();

export class SetupError extends Error {}

/** Complete rows of /proc/net/arp. */
export function parseArp(table: string): Sighting[] {
  return table.split("\n").flatMap((line) => {
    const [ip, , flags, mac] = line.trim().split(/\s+/);
    return /^(\d+\.){3}\d+$/.test(ip ?? "") && Number(flags) & 2 && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac ?? "")
      ? [{ ip, mac: normalizeMac(mac) }] : [];
  });
}
export const readArp = async () => parseArp(await readFile("/proc/net/arp", "utf8").catch(() => ""));

/** Guest networks published by network-config-service. A missing file means "unknown" once a path is set. */
export async function readGuestNetworks(file: string | undefined): Promise<string[] | null> {
  if (!file) return ["10.10.20.0/24"];
  try {
    const policy = JSON.parse(await readFile(file, "utf8")) as { protected?: unknown };
    return Array.isArray(policy.protected) && policy.protected.length && policy.protected.every((c) => typeof c === "string" && /^[\d.]+\/\d+$/.test(c)) ? policy.protected : null;
  } catch {
    return null;
  }
}

const serialOf = (d: { serial?: string }) => d.serial?.replace(/\s+/g, "").toUpperCase();
export const title = (r: string, kind: Device["kind"]) => `Room ${r} ${kind === "tv" ? "TV" : kind === "stb" ? "set-top box" : "Cast"}`;

/**
 * Staff list new devices by MAC or serial before they arrive. Each minute this compares the list with
 * what joined the chosen networks, puts matches in their room and shows the rest as new devices.
 */
export class Setup {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private lastSweep: string | null = null;
  private problem: string | null = null;
  private readonly tried = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly store: DeviceStore, private readonly monitor: Monitor, private readonly deps: SetupDeps) {
    this.now = deps.now ?? Date.now;
  }

  async view() {
    const { networks, expected, arrivals } = this.store.setup();
    const guest = await this.deps.guestNetworks();
    const available = Object.entries(networkInterfaces()).flatMap(([label, list]) =>
      (list ?? []).flatMap((a) => (a.family === "IPv4" && !a.internal && a.cidr && networksBody.safeParse({ networks: [a.cidr] }).success ? [{ label, cidr: a.cidr }] : [])))
      .map(({ label, cidr }) => { const [start] = span(cidr); return { label, cidr: [24, 16, 8, 0].map((s) => (start / 2 ** s) & 255).join(".") + "/" + cidr.split("/")[1] }; })
      .filter((n) => !guest?.some((g) => overlap(g, n.cidr)));
    return { networks, available, expected, arrivals, lastSweep: this.lastSweep, problem: this.problem };
  }

  async setNetworks(networks: string[], actor: string) {
    const guest = await this.deps.guestNetworks();
    if (!guest) throw new SetupError("The guest network settings can't be read, so a device network can't be chosen safely.");
    const clash = networks.find((n) => guest.some((g) => overlap(g, n)));
    if (clash) throw new SetupError(`${clash} includes guest Wi-Fi. Choose the network your TVs and iPads use.`);
    await this.store.mutate((data) => {
      data.networks = [...new Set(networks)];
      data.arrivals = data.arrivals.filter((a) => networks.some((n) => inside(a.ip, n)));
      this.store.log(data, { type: "discovery", message: `Device networks set by ${actor}: ${networks.join(", ") || "none"}.` });
    });
  }

  async expect(items: unknown[], actor: string) {
    return this.store.mutate((data) => {
      const errors: { row: number; message: string }[] = [];
      let added = 0;
      items.forEach((item, i) => {
        const parsed = expectedItem.safeParse(item);
        if (!parsed.success) return void errors.push({ row: i + 1, message: parsed.error.issues[0].message });
        const v = parsed.data;
        const same = (d: { mac?: string; serial?: string }) => (!!v.mac && d.mac === v.mac) || (!!v.serial && serialOf(d) === v.serial);
        const known = data.devices.find(same);
        if (known) return void errors.push({ row: i + 1, message: `Already set up as ${known.name}.` });
        const listed = data.expected.find(same);
        if (listed) return void errors.push({ row: i + 1, message: `Already on the list for room ${listed.roomNumber}.` });
        if (data.expected.length >= 5000) return void errors.push({ row: i + 1, message: "The list is full." });
        data.expected.push({ id: randomUUID(), ...v, addedAt: new Date(this.now()).toISOString(), addedBy: actor });
        added++;
      });
      if (added) this.store.log(data, { type: "device", message: `${added} expected ${added === 1 ? "device" : "devices"} added by ${actor}.` });
      return { added, errors };
    });
  }

  unexpect(id: string, actor: string) {
    return this.store.mutate((data) => {
      const row = data.expected.find((e) => e.id === id);
      if (!row) return false;
      data.expected = data.expected.filter((e) => e !== row);
      this.store.log(data, { type: "device", message: `Expected device for room ${row.roomNumber} removed by ${actor}.` });
      return true;
    });
  }

  ignore(id: string, ignored: boolean) {
    return this.store.mutate((data) => {
      const row = data.arrivals.find((a) => a.id === id);
      if (row) { if (ignored) row.ignored = true; else delete row.ignored; }
      return !!row;
    });
  }

  async assign(id: string, v: z.infer<typeof assignBody>, actor: string): Promise<Device | null> {
    const device = await this.store.mutate((data) => {
      const row = data.arrivals.find((a) => a.id === id);
      if (!row) return null;
      const taken = data.devices.find((d) => (row.mac && d.mac === row.mac) || (d.ip === row.ip && !d.addressLost));
      if (taken) throw new DuplicateDeviceError(`${taken.name} already uses this address. Remove it first if this device replaces it.`);
      return this.adopt(data, row, { ...v, platform: v.platform ?? row.found.platform }, `Set up for room ${v.roomNumber} by ${actor}.`);
    });
    if (device) void this.monitor.refresh(device.id).catch(() => undefined);
    return device;
  }

  private adopt(data: StoreData, from: Arrival, v: { roomNumber: string; kind: Device["kind"]; platform?: Device["platform"]; name?: string; mac?: string; serial?: string }, message: string): Device {
    const at = new Date(this.now()).toISOString();
    const { brand, model, firmware, castBuiltIn } = from.found;
    const platform = v.platform ?? from.found.platform ?? "generic";
    const mac = from.mac ?? v.mac ?? from.found.mac;
    const serial = from.found.serial ?? v.serial;
    // The number on the wire decides who owns an address, so an older entry must stop using it.
    for (const d of data.devices) if (d.ip === from.ip) d.addressLost = true;
    const device: Device = {
      id: randomUUID(), name: v.name ?? title(v.roomNumber, v.kind), kind: v.kind, platform,
      brand: brand ?? DEFAULT_BRAND[platform], roomNumber: v.roomNumber, ip: from.ip,
      castBuiltIn: castBuiltIn ?? platform === "android-tv",
      ...(model && { model }), ...(firmware && { firmware }), ...(mac && { mac }), ...(serial && { serial }),
      ...(from.castId && { castId: from.castId }), ...(platform === "generic" && { detailsPending: true }),
      placed: true, createdAt: at, updatedAt: at, state: { status: "unknown", checks: [] },
    };
    data.devices.push(device);
    data.arrivals = data.arrivals.filter((a) => a.id !== from.id);
    this.store.log(data, { deviceId: device.id, type: "device", message });
    return device;
  }

  /** One pass at a time. A call during a pass gets one more pass, so it never misses what just joined. */
  sweep(): Promise<void> {
    if (!this.running) return (this.running = this.pass().finally(() => { this.running = null; }));
    return (this.queued ??= this.running.catch(() => undefined).then(() => { this.queued = null; return this.sweep(); }));
  }

  private async pass() {
    const { networks } = this.store.setup();
    if (!networks.length) return;
    const guest = await this.deps.guestNetworks();
    if (!guest) { this.problem = "Paused: the guest network settings can't be read."; return; }
    const clash = networks.find((n) => guest.some((g) => overlap(g, n)));
    if (clash) { this.problem = `Paused: ${clash} now includes guest Wi-Fi. Choose the device networks again.`; return; }
    const seen = (await this.deps.sightings()).filter((s) => networks.some((n) => inside(s.ip, n)));
    const unknown = await this.store.mutate((data) => this.follow(data, seen));

    // Reading a device takes seconds, so each pass reads a limited number and leaves known ones alone.
    const now = this.now();
    const due = (key: string) => now - (this.tried.get(key) ?? -Infinity) >= RECHECK;
    const waiting = new Map(this.store.setup().arrivals.map((a) => [a.id, a]));
    const pending = this.store.devices().filter((d) => d.detailsPending && !d.addressLost && seen.some((s) => s.ip === d.ip)).map((d) => ({ key: d.id, ip: d.ip }));
    const fresh = unknown.filter((s) => !waiting.get(keyOf(s))?.ignored).map((s) => ({ key: keyOf(s), ip: s.ip }));
    const batch = [...pending, ...fresh].filter((x) => due(x.key)).slice(0, MAX_READS);
    const answers = new Map<string, Identity>();
    await mapLimit(batch, 8, async ({ key, ip }) => {
      this.tried.set(key, now);
      answers.set(key, await this.deps.identify(ip).catch(() => ({})));
    });
    for (const [key, at] of this.tried) if (now - at > 2 * RECHECK) this.tried.delete(key);

    const added = await this.store.mutate((data) => this.settle(data, unknown, answers));
    this.lastSweep = new Date(now).toISOString();
    this.problem = null;
    await mapLimit(added, 8, (id) => this.monitor.refresh(id).catch(() => undefined));
  }

  /** Moves registered devices to the address they use now, and returns everything not registered. */
  private follow(data: StoreData, seen: Sighting[]): Sighting[] {
    const unknown: Sighting[] = [];
    const placed = new Set<Device>();
    const moved = new Map<Device, string>();
    for (const s of seen) {
      const device = data.devices.find((d) => (s.mac && d.mac === s.mac) || (s.castId && d.castId === s.castId))
        ?? data.devices.find((d) => d.ip === s.ip && !d.addressLost && (!d.mac || !s.mac));
      if (!device) {
        for (const d of data.devices) if (d.ip === s.ip && d.macSeen && s.mac) d.addressLost = true;
        unknown.push(s);
        continue;
      }
      placed.add(device);
      if (s.mac) {
        device.mac ??= s.mac;
        if (device.mac === s.mac) device.macSeen = true;
      }
      if (device.ip !== s.ip) moved.set(device, s.ip);
    }
    // The network table keeps old entries for a while. Checks clear a dead one, so the present address wins until then.
    for (const s of seen) for (const device of placed) if (device.ip === s.ip && (!s.mac || s.mac === device.mac)) {
      moved.delete(device);
      delete device.addressLost;
    }
    for (const [device, ip] of moved) {
      this.store.log(data, { deviceId: device.id, type: "device", message: `Address changed from ${device.ip} to ${ip}.` });
      device.previousIp = device.ip;
      device.ip = ip;
      delete device.addressLost;
    }
    for (const [device] of moved)
      for (const d of data.devices) if (d.ip === device.ip && !placed.has(d)) d.addressLost = true;
    return unknown;
  }

  private settle(data: StoreData, unknown: Sighting[], answers: Map<string, Identity>): string[] {
    const at = new Date(this.now()).toISOString();
    for (const d of data.devices) {
      const found = d.detailsPending && answers.get(d.id);
      if (!found || !found.platform) continue;
      Object.assign(d, { platform: found.platform, brand: found.brand ?? DEFAULT_BRAND[found.platform], castBuiltIn: found.castBuiltIn ?? found.platform === "android-tv" });
      for (const k of ["model", "firmware", "serial"] as const) if (found[k]) d[k] ??= found[k];
      delete d.detailsPending;
    }
    const added: string[] = [];
    for (const s of unknown) {
      const id = keyOf(s);
      let row = data.arrivals.find((a) => a.id === id);
      if (!row) data.arrivals.push((row = { id, ip: s.ip, firstSeen: at, lastSeen: at, found: {} }));
      Object.assign(row, { ip: s.ip, lastSeen: at }, s.mac && { mac: s.mac }, s.castId && { castId: s.castId });
      const answer = answers.get(id);
      if (answer && Object.keys(answer).length) row.found = answer;
      delete row.problem;
      const match = this.match(data.expected, row);
      const holder = data.devices.find((d) => d.ip === row.ip && !d.addressLost);
      if (typeof match === "string") row.problem = match;
      else if (match) {
        data.expected = data.expected.filter((e) => e !== match);
        added.push(this.adopt(data, row, match, `Set up automatically for room ${match.roomNumber} (${match.addedBy}).`).id);
      } else if (holder) row.problem = `Uses the address of ${holder.name}. It may be its replacement.`;
    }
    data.arrivals = data.arrivals.filter((a) => this.now() - Date.parse(a.lastSeen) < KEEP)
      .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.firstSeen.localeCompare(b.firstSeen)).slice(0, MAX_ARRIVALS);
    return added;
  }

  private match(expected: Expected[], row: Arrival): Expected | string | undefined {
    const serial = serialOf(row.found);
    const hit = expected.find((e) => e.serial && e.serial === serial) ?? expected.find((e) => e.mac && e.mac === row.mac);
    if (!hit) return undefined;
    if (hit.serial && serial && hit.serial !== serial) return `The serial number it reports is not the one entered for room ${hit.roomNumber}.`;
    if (hit.mac && row.mac && hit.mac !== row.mac) return `Its MAC address is not the one entered for room ${hit.roomNumber}.`;
    return hit;
  }

  start(intervalMs: number) {
    const run = () => void this.sweep().catch(() => { this.problem = "The last check failed. It will try again."; });
    run();
    this.timer = setInterval(run, intervalMs);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
const keyOf = (s: Sighting) => (s.mac ?? s.castId ?? s.ip).replace(/[^A-Za-z0-9.]/g, "");
