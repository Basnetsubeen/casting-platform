import { createHash } from "node:crypto";
import tls from "node:tls";
import { z } from "zod";
import type { CastQuality } from "./cast-quality.js";
import { castTest, type TestResult } from "./cast-test.js";
import { activeApp, hasAppSnapshot, isPage, openApp, decodeCastMessage, encodeCastMessage, NS, splitFrames, type ReceiverApp, type ReceiverStatus } from "./castv2.js";
import type { DeviceStore } from "./store.js";
import type { Device } from "./types.js";
import { keep, kept } from "./kept.js";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 22:00");
const level = z.number().int().min(0).max(100);
const appName = z.string().trim().min(1).max(60);
const rule = z.strictObject({
  apps: z.strictObject({ mode: z.enum(["any", "except", "only"]), names: z.array(appName).max(100) }),
  maxVolume: level.nullable(),
  quiet: z.strictObject({ from: clock, to: clock, maxVolume: level }).nullable(),
  maxHours: z.number().int().min(1).max(24).nullable(),
});
export type CastRule = z.infer<typeof rule>;
export const castRules = z.strictObject({
  everyone: rule,
  groups: z.array(z.strictObject({ id: z.string().regex(/^[\w-]{1,40}$/), name: z.string().trim().min(1).max(60), rooms: z.array(z.string().trim().min(1).max(20)).min(1).max(5000), rule })).max(20),
  checkout: z.strictObject({ stop: z.boolean(), volume: level.nullable() }),
}).superRefine((r, ctx) => {
  const rooms = new Set<string>();
  const twice = r.groups.flatMap(g => g.rooms).find(room => {
    if (rooms.has(room)) return true;
    rooms.add(room);
    return false;
  });
  if (twice) ctx.addIssue({ code: "custom", message: `Room ${twice} is in two groups. Keep it in one.` });
  for (const { rule: x } of [{ rule: r.everyone }, ...r.groups]) if (x.apps.mode === "only" && !x.apps.names.length) ctx.addIssue({ code: "custom", message: "Choose at least one app that guests may cast." });
});
export type CastRules = z.infer<typeof castRules>;
const FREE: CastRule = { apps: { mode: "any", names: [] }, maxVolume: null, quiet: null, maxHours: null };
export const DEFAULT_RULES: CastRules = { everyone: FREE, groups: [], checkout: { stop: true, volume: null } };

/** [starts, seconds] for each app, and the most TVs casting at once. Never a room, a phone or a title. */
type Day = { apps: Record<string, [number, number]>; peak: number };
// Persist only a match key for a pending session. To send STOP the
// receiver must supply its current app and session on a fresh connection.
const fingerprint = (app: string, session: string) =>
  createHash("sha256").update(JSON.stringify([app, session])).digest("hex");
const pendingStop = z.object({
  id: z.string(), room: z.string(), ip: z.string(), key: z.string().regex(/^[0-9a-f]{64}$/), at: z.number(),
  checkout: z.object({ until: z.number(), tries: z.number().int().min(0).max(3), next: z.number(), expired: z.boolean().optional() }),
});
const saved = z.object({ pending: z.array(pendingStop).optional(), rules: castRules, days: z.record(z.string(), z.object({ apps: z.record(z.string(), z.tuple([z.number(), z.number()])), peak: z.number() })).catch({}) });

const MIRROR = new Set(["0F5096E8", "85CDB22F", "674A0243"]);
/** What the receiver calls the app, as staff know it. */
export function nameOf(app: ReceiverApp) {
  const name = (app.displayName ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60);
  return MIRROR.has(app.appId) || /mirror/i.test(name) ? "Screen mirroring" : app.appId === "CC1AD845" ? "Other video or music" : name || "Unknown app";
}
const same = (name: string) => name.toLowerCase().replace(/\+/g, "plus").replace(/[^\p{L}\p{N}]/gu, "");
export function allowed({ apps }: CastRule, name: string) {
  if (apps.mode === "any") return true;
  const listed = apps.names.some((n) => same(n) === same(name));
  return apps.mode === "only" ? listed : !listed;
}
const minutes = (at: Date) => at.getHours() * 60 + at.getMinutes(), parse = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
export function loudest({ maxVolume, quiet }: CastRule, at: Date) {
  const now = minutes(at), from = quiet ? parse(quiet.from) : 0, to = quiet ? parse(quiet.to) : 0;
  const on = !!quiet && (from < to ? now >= from && now < to : now >= from || now < to);
  return Math.min(maxVolume ?? 100, on ? quiet!.maxVolume : 100);
}
export const dayOf = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

