import { createHash, randomBytes, randomInt } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { acceptsCode, areaFor } from "./areas.js";
import { requirePermission } from "./auth.js";
import { Refused, type ReviewItem, type ReviewSource } from "./review.js";
import { checkCode, usedUp, codeStatus, generateCode, resolveRate, type WifiCode } from "./wifi.js";
import { mac } from "./wifi-schema.js";
import { DuplicateCodeError } from "./wifi-store.js";
import type { StaffSettings } from "./staff-devices.js";
import { zodMessage } from "./zod-message.js";

const vlan = z.number().int().min(1).max(4094).nullable();
const settingsBody = z.object({
  on: z.boolean(),
  ssid: z.string().trim().max(32),
  /** What a guest gets with the password made for their room. */
  planId: z.string().max(64).nullable(),
  /** Show the room's Wi-Fi name and password on its TV. */
  tv: z.boolean(),
  vlans: z.object({ guests: vlan, tvs: vlan, allowed: vlan, unknown: vlan }).strict(),
  clients: z.array(z.object({
    id: z.string().max(32).optional(), name: z.string().trim().min(1).max(60),
    address: z.string().trim().regex(/^\d{1,3}(\.\d{1,3}){3}(\/(?:[89]|[12]\d|3[012]))?$/, "Enter an address such as 10.10.40.21 or a range such as 10.10.40.0/24").refine((a) => z.ipv4().safeParse(a.split("/")[0]).success, "Enter a real address").transform((a) => (a.includes("/") ? a : a + "/32")),
    unsigned: z.boolean().default(false), renew: z.boolean().optional(),
  }).strict()).max(200),
  /** The hotel's own devices and staff that sign in with a name (802.1X). Left out: as they were. */
  accounts: z.array(z.object({ id: z.string().max(32).optional(), name: z.string().trim().regex(/^[A-Za-z0-9._-]{1,40}$/, "Use letters, numbers, dots and dashes for a sign-in name, without spaces"), vlan,
    /** With it, the password is also this device's own Wi-Fi password, WPA3 included. */
    mac: mac.nullish(),
    /** Null goes back to the password. Anything else leaves its certificate as it is. */
    cert: z.object({}).nullish(), renew: z.boolean().optional(),
    /** Only shown. Whose device it is never changes. */
    who: z.string().max(200).optional() }).strict()).max(2000).optional(),
  /** The hotel's own domain name for Passpoint. Null turns it off. Left out: as it was. */
  passpoint: z.string().trim().toLowerCase().max(100).regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, "Enter a domain name such as wifi.hotel.com").nullish(),
}).strict().refine((s) => !s.on || s.ssid, "Enter the name of the Wi-Fi").refine((s) => !s.on || s.planId, "Choose a plan for guests")
  // Without it a guest's sign-in on another Wi-Fi that asks us, such as the staff's, would land on that network.
  .refine((s) => !s.passpoint || s.vlans.guests !== null, "Choose the network guests go to before turning Passpoint on");
type Client = { id: string; name: string; address: string; unsigned: boolean; secret: string };
export type Account = { id: string; name: string; vlan: number | null; mac?: string; password: string; cert?: { serial: string; until: number; left?: { by: string; at: number; note: string } };
  /** The person who added it with a company account. */
  who?: { email: string; sub: string } };
/** `apple` is the same without the hotel's own certificate. It is missing on an older gateway. */
export type DeviceCertificate = { serial: string; until: number; file: string; apple?: string; password: string };
export type AccessSettings = Omit<z.infer<typeof settingsBody>, "clients" | "accounts"> & { clients: Client[]; accounts: Account[]; staff?: StaffSettings };
export const NO_ACCESS: AccessSettings = { on: false, ssid: "", planId: null, tv: true, vlans: { guests: null, tvs: null, allowed: null, unknown: null }, clients: [], accounts: [] };
export type AccessSetup = { on: boolean; ssid: string; clients: { name: string; address: string; secret: string; unsigned: boolean }[]; keys: { id: string; key: string; vlan: number | null }[]; devices: { mac: string; vlan: number | null }[]; unknown: number | null; accounts: (Omit<Account, "cert" | "who"> & { cert?: string })[]; passpoint?: string };
export type AccessAnswer = { n: number; at: number; mac: string | null; from: string; ok: boolean; why: string; id?: string; account?: string; vlan?: number | null };
export type AccessStatus = { on: boolean; listening: boolean; error: string | null; keys: number; n: number; answers: AccessAnswer[]; signIn?: { on: boolean; up: boolean; error: string | null; server: string; ca: string | null; print: string | null } };

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789", LEASE_WAIT = 20_000, RESEND = 10 * 60_000;
export const newSecret = (length = 32) => Array.from({ length }, () => LETTERS[randomInt(LETTERS.length)]).join("");
/** A Wi-Fi password can be guessed at away from the hotel, unlike a code typed on the sign-in page, so it is longer. */
const KEY_LENGTH = 12;
const DAY = 86_400_000, SOON = 30;

