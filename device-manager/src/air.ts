import { X509Certificate } from "node:crypto";
import { z } from "zod";
import { CAN, certificate, ControllerError, meraki, unifi, type Air as Seen, type Band, type Controller, type Login, type Place, type Point, type Radio, type Stranger } from "./controllers.js";
import { keep, kept } from "./kept.js";
import { isPrivate } from "./setup.js";

/**
 * The Wi-Fi air: which channel every access point is on, how full it is, and whose other access points are about.
 * It reads. It can change one thing, only where staff allowed it and only when they ask: the channel of one radio.
 * The old channel is on disk before the new one is sent, and comes back by itself when the access point stays away or
 * the air gets worse.
 */
const BANDS = ["2.4", "5", "6"] as const;
const key = z.string().trim().min(20, "That key is too short. Copy all of it").max(300).regex(/^[\x21-\x7e]+$/, "A key has no spaces or line breaks");
const where = { address: z.string().trim().regex(/^(\d{1,3}\.){3}\d{1,3}$/, "Enter an address like 10.10.10.2"), port: z.number().int().min(1).max(65535), print: z.string().regex(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/).optional() };
export const lookBody = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("meraki"), key }), z.strictObject({ kind: z.literal("unifi"), key, ...where })]);
const rest = { place: z.strictObject({ id: z.string().regex(/^[\w-]{1,80}(\/[\w-]{1,80})?$/, "Choose the hotel’s network again"), name: z.string().trim().min(1).max(120) }), changes: z.boolean() };
export const airBody = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("meraki"), key, ...rest }), z.strictObject({ kind: z.literal("unifi"), key, ...where, ...rest })]);
export const airChange = z.strictObject({ key, changes: z.boolean() }).partial();
const which = { point: z.string().min(1).max(80), band: z.enum(BANDS) };
export const moveBody = z.strictObject({ ...which, /** Null lets the controller choose. */ channel: z.number().int().min(1).max(233).nullable() });
export const backBody = z.strictObject(which);
export const knownBody = z.strictObject({ id: z.string().max(40), known: z.boolean() });

export type Reading = { points: Point[]; strangers: (Omit<Stranger, "bssids"> & { bssids?: string[] })[] | null };
type Hours = [hour: number, percent: number][];
type Trial = { point: string; name: string; band: Band; index: string; from: number | null; to: number | null; at: number; by: string; before: number | null; after: number | null; state: "trying" | "kept" | "back"; problem?: string };
type Happened = { id: string; at: number; kind: "copy" | "plugged"; name: string; near: string[] };
type Saved = { login?: z.infer<typeof airBody>; known: string[]; /** When each was last heard, so one that comes and goes is told once a day. */ said: Record<string, number>; events: Happened[]; trials: Trial[]; hours: Record<string, Hours> };
export type Finding = { id: string; level: "warning" | "critical"; text: string; point?: string; band?: Band; /** A better channel. */ try?: number };

const EVERY = 5 * 60_000, HOUR = 3_600_000, FULL = 70, AGAIN = 25, LASTED = 2, TRY = 15 * 60_000, LONG = 45 * 60_000, REST = 30 * 60_000, WORSE = 10, MOST_TRIALS = 10;

/** The 20 MHz steps a channel covers. Two radios are in each other's way when they share one. */
export function spans(band: Band, channel: number, width: number | null): number[] {
  if (band === "2.4") return [-2, -1, 0, 1, 2].map((n) => channel + n);
  const steps = Math.max(1, Math.round((width ?? 20) / 20)), first = band === "6" ? 1 : channel >= 149 ? 149 : channel >= 100 ? 100 : 36, start = first + Math.floor((channel - first) / 4 / steps) * 4 * steps;
  return Array.from({ length: steps }, (_, i) => start + i * 4);
}
const meet = (band: Band, a: number, aw: number | null, b: number, bw: number | null) => { const x = new Set(spans(band, a, aw)); return spans(band, b, bw).some((n) => x.has(n)); };