const SILENT = 20_000, LONGEST = 60_000, MAX_BYTES = 1_000_000;
/** One standing connection to a receiver. It says at once when an app opens, closes or changes volume. */
class Link {
  private socket?: tls.TLSSocket;
  private beat?: NodeJS.Timeout;
  private verify?: NodeJS.Timeout;
  private again?: NodeJS.Timeout;
  private wait = 2000;
  private closed = false;
  up = false;
  constructor(readonly ip: string, private readonly port: number, private readonly heard: (s: ReceiverStatus) => void, private readonly lost: (disconnected: boolean) => void, private readonly beaten: (ms: number) => void) { this.open(); }
  private open() {
    // Receivers use their own certificates, as in castv2.ts. Nothing secret is sent.
    const socket = (this.socket = tls.connect({ host: this.ip, port: this.port, rejectUnauthorized: false }));
    let pending: Buffer = Buffer.alloc(0), last = Date.now(), pinged = 0, snapshotAt = Date.now();
    socket.setTimeout(SILENT, () => socket.destroy());
    socket.once("secureConnect", () => {
      this.write(NS.connection, { type: "CONNECT" });
      this.send({ type: "GET_STATUS" });
      this.beat = setInterval(() => {
        const age = Date.now() - snapshotAt;
        if (Date.now() - last > SILENT || age > 60_000) return void socket.destroy();
        // Heartbeats prove transport health only. Refresh missed app changes,
        // including a lost STOP acknowledgement, without polling on every ping.
        if (!this.up || age >= 45_000) this.send({ type: "GET_STATUS" });
        pinged = performance.now();
        this.write(NS.heartbeat, { type: "PING" });
      }, 5000);
    });
    socket.on("data", (part) => {
      last = Date.now();
      if (pending.length + part.length > MAX_BYTES) return void socket.destroy();
      const read = splitFrames(Buffer.concat([pending, part]));
      pending = read.rest;
      for (const frame of read.frames) {
        try {
          const m = decodeCastMessage(frame), body = JSON.parse(m.payload) as { type?: string; status?: ReceiverStatus };
          if (m.namespace === NS.heartbeat && body.type === "PING") this.write(NS.heartbeat, { type: "PONG" });
          if (m.namespace === NS.heartbeat && body.type === "PONG" && pinged) { this.beaten(performance.now() - pinged); pinged = 0; }
          if (!this.closed && m.sourceId === "receiver-0" && m.namespace === NS.receiver && body.type === "RECEIVER_STATUS") {
            if (!hasAppSnapshot(body.status)) {
              if (this.up) { this.up = false; this.lost(false); }
              continue;
            }
            clearTimeout(this.verify);
            snapshotAt = Date.now();
            this.up = true;
            this.wait = 2000;
            this.heard(body.status);
          }
        } catch { /* one unreadable message must not end the link */ }
      }
    });
    socket.on("error", () => undefined);
    socket.once("close", () => {
      clearTimeout(this.verify);
      clearInterval(this.beat);
      if (this.up) { this.up = false; this.lost(true); }
      if (this.closed) return;
      this.again = setTimeout(() => this.open(), this.wait * (0.75 + Math.random() * 0.25)).unref();
      this.wait = Math.min(LONGEST, this.wait * 2);
    });
  }
  private write(namespace: string, payload: object) {
    this.socket?.write(encodeCastMessage({ sourceId: "sender-0", destinationId: "receiver-0", namespace, payload: JSON.stringify(payload) }));
  }
  private id = 0;
  send(request: object) { this.write(NS.receiver, { ...request, requestId: ++this.id }); }
  stopAtCheckout(sessionId: string) {
    this.send({ type: "STOP", sessionId });
    // Some receivers omit the status broadcast. Ask for a complete
    // snapshot before deciding whether this particular session is gone.
    clearTimeout(this.verify);
    this.verify = setTimeout(() => {
      if (!this.closed && this.socket && !this.socket.destroyed) this.send({ type: "GET_STATUS" });
    }, 750).unref();
  }
  close() { clearTimeout(this.verify); this.closed = true; clearTimeout(this.again); clearInterval(this.beat); this.socket?.destroy(); }
}