/** Guests' access codes as their own Wi-Fi password, and VLANs for the hotel's devices. */
export class RoomWifi {
  private last = { hash: "", at: 0 };
  private seen = 0;
  private closed = false;
  /** Phones that took a Passpoint file, by code. On that Wi-Fi they show another address, and are still the same phone. */
  private moving = new Map<string, Set<string>>();
  private rooms = new Map<string, Promise<{ name: string; key: string } | null>>();
  constructor(private readonly app: FastifyInstance, private readonly devices: () => Promise<{ mac?: string | null }[]>) {}
  settings = async (): Promise<AccessSettings> => ({ ...NO_ACCESS, ...(await this.app.wifi.accessSettings()) });
  codeLength = async () => ((await this.settings()).on ? KEY_LENGTH : undefined);

  private async setup(s: AccessSettings): Promise<AccessSetup> {
    const base = { on: s.on, ssid: s.ssid, unknown: s.vlans.unknown, clients: s.clients.map(({ name, address, secret, unsigned }) => ({ name, address, secret, unsigned })) };
    if (!s.on) return { ...base, keys: [], devices: [], accounts: [] };
    const now = new Date(), [codes, plans, areas, allowed, tvs] = await Promise.all([this.app.wifi.listCodes({ limit: 10_000 }), this.app.wifi.listPlans(), this.app.wifi.areas(), this.app.wifi.allowedDevices(), this.devices().catch(() => null)]);
    if (!tvs) this.app.log.warn("The TV list could not be read for device access");
    const plan = new Map(plans.map((p) => [p.id, p]));
    const place = (c: WifiCode) => { const net = areas.find((a) => c.areaIds.includes(a.id))?.bindings.find((b) => /^vlan\d+$/.test(b.network ?? ""))?.network; return net ? Number(net.slice(4)) : s.vlans.guests; };
    const works = codes.filter((c) => { const p = plan.get(c.planId); return p?.active && c.code.length >= 8 && ["unused", "active"].includes(codeStatus(c, p, now)) && !(c.validFrom && c.validFrom > now); });
    for (const id of this.moving.keys()) if (!works.some((c) => c.id === id)) this.moving.delete(id);
    const listed = new Map<string, number | null>();
    for (const d of tvs ?? []) if (d.mac) listed.set(d.mac.toLowerCase(), s.vlans.tvs);
    for (const d of allowed) listed.set(d.mac, s.vlans.allowed);
    return { ...base, keys: works.map((c) => ({ id: c.id, key: c.code, vlan: place(c) })), devices: [...listed].map(([mac, v]) => ({ mac, vlan: v })), accounts: s.accounts.map(({ cert, who: _, ...a }) => ({ ...a, ...(cert && { cert: cert.serial }) })), ...(s.passpoint && { passpoint: s.passpoint }) };
  }
  /** Certificates that run out within a month. A new one takes its device off this list. */
  readonly review: ReviewSource = {
    id: "certificate", name: "Device certificates", needs: "network.manage", kind: "service",
    list: async () => ({ past: [], items: (await this.settings()).accounts.flatMap((a): ReviewItem[] => {
      // Their owners renew these by themselves, by signing in again.
      const days = a.cert && !a.who ? Math.ceil((a.cert.until - Date.now()) / DAY) : Infinity;
      if (days > SOON) return [];
      return [{ id: a.id, product: "gateway", level: "warning", at: a.cert!.until - SOON * DAY, title: `${a.name}: its certificate ${days <= 0 ? "has ended" : `ends in ${days} ${days === 1 ? "day" : "days"}`}`,
        detail: "Make a new one under Wi-Fi keys and device access and install it. Without one the device can't sign in.", facts: [{ label: "Until", value: new Date(a.cert!.until).toISOString().slice(0, 10) }],
        choices: [{ id: "leave", label: "Let it run out", does: "The device can’t sign in after that day. It leaves this list." }], ...(a.cert!.left && { settled: a.cert!.left }), alert: days <= 0 ? "A device certificate has ended" : "A device certificate ends soon" }];
    }) }),
    decide: async (id, choice, who, note) => {
      if (choice !== "leave") throw new Refused(400, "Choose one of the answers shown.");
      const s = await this.settings(), cert = s.accounts.find((a) => a.id === id)?.cert;
      if (!cert || cert.left) throw new Refused(409, "This is already settled. Reload the page.");
      cert.left = { by: who.name, at: Date.now(), note };
      await this.app.wifi.saveAccessSettings(s);
    },
  };
  /** Sends the gateway what changed. Repeated now and then, in case it lost its copy. */
  private syncing?: Promise<void>;
  private changed = false;
  // Never let a slow pre-checkout upload overwrite a newer key list.
  sync() {
    this.changed = true;
    return this.syncing ??= this.flush();
  }
  private async flush() {
    try {
      while (this.changed) {
        this.changed = false;
        await this.sendKeys();
      }
    } finally { this.syncing = undefined; }
  }
  private async sendKeys() {
    const s = await this.settings();
    // Never set up here. A gateway from before this feature has nothing to be told.
    if (!s.on && !s.ssid && !s.clients.length) return;
    const setup = await this.setup(s), hash = createHash("sha256").update(JSON.stringify(setup)).digest("hex");
    if (hash === this.last.hash && Date.now() - this.last.at < RESEND) return;
    await this.app.portal.putAccess?.(setup);
    this.last = { hash, at: Date.now() };
  }
  /** The Wi-Fi name and password of an occupied room. Made the first time it is asked for. */
  async forRoom(room: string) {
    const guest = await this.app.wifi.roomGuest(room);
    if (!guest?.isActive || !(guest.guestName?.trim() || guest.reservationId)) return null;
    const key = JSON.stringify([room, guest.stayId]);
    const job = this.rooms.get(key) ?? this.make(room, guest.stayId).finally(() => this.rooms.delete(key));
    this.rooms.set(key, job);
    return job;
  }
  private async make(room: string, stayId?: string) {
    const s = await this.settings();
    if (!s.on || !s.planId) return null;
    const plan = await this.app.wifi.getPlan(s.planId), now = new Date();
    if (!plan?.active) return null;
    const live = (await this.app.wifi.roomCodes(room)).find((c) => c.code.length >= 8 && codeStatus(c, plan, now) !== "expired");
    if (live) return { name: s.ssid, key: live.code };
    for (let i = 0; ; i++) {
      try {
        const [code] = await this.app.wifi.createCodes([generateCode(undefined, KEY_LENGTH)], { kind: "GUEST", planId: plan.id, createdBy: "room-wifi", note: `Room ${room}`, roomNumber: room }, stayId);
        await this.sync();
        return { name: s.ssid, key: code.code };
      } catch (error) { if (!(error instanceof DuplicateCodeError) || i >= 4) throw error; }
    }
  }