/**
 * Channels this radio could move to, emptiest first. Which ones are allowed depends on the country, so only those the
 * hotel's own access points already use are offered. On 2.4 GHz that is always 1, 6 and 11.
 */
export function options(r: Reading, point: string, band: Band): number[] {
  const at = r.points.find((p) => p.id === point), own = at?.radios.find((x) => x.band === band);
  if (!at || !own || own.channel === null) return [];
  const others = r.points.filter((p) => p !== at).flatMap((p) => p.radios.filter((x) => x.band === band && x.channel !== null)), choice = band === "2.4" ? [1, 6, 11] : [...new Set(others.map((x) => x.channel!))];
  const heard = (r.strangers ?? []).filter((s) => s.near.includes(at.name));
  const crowd = (c: number) => others.filter((x) => meet(band, c, own.width, x.channel!, x.width)).length + heard.filter((s) => s.channels.some((n) => (band === "2.4") === (n <= 14) && meet(band, c, own.width, n, 20))).length;
  return choice.filter((c) => c !== own.channel).sort((a, b) => crowd(a) - crowd(b) || a - b);
}

const near = (s: { near: string[] }) => (s.near.length ? ` It is heard best at ${s.near[0]}.` : "");
const load = (r: Radio) => r.busy ?? r.retries;
/** What staff should look at, worst first. Names of neighbours' networks are left out. */
export function findings(r: Reading, hours: Record<string, Hours>): Finding[] {
  const out: Finding[] = [];
  for (const s of r.strangers ?? []) if (s.copies) out.push({ id: "copy:" + s.id, level: "critical", text: `Someone else’s access point uses the hotel’s Wi-Fi name “${s.name}”. Guests who join it can be robbed of passwords and card numbers.${near(s)} Find it, or mark it as yours.` });
  for (const s of r.strangers ?? []) if (s.plugged && !s.copies) out.push({ id: "plugged:" + s.id, level: "critical", text: `An unknown access point${s.maker && ` made by ${s.maker}`} is plugged into a hotel cable and opens your network to anyone nearby.${near(s)} Unplug it, or mark it as yours.` });
  for (const p of r.points) if (p.online === false) out.push({ id: "off:" + p.id, level: "critical", point: p.id, text: `${p.name} doesn’t answer its controller. Check its power and cable.` });
  for (const p of r.points) for (const x of p.online === false ? [] : p.radios) {
    if (x.channel === null) continue;
    const lasted = (hours[`${p.id}|${x.band}`] ?? []).filter(([, v]) => v >= (x.busy === null ? AGAIN : FULL)).length, other = options(r, p.id, x.band)[0], here = { point: p.id, band: x.band, ...(other !== undefined && { try: other }) };
    if (lasted >= LASTED) out.push({ id: `full:${p.id}|${x.band}`, level: "warning", ...here, text: x.busy === null
      ? `${p.name} had to send much of its ${x.band} GHz traffic again for ${lasted} of the last 24 hours. Channel ${x.channel} is crowded, or phones are too far away.`
      : `The air around ${p.name} on channel ${x.channel} was full for ${lasted} of the last 24 hours, so casting and calls stutter.${(x.other ?? 0) >= 20 ? ` Much of it isn’t Wi-Fi: look for a microwave, a wireless camera or a radio microphone.` : ""}` });
    if (x.band === "2.4" && ![1, 6, 11].includes(x.channel)) out.push({ id: "channel:" + p.id, level: "warning", ...here, text: `${p.name} is on channel ${x.channel}, which disturbs two others. Use 1, 6 or 11 on 2.4 GHz.` });
    if (x.band === "2.4" && (x.width ?? 20) > 20) out.push({ id: "wide:" + p.id, level: "warning", point: p.id, band: x.band, text: `${p.name} uses ${x.width} MHz on 2.4 GHz and takes most of that band for itself. Set it to 20 MHz in the controller.` });
  }
  return out;
}