type Playing = { id: string; session?: string; name: string; since: number };
/** `away` is what was open when the link dropped, so a short drop is not counted as a new start. */
type Now = { link: Link; app?: Playing; /** The session our own page is in. */ page?: string; /** An Android TV: it runs apps of its own, which a page would cover. */ android?: boolean; away?: Playing; volume?: { level: number; muted: boolean; fixed: boolean }; acted: number[]; lostAt?: number };
/** Back this soon means the network dropped it. Later, the guest may have switched the TV off. */
const BLIP = 2 * 60_000, TESTS = 4;
const WINDOW = 10 * 60_000, OFTEN = 10, REST = 60_000, KEEP_DAYS = 400, MAX_APPS = 200;

/**
 * What every Chromecast plays now, how long each app is used, and the hotel's casting rules.
 * Receivers can't refuse an app beforehand, so one that isn't allowed is closed the moment it opens.
 */
export class CastLive {
  private links = new Map<string, Now>();
  // Only retry a checkout against the exact session seen before the guest
  // left. Never send a blind delayed STOP or restore volume to a new guest.
  private sessions = new Map<string, { room: string; ip: string; key: string;
    at: number; checkout?: z.infer<typeof pendingStop>["checkout"] }>();
  private data: z.infer<typeof saved> = { rules: DEFAULT_RULES, days: {} };
  private dirty = false;
  private writing: Promise<unknown> = Promise.resolve();
  private timers: NodeJS.Timeout[] = [];
  private ticked = 0;
  constructor(private readonly store: DeviceStore, private readonly file: string, private readonly opts: { port?: (d: Device) => number; now?: () => number; quality?: CastQuality; clip?: (server: string) => string; pages?: (server: string) => string; watchMs?: number } = {}) {}
  /** Chromecasts under test. What our own player does is not a guest casting, and no rule applies to it. */
  private testing = new Set<string>();
  private showing = new Set<string>();
  private now = () => (this.opts.now ?? Date.now)();

  async load() {
    this.data = (await kept(this.file, (t) => saved.parse(JSON.parse(t)))) ?? this.data;
    if (this.data.rules.checkout.stop) {
      for (const { id, ...entry } of this.data.pending ?? []) this.sessions.set(id, entry);
    }
    delete this.data.pending;
  }
  private overdue(id: string) {
    const check = this.sessions.get(id)?.checkout;
    return !!check && this.now() >= check.until - WINDOW + 120_000;
  }
  overdueStops() {
    return [...this.sessions.keys()].filter(id => this.overdue(id)).length;
  }
  private checkpoint() {
    void this.save().catch(() => console.error("Could not persist casting cleanup. Scheduled another save."));
  }
  /** One at a time, because each goes through the same new file. */
  save() { return this.persist(); }
  private persist(next?: CastRules) {
    this.dirty = false;
    const job = this.writing.then(async () => {
      // Resolve ordinary checkpoints at their turn in the queue. An administrator's
      // rules become visible only after *that* write reaches durable storage.
      const rules = next ?? this.data.rules;
      const pending = rules.checkout.stop
        ? Array.from(this.sessions, ([id, entry]) => ({ id, ...entry })).filter(e => e.checkout)
        : [];
      await keep(this.file, JSON.stringify({ ...this.data, rules, ...(pending.length && { pending }) }));
      if (next) {
        this.data.rules = next;
        if (!next.checkout.stop) for (const entry of this.sessions.values()) delete entry.checkout;
        this.tick();
      }
    });
    this.writing = job.catch(() => { this.dirty = true; });
    return job;
  }
  start() {
    const every = (ms: number, run: () => void) => this.timers.push(setInterval(run, ms).unref());
    this.sync();
    every(10_000, () => this.sync());
    every(15_000, () => this.tick());
    every(60_000, () => { if (this.dirty) void this.save().catch(() => undefined); void this.opts.quality?.save(); });
  }
  async stop() {
    this.timers.forEach(clearInterval);
    this.tick();
    for (const { link } of this.links.values()) link.close();
    this.links.clear();
    await this.writing;
    if (this.dirty) await this.save().catch(() => undefined);
    await this.opts.quality?.save();
  }