  /** What a phone that is online with a code needs to join by itself from now on. Null when this hotel or this code can't. */
  async passpoint(session: { mac: string; codeId: string | null }) {
    const s = await this.settings();
    if (!s.on || !s.passpoint || !session.codeId) return null;
    const code = await this.app.wifi.getCode(session.codeId);
    // The gateway takes no other codes for this. A code made for one device can't be used by the phone's second address.
    if (!code || !/^[A-Za-z0-9-]{8,63}$/.test(code.code) || (await usedUp(this.app.wifi, code, ""))) return null;
    return { domain: s.passpoint, name: s.ssid, user: `${code.id}@${s.passpoint}`, password: code.code, moves: () => { this.moving.set(code.id, (this.moving.get(code.id) ?? new Set()).add(session.mac)); } };
  }

  /** Signs in the devices the gateway let onto the Wi-Fi since the last look. */
  async watch(wait = 0) {
    const status = await this.app.portal.access?.(this.seen, wait);
    if (!status) return;
    const fresh = new Map(status.answers.filter((a) => a.ok && a.id && a.mac && (a.n > this.seen || status.n < this.seen) && Date.now() - a.at < 10 * 60_000).map((a) => [a.mac!, { id: a.id!, passpoint: a.why === "passpoint" }]));
    this.seen = status.n;
    // In turn for one code, so two devices can't both take its last place.
    const byCode = new Map<string, [string, boolean][]>();
    for (const [mac, { id, passpoint }] of fresh) byCode.set(id, [...(byCode.get(id) ?? []), [mac, passpoint]]);
    await Promise.all([...byCode].map(async ([id, macs]) => { for (const [mac, passpoint] of macs) await this.join(mac, id, passpoint).catch((error: unknown) => this.app.log.error({ error }, "A device on the guest Wi-Fi could not be signed in")); }));
  }
  private async join(mac: string, codeId: string, passpoint: boolean) {
    const { wifi, portal } = this.app, code = await wifi.getCode(codeId), plan = code && (await wifi.getPlan(code.planId));
    if (!code || !plan || (await wifi.deviceRules()).some((r) => r.mac === mac && r.blocked && !(r.until && r.until <= new Date()))) return;
    let ip: string | null = null;
    // Joining comes a moment before the device asks for its address.
    for (const end = Date.now() + LEASE_WAIT; !(ip = (await portal.ipOf?.(mac)) ?? null) && Date.now() < end && !this.closed; ) await new Promise((r) => setTimeout(r, 300));
    if (!ip) return;
    const now = new Date(), area = areaFor(await wifi.areas(), ip);
    let online = await wifi.activeByCode(code.id), check = checkCode(code, plan, online, mac, now, area?.id);
    // The room is full, but one of its places is this phone's own from before it had Passpoint.
    const old = passpoint && !check.ok && check.reason === "FULL" ? online.find((s) => this.moving.get(code.id)?.has(s.mac)) : undefined;
    if (old) check = checkCode(code, plan, (online = online.filter((s) => s !== old)), mac, now, area?.id);
    if (!acceptsCode(area,code.areaIds) || !check.ok || (await usedUp(wifi, code, mac)) || online.some((s) => s.mac === mac && s.ip === ip)) return;
    if (code.kind === "GUEST" && !code.firstUsedAt) await wifi.updateCode(code.id, { firstUsedAt: now });
    if (old) { await wifi.endSession(old.id, "REPLACED", now); this.moving.get(code.id)!.delete(old.mac); }
    await wifi.startSession({ mac, ip, method: "CODE", planId: plan.id, codeId: code.id, areaId: area?.id ?? null, ...resolveRate(plan, code), startedAt: now, expiresAt: check.expiresAt });
    this.app.reconciler.kick();
  }
  /** Listens for as long as the backend runs. */
  start() {
    void (async () => {
      while (!this.closed) {
        const on = (await this.settings().catch(() => NO_ACCESS)).on;
        const ok = await Promise.resolve(on ? this.watch(8000) : undefined).then(() => true, (error: unknown) => { this.app.log.warn({ error }, "Device access is waiting for the gateway"); return false; });
        if (!on || !ok) await new Promise((r) => setTimeout(r, ok ? 15_000 : 5_000).unref());
      }
    })();
    this.app.addHook("onClose", async () => { this.closed = true; });
  }
}