export interface AirDeps { meraki?: string; now?: () => number; /** Whether an address belongs to the hotel. */ local?: (ip: string) => boolean }
export class Air {
  private saved: Saved = { known: [], said: {}, events: [], trials: [], hours: {} };
  private reading?: Seen;
  private at = 0; private problem: string | null = null; private misses = 0; private next = 0;
  private timer?: NodeJS.Timeout; private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string, private readonly deps: AirDeps = {}) {}
  private now() { return (this.deps.now ?? Date.now)(); }
  private save() { return keep(this.file, JSON.stringify(this.saved)); }
  /** One thing at a time, so a reading never lands in the middle of a change. */
  private turn<T>(run: () => Promise<T>): Promise<T> { const next = this.queue.then(run, run); this.queue = next.catch(() => undefined); return next; }

  async load() { this.saved = { ...this.saved, ...(await kept(this.file, (t) => JSON.parse(t) as Saved)) }; }
  start() { this.timer = setInterval(() => void this.round().catch(() => undefined), 60_000); this.timer.unref(); void this.round().catch(() => undefined); }
  async stop() { clearInterval(this.timer); await this.queue; }

  private open(login: Login): Controller {
    if (login.kind === "meraki") return meraki(login.key, this.deps.meraki);
    if (!(this.deps.local ?? ((ip) => isPrivate(ip + "/32")))(login.address)) throw new ControllerError("Use the controller’s address inside the hotel, such as 10.10.10.2.");
    return unifi(login);
  }
  /** What this key can see. A console inside the hotel first shows its certificate, and gets the key only once that is accepted. */
  async look(login: z.infer<typeof lookBody>): Promise<{ places: Place[] } | { print: string; name: string; until: string }> {
    const controller = this.open(login);
    if (login.kind === "unifi" && !login.print) { const { print, pem } = await certificate(login.address, login.port), c = new X509Certificate(pem); return { print, name: c.subject.replace(/\s+/g, " ").slice(0, 200), until: new Date(c.validTo).toISOString() }; }
    return { places: await controller.places() };
  }
  async set(login: z.infer<typeof airBody>) {
    if (login.kind === "unifi" && !login.print) throw new ControllerError("Look at the controller’s certificate first.");
    const reading = await this.open(login).read(login.place.id);
    return this.turn(async () => {
      const old = this.saved.login;
      if (this.saved.trials.some((t) => t.state === "trying")) throw new ControllerError("A channel is being tried. Wait until that is over, or put it back first.");
      // Another hotel's history says nothing about this one.
      if (old?.place.id !== login.place.id) this.saved = { known: [], said: {}, events: [], trials: [], hours: {} };
      this.saved.login = { ...login, changes: login.changes && CAN[login.kind].change };
      this.take(reading);
      await this.save();
      return this.view();
    });
  }
  async patch(v: z.infer<typeof airChange>) {
    const login = this.saved.login;
    if (!login) throw new ControllerError("Add the Wi-Fi controller first.");
    return this.set({ ...login, ...v });
  }
  async remove() {
    await this.turn(async () => {
      if (this.saved.trials.some((t) => t.state === "trying")) throw new ControllerError("A channel is being tried. Wait until that is over, or put it back first.");
      this.saved = { known: [], said: {}, events: [], trials: [], hours: {} }; this.reading = undefined; this.problem = null; this.misses = 0; this.at = 0;
      await this.save();
    });
  }

  /** Reads, learns and settles what is being tried. `soon` doesn't wait for the next five minutes. */
  async round(soon = false) {
    await this.turn(async () => {
      const login = this.saved.login, now = this.now();
      if (!login || (!soon && now < this.next)) return;
      try { this.take(await this.open(login).read(login.place.id)); }
      catch (e) {
        if (!(e instanceof ControllerError)) console.error("The Wi-Fi controller's answer could not be read.", (e as Error).message);
        this.problem = e instanceof ControllerError ? e.message : "The Wi-Fi controller’s answer could not be read.";
        this.next = now + ((e as ControllerError).wait || Math.min(EVERY * 2 ** this.misses, REST)); this.misses++;
        return;
      }
      await this.settle();
      await this.save();
    });
  }
  private take(r: Seen) {
    const now = this.now(), hour = Math.floor(now / HOUR), { saved } = this;
    this.reading = r; this.at = now; this.problem = null; this.misses = 0; this.next = now + EVERY - 5000;
    const hours: Saved["hours"] = {};
    for (const p of r.points) for (const x of p.radios) {
      const key = `${p.id}|${x.band}`, old = (saved.hours[key] ?? []).filter(([h]) => h > hour - 24), v = load(x), last = old.at(-1);
      // shortcut: an hour counts as what it was lately (half old, half new), not as its exact average.
      if (v !== null) { if (last?.[0] === hour) last[1] = Math.round((last[1] + v) / 2); else old.push([hour, v]); }
      if (old.length) hours[key] = old;
    }
    saved.hours = hours;
    for (const [id, at] of Object.entries(saved.said)) if (now - at > 24 * HOUR) delete saved.said[id];
    for (const s of this.wrong()) { if (!saved.said[s.id]) saved.events.push({ id: `${s.id}:${now}`, at: now, kind: s.copies ? "copy" : "plugged", name: s.name, near: s.near }); saved.said[s.id] = now; }
    saved.events = saved.events.slice(-500);
  }
  /** Old readings are still shown, with their age, but nothing is claimed from them. */
  private get silent() { return this.misses >= 3; }
  private unknown() { return (this.reading?.strangers ?? []).filter((s) => !s.bssids.every((b) => this.saved.known.includes(b))); }
  private wrong() { return this.unknown().filter((s) => s.copies || s.plugged); }

  /** Keeps a new channel, or puts the old one back. */
  private async settle() {
    const now = this.now();
    for (const t of this.saved.trials) {
      if (t.state !== "trying" || now - t.at < TRY) continue;
      const p = this.reading!.points.find((x) => x.id === t.point), r = p?.radios.find((x) => x.band === t.band), use = r ? load(r) : null;
      const away = p?.online !== true, unmoved = !away && t.to !== null && r?.channel !== t.to, worse = use !== null && t.before !== null && use > t.before + WORSE;
      t.after = use;
      if (away || unmoved || worse) { await this.undo(t, away ? "The access point did not come back." : unmoved ? "The access point never used the new channel." : "The air got worse."); continue; }
      // Without a measurement nobody knows. It may take a while after a change.
      if (use === null && t.before !== null && now - t.at < LONG) continue;
      t.state = "kept"; t.problem = use === null ? "Nobody could measure whether it helped." : undefined;
    }
  }
  private async undo(t: Trial, why: string) {
    try { await this.open(this.saved.login!).tune!(t.point, t.index, t.from); t.state = "back"; t.problem = why; }
    catch (e) { t.problem = `${why} The old channel could not be put back yet: ${(e as Error).message}`; }
  }

  async move(v: z.infer<typeof moveBody>, by: string) {
    return this.turn(async () => {
      const { login, trials } = this.saved, now = this.now();
      if (!login) throw new ControllerError("Add the Wi-Fi controller first.");
      if (!CAN[login.kind].change) throw new ControllerError("UniFi doesn’t let other systems change channels. Change it in UniFi.");
      if (!login.changes) throw new ControllerError("This hotel doesn’t allow channel changes from here. Allow them under the controller’s settings.");
      const p = this.reading?.points.find((x) => x.id === v.point), r = p?.radios.find((x) => x.band === v.band);
      if (!p || !r || r.channel === null) throw new ControllerError("That access point is no longer on the list.");
      if (this.problem || p.online !== true) throw new ControllerError("The access point can’t be read right now, so nothing was changed.");
      if (v.channel !== null && !options(this.reading!, p.id, v.band).includes(v.channel)) throw new ControllerError("Choose one of the channels that were offered.");
      if (trials.some((t) => t.point === p.id && t.state === "trying")) throw new ControllerError("A new channel is already being tried on this access point.");
      if (trials.some((t) => t.point === p.id && now - t.at < REST)) throw new ControllerError("This access point changed channel less than half an hour ago. Phones need time to settle.");
      if (trials.filter((t) => t.state === "trying").length >= MOST_TRIALS) throw new ControllerError("Ten access points are trying a new channel. Wait until they are done.");
      const controller = this.open(login), old = await controller.radio!(p.id, v.band, r.channel);
      const t: Trial = { point: p.id, name: p.name, band: v.band, index: old.index, from: old.channel, to: v.channel, at: now, by, before: load(r), after: null, state: "trying" };
      this.saved.trials = [t, ...trials].slice(0, 50);
      await this.save();
      try { await controller.tune!(p.id, old.index, v.channel); }
      catch (e) {
        // Refused outright: nothing changed. Anything else may have arrived, so it is watched like a change.
        const s = (e as ControllerError).status;
        if (s >= 400 && s < 500) { this.saved.trials = this.saved.trials.filter((x) => x !== t); await this.save(); throw e; }
        t.problem = (e as Error).message; await this.save();
      }
      return this.view();
    });
  }
  async back(v: z.infer<typeof backBody>, by: string) {
    return this.turn(async () => {
      const t = this.saved.trials.find((x) => x.point === v.point && x.band === v.band && x.state !== "back");
      if (!t || !this.saved.login) throw new ControllerError("There is no change to put back.");
      await this.undo(t, `Put back by ${by}.`);
      await this.save();
      if (t.state !== "back") throw new ControllerError(t.problem!);
      return this.view();
    });
  }
  /** Staff know this one: a second brand in the hotel, or a conference's own. A new address with the same name is told again. */
  async known(id: string, known: boolean) {
    return this.turn(async () => {
      const s = this.reading?.strangers?.find((x) => x.id === id);
      if (!s) throw new ControllerError("That access point is no longer heard.");
      this.saved.known = [...new Set(known ? [...this.saved.known, ...s.bssids] : this.saved.known.filter((b) => !s.bssids.includes(b)))].slice(-2000);
      await this.save();
      return this.view();
    });
  }

  events() { return this.saved.events; }
  /** Counts only. Undefined when this hotel has no controller here. */
  health() {
    if (!this.saved.login) return undefined;
    const wrong = this.silent ? [] : this.wrong(), copies = wrong.filter((s) => s.copies).length;
    return { copies, plugged: wrong.length - copies, off: this.silent ? 0 : this.reading?.points.filter((p) => p.online === false).length ?? 0, unread: this.silent };
  }
  view() {
    const { login, hours, trials, known } = this.saved, r = this.reading, now = Math.floor(this.now() / HOUR), mine = (s: Stranger) => s.bssids.every((b) => known.includes(b));
    const shown = (s: Stranger) => s.copies || s.plugged, points = r?.points ?? [], change = !!login?.changes;
    return {
      controller: login ? { kind: login.kind, place: login.place.name, ...(login.kind === "unifi" && { address: login.address, port: login.port }), changes: change, can: CAN[login.kind], at: this.at || null, problem: this.problem } : null,
      points: points.map((p) => ({ ...p, radios: p.radios.map((x) => ({ ...x, /** The 20 MHz steps it takes, lowest first. */ covers: x.channel === null ? [] : spans(x.band, x.channel, x.width), options: change ? options(r!, p.id, x.band) : [], full: (hours[`${p.id}|${x.band}`] ?? []).filter(([h, v]) => h > now - 24 && v >= (x.busy === null ? AGAIN : FULL)).length })) })),
      // A neighbour's network name can be a person's. Only what concerns the hotel is named.
      strangers: r?.strangers ? { others: r.strangers.filter((s) => !shown(s)).length, channels: r.strangers.filter((s) => !shown(s)).flatMap((s) => s.channels), list: r.strangers.filter(shown).map(({ bssids: _b, ...s }) => ({ ...s, known: mine({ ...s, bssids: _b }) })) } : null,
      findings: r && !this.silent ? findings({ points, strangers: r.strangers && this.unknown() }, hours) : [],
      trials: trials.slice(0, 20).map(({ index: _i, ...t }) => t),
    };
  }
}