  /** Follows the device list: new, moved and removed receivers. A receiver that is off is left alone until the regular check finds it again. */
  sync() {
    for (const [id, entry] of this.sessions) {
      const d = this.store.get(id);
      if (d?.ip !== entry.ip || d.roomNumber !== entry.room || (!entry.checkout && this.now() - entry.at > WINDOW)) {
        this.sessions.delete(id);
        if (entry.checkout) this.checkpoint();
      } else if (entry.checkout && !entry.checkout.expired && this.now() >= entry.checkout.until) {
        this.log(d, "Checkout stop unconfirmed. Check this receiver before the next arrival.");
        entry.checkout.expired = true;
        this.checkpoint();
      }
    }
    const wanted = new Map(this.store.devices().filter((d) => (d.platform === "chromecast" || d.castBuiltIn) && !d.addressLost && d.state.status !== "offline").map((d) => [d.id, d]));
    for (const [id, n] of this.links) if (wanted.get(id)?.ip !== n.link.ip) { n.link.close(); this.links.delete(id); }
    for (const [id, d] of wanted) if (!this.links.has(id)) {
      const n = { acted: [] } as unknown as Now;
      n.link = new Link(d.ip, this.opts.port?.(d) ?? 8009, (s) => this.heard(id, n, s), (disconnected) => {
        this.count(id, n);
        n.away = n.app;
        n.app = n.page = undefined;
        // A partial update needs a fresh snapshot but is not a network cut.
        if (disconnected) {
          n.lostAt = this.now();
          this.losses.push(n.lostAt);
        }
      }, (ms) => this.opts.quality?.reply(id, ms));
      this.links.set(id, n);
    }
  }
  private today() {
    const key = dayOf(new Date(this.now()));
    if (!this.data.days[key]) {
      this.data.days[key] = { apps: {}, peak: 0 };
      for (const old of Object.keys(this.data.days).sort().slice(0, -KEEP_DAYS)) delete this.data.days[old];
    }
    return this.data.days[key];
  }
  private add(name: string, starts: number, seconds: number) {
    const { apps } = this.today(), key = apps[name] || Object.keys(apps).length < MAX_APPS ? name : "Other apps", sum = (apps[key] ??= [0, 0]);
    sum[0] += starts; sum[1] += seconds; this.dirty = true;
  }
  /** Adds the time since the last count, so a long film shows up while it plays. */
  private count(id: string, n: Now) {
    if (!n.app) return;
    const seconds = Math.max(0, Math.min(60, (this.now() - Math.max(this.ticked, n.app.since)) / 1000));
    this.add(n.app.name, 0, seconds);
    this.opts.quality?.casting(id, seconds);
  }
  private losses: number[] = [];
  /** Many rooms lost within half a minute is a switch, this server or a restart, and says nothing about one Chromecast. */
  private shared(at: number) {
    this.losses = this.losses.filter((l) => this.now() - l < 2 * BLIP);
    return this.losses.filter((l) => Math.abs(l - at) <= 30_000).length >= Math.max(5, this.links.size / 4);
  }
  private casting = () => [...this.links.values()].filter((n) => n.app).length;