declare module "fastify" { interface FastifyInstance { roomWifi?: RoomWifi } }

export function registerRoomWifi(app: FastifyInstance, devices: () => Promise<{ mac?: string | null }[]>) {
  const it = { preHandler: requirePermission("network.manage") }, keys = new RoomWifi(app, devices);
  app.decorate("roomWifi", keys);
  const shown = ({ clients, accounts, staff: _, ...s }: AccessSettings) => ({ ...s, clients: clients.map(({ secret: _, ...c }) => c), accounts: accounts.map(({ password: _, cert, who, ...a }) => ({ ...a, ...(cert && { cert: { until: cert.until } }), ...(who && { who: who.email }) })) });
  app.get("/api/wifi/access", it, async () => {
    const settings = await keys.settings(), status = settings.on ? await app.portal.access?.(0).catch(() => null) : null;
    const codes = new Map((await app.wifi.codesById([...new Set((status?.answers ?? []).flatMap((a) => a.id ?? []))])).map((c) => [c.id, c]));
    return { settings: shown(settings), status: status && { listening: status.listening, error: status.error, keys: status.keys, signIn: status.signIn ?? null,
      answers: status.answers.reverse().map(({ id, account, ...a }) => { const c = id ? codes.get(id) : undefined; return { ...a, room: c?.roomNumber ?? null, note: c && !c.roomNumber ? c.note : (account && settings.accounts.find((x) => x.id === account)?.name) || null, account: account ?? null }; }) } };
  });
  // The front desk prints this on code cards.
  app.get("/api/wifi/join", { preHandler: requirePermission("guests.manage") }, async () => { const s = await keys.settings(); return { name: s.on ? s.ssid : null }; });
  app.put("/api/wifi/access", it, async (req, reply) => {
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error).replace(/^(accounts|clients)\.\d+\.\w+: /, ""));
    const next = parsed.data;
    if (next.planId && !(await app.wifi.getPlan(next.planId))?.active) return reply.badRequest("Choose a plan that is on");
    if (new Set(next.clients.map((c) => c.address)).size !== next.clients.length) return reply.badRequest("Each address can be listed once");
    if (next.accounts && new Set(next.accounts.map((a) => a.name.toLowerCase())).size !== next.accounts.length) return reply.badRequest("Each sign-in name can be used once");
    const macs = next.accounts?.flatMap((a) => a.mac ?? []) ?? [];
    if (new Set(macs).size !== macs.length) return reply.badRequest("Each MAC address can be used once");
    const before = await keys.settings(), old = new Map(before.clients.map((c) => [c.id, c])), names = new Map(before.accounts.map((a) => [a.id, a])), secrets: Record<string, string> = {};
    const clients = next.clients.map(({ renew, ...c }) => {
      const was = c.id ? old.get(c.id) : undefined, id = was?.id ?? randomBytes(6).toString("hex");
      const secret = was && !renew ? was.secret : (secrets[id] = newSecret());
      return { ...c, id, secret };
    });
    const accounts = next.accounts?.map(({ renew, mac, cert, who: _, ...a }) => {
      const was = a.id ? names.get(a.id) : undefined, id = was?.id ?? randomBytes(6).toString("hex");
      return { ...a, ...(mac && { mac }), ...(was?.cert && cert !== null && { cert: was.cert }), ...(was?.who && { who: was.who }), id, password: was && !renew ? was.password : (secrets[id] = newSecret(20)) };
    }) ?? before.accounts;
    const saved: AccessSettings = { ...next, clients, accounts, staff: before.staff, passpoint: next.passpoint === undefined ? before.passpoint : next.passpoint };
    await app.wifi.saveAccessSettings(saved);
    try { await keys.sync(); } catch (error) { req.log.warn({ error }, "Device access saved, gateway not reached"); }
    return { settings: shown(saved), secrets };
  });
  app.post("/api/wifi/access/accounts/:id/certificate", it, async (req, reply) => {
    const id = (req.params as { id: string }).id, name = (await keys.settings()).accounts.find((a) => a.id === id)?.name;
    if (!name) return reply.notFound("It was removed. Reload the page.");
    let made: DeviceCertificate | undefined;
    try { made = await app.portal.certify?.(name); } catch (error) { req.log.warn({ error }, "No device certificate was made"); }
    if (!made) return reply.code(502).send({ message: "The gateway didn’t make a certificate. Try again in a moment." });
    // Read again: making one takes a moment, and someone may have saved the list meanwhile.
    const s = await keys.settings(), a = s.accounts.find((x) => x.id === id);
    if (!a) return reply.notFound("It was removed. Reload the page.");
    a.cert = { serial: made.serial, until: made.until };
    await app.wifi.saveAccessSettings(s);
    try { await keys.sync(); } catch (error) { req.log.warn({ error }, "Device access saved, gateway not reached"); }
    reply.header("Cache-Control", "no-store");
    return { name, until: made.until, file: made.file, apple: made.apple, password: made.password };
  });
  return keys;
}