  private heard(id: string, n: Now, s: ReceiverStatus) {
    if (this.links.get(id) !== n) return;
    const device = this.store.get(id), app = activeApp(s), v = s.volume as { level?: number; muted?: boolean; controlType?: string } | undefined;
    if (!device || this.testing.has(id) || this.showing.has(id)) return;
    const top = openApp(s);
    n.page = isPage(top) ? top?.sessionId : undefined;
    n.android = !s.applications;
    if (n.lostAt !== undefined) { if (n.away && this.now() - n.lostAt < BLIP && !this.shared(n.lostAt)) this.opts.quality?.cut(id); n.lostAt = undefined; }
    if (v && typeof v.level === "number") n.volume = { level: Math.round(v.level * 100), muted: !!v.muted, fixed: v.controlType === "fixed" };
    if (app?.sessionId !== n.app?.session || app?.appId !== n.app?.id) {
      this.count(id, n);
      const back = !!app && n.away?.id === app.appId && n.away.session === app.sessionId;
      n.app = back ? n.away : app && { id: app.appId, session: app.sessionId, name: nameOf(app), since: this.now() };
      n.away = undefined;
      if (n.app && !back) { this.add(n.app.name, 1, 0); this.today().peak = Math.max(this.today().peak, this.casting()); }
    }
    const known = this.sessions.get(id);
    const key = app?.sessionId && fingerprint(app.appId, app.sessionId);
    if (!key || !device.roomNumber) this.sessions.delete(id);
    else if (known && known.key === key && known.room === device.roomNumber && known.ip === device.ip)
      known.at = this.now();
    else this.sessions.set(id, {room:device.roomNumber, ip:device.ip, key, at:this.now()});
    if (known?.checkout && known !== this.sessions.get(id)) this.checkpoint();
    device.state.nowPlaying = n.app ? { appId: n.app.id, title: n.app.name } : null;
    if (n.volume) device.state.volume = { level: n.volume.level, muted: n.volume.muted };
    this.enforce(device, n, true);
  }
  tick() {
    for (const [id, n] of this.links) { this.count(id, n); const d = this.store.get(id); if (!d) continue; this.enforce(d, n); if (n.link.up && typeof d.state.wifiSignal === "number") this.opts.quality?.wifi(id, d.state.wifiSignal); }
    this.ticked = this.now();
  }

  private indexedRules?: CastRules;
  private byRoom = new Map<string, CastRules["groups"][number]>();
  private ruleFor(room?: string) {
    if (this.indexedRules !== this.data.rules) {
      this.byRoom.clear();
      for (const group of this.data.rules.groups) for (const id of group.rooms) this.byRoom.set(id, group);
      this.indexedRules = this.data.rules;
    }
    return (room ? this.byRoom.get(room) : undefined) ?? { name: null, rule: this.data.rules.everyone };
  }
  /** A guest who keeps opening a blocked app is stopped each time, but after ten times only once a minute. */
  private may(n: Now) {
    const now = this.now();
    n.acted = n.acted.filter((t) => now - t < WINDOW);
    if (now - (n.acted.at(-1) ?? 0) < (n.acted.length >= OFTEN ? REST : 1000)) return false;
    n.acted.push(now);
    return true;
  }
  private enforce(device: Device, n: Now, fresh = false) {
    if (!n.link.up) return;
    const { rule } = this.ruleFor(device.roomNumber), now = this.now(), app = n.app;
    const entry = this.sessions.get(device.id), pending = entry?.checkout;
    if (entry && pending && this.data.rules.checkout.stop && !pending.expired && now >= pending.until - WINDOW && now < pending.until && entry.ip === device.ip &&
        entry.room === device.roomNumber && app?.session && entry.key === fingerprint(app.id, app.session)) {
      if (pending.tries < 3 && now >= pending.next) {
        if (!fresh) {
          n.link.send({ type: "GET_STATUS" });
          return;
        }
        pending.tries++;
        pending.next = now + 5000;
        n.link.stopAtCheckout(app.session);
        this.checkpoint();
        this.log(device, "Retried checkout for the previous casting session.");
      }
      return;
    }
    if (app) {
      const no = !allowed(rule, app.name), long = rule.maxHours !== null && now - app.since > rule.maxHours * 3_600_000;
      if ((no || long) && this.may(n)) {
        n.link.send({ type: "STOP", sessionId: app.session });
        this.log(device, `Casting rules closed ${app.name}: ${no ? "it isn’t allowed here" : `it was open for more than ${rule.maxHours} h`}.`);
      }
    }
    const most = loudest(rule, new Date(now));
    // One step of tolerance: receivers round the level they were given.
    if (n.volume && !n.volume.fixed && !n.volume.muted && n.volume.level > most + 1 && this.may(n)) n.link.send({ type: "SET_VOLUME", volume: { level: most / 100 } });
  }
  private log(device: Device, message: string) {
    void this.store.mutate((data) => this.store.log(data, { deviceId: device.id, type: "action", message })).catch(() => undefined);
  }

  /** Only acknowledge a queued retry after it has been saved. */
  async ended(room: string) {
    const { stop, volume } = this.data.rules.checkout;
    let stopped = 0;
    const started = new Set<string>();
    if (stop) for (const [id, entry] of this.sessions) {
      const d = this.store.get(id);
      if (entry.room !== room || d?.roomNumber !== room || d.ip !== entry.ip || entry.checkout) continue;
      const connected = this.links.get(id)?.link.up;
      if (!connected && this.now() - entry.at > WINDOW) continue;
      started.add(id);
      entry.checkout = {until:this.now() + WINDOW, tries:connected ? 1 : 0, next:this.now() + (connected ? 5000 : 0)};
      if (!connected) this.log(d, "Checkout pending. Waiting for this receiver to reconnect.");
    }
    for (const [id, n] of this.links) {
      const device = this.store.get(id);
      if (device?.roomNumber !== room || !n.link.up) continue;
      this.hide(id);
      if (stop && n.app?.session && started.has(id)) { n.link.stopAtCheckout(n.app.session); stopped++; this.log(device, "Requested a stop for the departing guest’s casting session."); }
      if (volume !== null && n.volume && !n.volume.fixed) n.link.send({ type: "SET_VOLUME", volume: { level: volume / 100 } });
    }
    if (started.size) await this.save();
    return { stopped };
  }

  /** Plays the test clip on one idle Chromecast. */
  async test(id: string, actor: string): Promise<TestResult | "unknown" | "busy"> {
    const device = this.store.get(id), n = this.links.get(id);
    if (!device || !this.opts.clip || !(device.platform === "chromecast" || device.castBuiltIn)) return "unknown";
    if (this.sessions.get(id)?.checkout || this.testing.has(id) || this.testing.size >= TESTS) return "busy";
    if (n?.app) return { at: this.now(), ok: false, step: "busy", openMs: null, playMs: null, stalls: 0, message: "Something is being cast, so it was not tested." };
    this.testing.add(id);
    try {
      const r = await castTest(device.ip, this.opts.clip, { port: this.opts.port?.(device), watchMs: this.opts.watchMs });
      if (r.step === "busy" || r.step === "interrupted") return r;
      this.opts.quality?.tested(id, r);
      await this.store.mutate((data) => this.store.log(data, { deviceId: id, type: "test", level: r.ok ? "info" : "warn", message: `Casting test by ${actor}: ${r.message}` })).catch(() => undefined);
      return r;
    } finally {
      // Long enough for our player to be gone, so it is never taken for a guest's app.
      await new Promise((r) => setTimeout(r, this.opts.watchMs ? 50 : 1000));
      this.testing.delete(id);
      // Whatever a guest opened meanwhile was not heard, so ask again.
      n?.link.send({ type: "GET_STATUS" });
    }
  }
  /** Chromecasts that can show the hotel's page. A TV with Cast built in has our TV page, and runs apps of its own. */
  private canShow(id: string) {
    const device = this.store.get(id), n = this.links.get(id);
    return device?.platform === "chromecast" && n?.link.up && !n.android ? { device, n } : null;
  }
  pages() {
    return [...this.links.keys()].flatMap((id) => {
      const it = this.canShow(id);
      return it ? [{ id, name: it.device.name, room: it.device.roomNumber ?? null, ip: it.device.ip, busy: !!it.n.app || !!this.sessions.get(id)?.checkout || this.testing.has(id) || this.showing.has(id), page: !!it.n.page }] : [];
    });
  }
  /** Puts the hotel's page on one idle Chromecast, or renews the one it shows. */
  async show(id: string, path: string): Promise<{ shown: boolean; message: string } | "unknown"> {
    const it = this.canShow(id);
    if (!it) return "unknown";
    const busy = { shown: false, message: "Something is being cast, so the page was not shown." };
    if (this.pages().find((p) => p.id === id)?.busy) return busy;
    this.showing.add(id);
    try {
      const r = await castTest(it.device.ip, () => "", { page: (server) => (this.opts.pages?.(server) ?? "") + path, port: this.opts.port?.(it.device) });
      return r.ok ? { shown: true, message: "The page is on the TV." } : r.step === "busy" || r.step === "interrupted" ? busy
        : { shown: false, message: r.step === "reach" ? "The Chromecast did not answer." : "The Chromecast answered but did not show the page. It may not reach the hotel’s server." };
    } finally {
      this.showing.delete(id);
      // What happened meanwhile was not heard, so ask again.
      it.n.link.send({ type: "GET_STATUS" });
    }
  }
  /** Only ever our own page. */
  hide(id: string) {
    const n = this.links.get(id);
    if (n?.page) n.link.send({ type: "STOP", sessionId: n.page });
  }
  quality() {
    const devices = this.store.devices().filter((d) => d.platform === "chromecast" || d.castBuiltIn);
    this.opts.quality?.keep(new Set(devices.map((d) => d.id)));
    return { at: this.now(), devices: this.opts.quality ? devices.map((d) => ({ id: d.id, name: d.name, room: d.roomNumber ?? null, live: !!this.links.get(d.id)?.link.up, casting: !!this.links.get(d.id)?.app, checkoutPending: !!this.sessions.get(d.id)?.checkout, checkoutOverdue: this.overdue(d.id), ...this.opts.quality!.view(d.id) })) : [] };
  }

  get rules() { return this.data.rules; }
  async setRules(next: CastRules, actor: string) {
    await this.persist(next);
    await this.store.mutate((data) => this.store.log(data, { type: "action", message: `Casting rules changed by ${actor}.` }));
    return next;
  }
  view() {
    const at = new Date(this.now());
    const devices = this.store.devices().filter((d) => d.platform === "chromecast" || d.castBuiltIn).map((d) => {
      const n = this.links.get(d.id), { name, rule } = this.ruleFor(d.roomNumber);
      return { id: d.id, name: d.name, room: d.roomNumber ?? null, status: d.state.status, checkoutPending: !!this.sessions.get(d.id)?.checkout, checkoutOverdue: this.overdue(d.id), live: !!n?.link.up, app: n?.app ? { name: n.app.name, since: n.app.since } : null,
        volume: n?.link.up && n.volume ? n.volume : null, wifi: d.state.wifiSignal ?? null, group: name, loudest: loudest(rule, at) };
    });
    return { at: +at, devices };
  }
  usage(days: number) {
    const at = new Date(this.now());
    return Array.from({ length: days }, (_, i) => { const d = new Date(at.getFullYear(), at.getMonth(), at.getDate() - (days - 1 - i), 12), day = dayOf(d), seen = this.data.days[day]; return { day, apps: seen?.apps ?? {}, peak: seen?.peak ?? null }; });
  }
}
