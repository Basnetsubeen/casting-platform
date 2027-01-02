import { acceptsCode, areaFor, money, passwordNow, priceAfter, promoWorks, type Area, type Way } from "./areas.js";
import { BrandPages, BrandTickets, type Reach } from "./brand-page.js";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { activeGuestSession } from "./iptv/guest-access.js";
import { getIptvSettings } from "./iptv/settings.js";
import { z } from "zod";
import { zodMessage } from "./zod-message.js";
import {
  CODE_MESSAGES,
  DEFAULT_PORTAL_SETTINGS,
  checkCode,
  codeStatus,
  generateCode,
  normalizeCode,
  resolveRate,
  surnameMatches,
  termsExpiry,
  type PortalSettings,
  type WifiCode,
  type WifiPlan,
  usedUp,
} from "./wifi.js";
import { limitsFor } from "./fair-use.js";
import { DuplicateCodeError, StayEndedError } from "./wifi-store.js";
import { hotelWebsite } from "./hotel-website.js";
import { androidPasspoint, applePasspoint } from "./passpoint.js";

const signinBody = z.discriminatedUnion("method", [
  z.object({ method: z.literal("terms") }),
  z.object({ method: z.literal("sms"), code: z.string().trim().max(20) }),
  z.object({ method: z.literal("code"), code: z.string().min(1).max(40) }),
  z.object({ method: z.literal("room"), room: z.string().max(20), surname: z.string().max(80),
    planId: z.string().max(64).optional(), promo: z.string().max(40).optional(), agreedCents: z.number().int().min(0).optional() }),
]);

declare module "fastify" {
  interface FastifyInstance {
    iptvEnded?: (room: string) => void;
    /** Closes whatever is cast in a room. Unset where there is no device manager. */
    castEnded?: (room: string) => Promise<unknown>;
  }
}

// Same answer for every miss, so the form can't be used to find out who is in which room.
const ROOM_NO_MATCH = "We couldn't match that room number and surname. Check them, or ask the front desk.";

const MAX_FAILED_CODES = 10;
const FAIL_WINDOW_MS = 10 * 60_000;

/** Checkout: close what the guest left on the TV, and revoke the room's sign-in code so the reconciler disconnects its devices. */
export async function endRoomStay(app: FastifyInstance, roomNumber: string): Promise<void> {
  app.iptvEnded?.(roomNumber);
  // A Chromecast that can't be reached must not hold up a checkout.
  void app.castEnded?.(roomNumber).catch((error: unknown) => app.log.warn({ error }, "The TV of a room that checked out could not be cleared"));
  const codes = await app.wifi.roomCodes(roomNumber);
  const now = new Date();
  for (const c of codes) await app.wifi.updateCode(c.id, { revokedAt: now });
  // The database trigger may already have revoked the codes. Push both
  // the new allowlist and the room password list even in that case.
  app.reconciler.kick();
  void app.roomWifi?.sync().catch(error => app.log.warn({ error }, "Room Wi-Fi key refresh will retry"));
}

const liveStayCode = async (app: FastifyInstance, room: string, plan: WifiPlan, now: Date) =>
  (await app.wifi.roomCodes(room)).find((c) => c.planId === plan.id && codeStatus(c, plan, now) !== "expired");

async function newStayCode(app: FastifyInstance, room: string, plan: WifiPlan, stayId?: string): Promise<WifiCode> {
  for (let i = 0; ; i++) {
    try {
      const [code] = await app.wifi.createCodes([generateCode(undefined, await app.roomWifi?.codeLength())], {
        kind: "GUEST",
        planId: plan.id,
        createdBy: "room-signin",
        note: `Room ${room}`,
        roomNumber: room,
      }, stayId);
      return code;
    } catch (error) {
      if (!(error instanceof DuplicateCodeError) || i >= 4) throw error;
    }
  }
}

export async function portalSettings(app: FastifyInstance): Promise<PortalSettings> {
  return { ...DEFAULT_PORTAL_SETTINGS, ...(await app.wifi.getPortalSettings()) };
}

/** What someone at this address sees and may do: their area's rules, or the hotel's when no area covers them. */
export async function signInFor(app: FastifyInstance, ip: string) {
  const settings = await portalSettings(app), area: Area | undefined = areaFor(await app.wifi.areas(), ip);
  const page = area?.portalId ? (await app.wifi.portals()).find((p) => p.id === area.portalId) : undefined;
  const on = async (id: string | null) => { const p = id ? await app.wifi.getPlan(id) : null; return p?.active ? [p] : []; };
  const free = area?.freePlanId ? await app.wifi.getPlan(area.freePlanId) : await app.wifi.freePlan();
  const roomPlans = (await Promise.all((area ? area.roomPlanIds : [settings.roomPlanId]).map(on))).flat();
  const textCountries = area?.methods.includes("sms") ? (await app.texts?.countries()) ?? [] : [];
  const allows = (m: Way) => (m === "sms" ? textCountries.length > 0 : area ? area.methods.includes(m) : m === "terms" ? settings.methodTerms : m === "room" ? settings.methodRoom : settings.methodCode);
  return {
    area, free: free?.active ? free : null, roomPlans, currency: settings.currency, allows,
    page: { ...settings, ...page?.design, methodSms: allows("sms") && !!free?.active, textCountries, methodTerms: allows("terms"), methodCode: allows("code"), methodRoom: allows("room") && roomPlans.length > 0 },
  };
}

/**
 * Public routes the guest portal page calls before the guest is online. The guest is identified
 * by the MAC portal-service knows for the request's source IP; nothing personal is stored.
 */
export function registerPortalRoutes(app: FastifyInstance, db?: PrismaClient, reach?: Reach) {
  const brandPages = new BrandPages(reach), tickets = new BrandTickets();
  /** `signInFor`, with our own ways closed while the brand's page answers and only the chosen one open while it doesn't. */
  const waysAt = async (ip: string, finishing = false) => {
    const s = await signInFor(app, ip), brand = s.area?.brand;
    if (!brand) return { ...s, brand: false };
    const up = (await brandPages.up(brand.url)) && !(finishing && brandPages.wasDown(brand.url));
    const allows = (m: Way) => !up && m === (brand.fallback === "free" ? "terms" : "code");
    return { ...s, brand: up, allows, page: { ...s.page, methodTerms: allows("terms"), methodCode: allows("code"), methodRoom: false, methodSms: false } };
  };

  // shortcut: in-memory, resets on restart; fine for one gateway.
  const failures = new Map<string, number[]>();
  const recentFailures = (ip: string, now: number) => {
    const list = (failures.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
    failures.set(ip, list);
    return list;
  };

  const isBlocked = async (mac: string) => (await app.wifi.deviceRules()).some((r) => r.mac === mac && r.blocked && !(r.until && r.until <= new Date()));
  const identify = async (ip: string, reply: FastifyReply): Promise<string | null> => {
    let mac: string | null = null;
    try {
      mac = await app.portal.lookup(ip);
    } catch (error) {
      app.log.error({ error }, "portal-service lookup failed");
    }
    if (!mac) reply.badRequest("We couldn't identify your device. Reconnect to the Wi-Fi and try again.");
    else if (await isBlocked(mac)) {
      reply.forbidden("This device can't use the Wi-Fi. Ask the front desk.");
      return null;
    }
    return mac;
  };

  // One purchase at a time per room, so two devices buying together make one code and one charge.
  // shortcut: in-memory, enough for the one API process an appliance runs.
  const buying = new Map<string, Promise<unknown>>();
  const inTurn = <T,>(room: string, work: () => Promise<T>): Promise<T> => {
    const mine = (buying.get(room) ?? Promise.resolve()).then(work, work);
    const settled = mine.catch(() => undefined).then(() => { if (buying.get(room) === settled) buying.delete(room); });
    buying.set(room, settled);
    return mine;
  };

  app.get("/api/portal/config", async (req,reply) => {
    reply.header("Cache-Control","private, no-store");
    const { page, free, roomPlans, area, brand } = await waysAt(req.ip);
    return {
      ...page,
      brand,
      websiteUrl: area?.stayOnPage ? null : area?.landingUrl ?? (db ? await hotelWebsite(db) : null),
      remember: !!area?.rememberDays,
      plans: page.methodRoom ? roomPlans.map(({ id, name, description, priceCents, durationMinutes, downKbps }) => ({ id, name, description, priceCents, durationMinutes, downKbps })) : [],
      freePlan: free ? { name: free.name, durationMinutes: free.durationMinutes, downKbps: free.downKbps, upKbps: free.upKbps } : null,
    };
  });

  /** Signs a remembered device back in. Only free sign-ins: codes and room plans end when they end. */
  app.post("/api/portal/return", async (req) => {
    const { area, free, allows } = await waysAt(req.ip), now = new Date();
    if (!area?.rememberDays || !free || !allows("terms")) return { online: false };
    const mac = await app.portal.lookup(req.ip).catch(() => null), last = mac ? await app.wifi.lastSession(mac, area.id) : null;
    if (!mac || last?.method !== "TERMS" || last.planId !== free.id || last.endReason === "DISCONNECTED" || now.getTime() - last.startedAt.getTime() > area.rememberDays * 86_400_000 || (await isBlocked(mac))) return { online: false };
    const expiresAt = termsExpiry(free, now);
    await app.wifi.startSession({ mac, ip: req.ip, method: "TERMS", planId: free.id, codeId: null, areaId: area.id, ...resolveRate(free), startedAt: now, expiresAt });
    app.reconciler.kick();
    return { online: true, planName: free.name, expiresAt, downKbps: free.downKbps };
  });

  // ---- The brand's own page ----
  app.post("/api/portal/brand/start", async (req, reply) => {
    const parsed = z.object({ back: z.string().max(200).regex(/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Open the sign-in page again.");
    const { area, brand } = await waysAt(req.ip);
    if (!brand) return reply.conflict("Sign in on this page instead.");
    const mac = await identify(req.ip, reply);
    if (!mac) return;
    return { url: tickets.ask({ url: area!.brand!.url, key: area!.brand!.key! }, { ip: req.ip, mac, areaId: area!.id }, parsed.data.back) };
  });
  app.post("/api/portal/brand", async (req, reply) => {
    const parsed = z.object({ nonce: z.string().max(64), plan: z.string().max(64).default(""), exp: z.coerce.number().int(), sig: z.string().max(128) }).strict().safeParse(req.body);
    const { area, free, roomPlans } = await signInFor(app, req.ip), now = new Date();
    if (!parsed.success || !area?.brand?.key) return reply.badRequest("Open the sign-in page again.");
    const mac = await identify(req.ip, reply);
    if (!mac) return;
    const offered = [...(free ? [free] : []), ...roomPlans], plan = parsed.data.plan ? offered.find((p) => p.id === parsed.data.plan) : offered[0];
    if (!plan || !tickets.accept(area.brand.key, { ip: req.ip, mac, areaId: area.id }, parsed.data)) return reply.badRequest("That sign-in is no longer valid. Try again.");
    const expiresAt = termsExpiry(plan, now);
    const session = await app.wifi.startSession({ mac, ip: req.ip, method: "TERMS", planId: plan.id, codeId: null, areaId: area.id, ...resolveRate(plan), startedAt: now, expiresAt });
    app.experience?.begin("wifi", session.id);
    app.reconciler.kick();
    return { online: true, planName: plan.name, expiresAt, downKbps: plan.downKbps };
  });

  app.get("/api/portal/assets/:id", async (req, reply) => {
    const asset = await app.wifi.getAsset((req.params as { id: string }).id);
    if (!asset) return reply.notFound("Image not found");
    return reply.type(asset.mime).header("cache-control", "public, max-age=86400").send(asset.data);
  });

  app.get("/api/portal/status", async (req) => {
    const session = await activeGuestSession(app, req.ip);
    if (!session) return { online: false };
    const plan = await app.wifi.getPlan(session.planId), limit = (await limitsFor(app.wifi, [session], new Date())).get(session.id)!;
    return {
      online: true,
      planName: plan?.name ?? "",
      expiresAt: session.expiresAt,
      downKbps: limit.downKbps,
      upKbps: limit.upKbps,
      /** The guest's own allowance. Null when there is none. */
      data: limit.dataMb === null ? null : { usedMb: Math.floor(limit.usedBytes! / 1_000_000), totalMb: limit.dataMb, per: plan?.dataPer ?? "DAY", slowed: limit.reason === "data" },
      liveTv: !!db && session.method === "CODE" && (await getIptvSettings(db)).phoneLiveTv,
      passpoint: !!(await app.roomWifi?.passpoint(session)),
    };
  });

  /** A file that lets this phone join by itself, encrypted, for the rest of the stay. It holds the guest's own code, so only their phone gets it. */
  app.get("/api/portal/passpoint", async (req, reply) => {
    const kind = z.object({ kind: z.enum(["apple", "android"]) }).safeParse(req.query);
    if (!kind.success) return reply.badRequest("Open this from your phone.");
    const session = await activeGuestSession(app, req.ip), mine = session && (await app.roomWifi?.passpoint(session));
    if (!mine) return reply.forbidden("Sign in to the Wi-Fi with your room or a code first.");
    const ca = (await app.portal.access?.(0).catch(() => null))?.signIn?.ca;
    if (!ca) return reply.serviceUnavailable("This isn’t ready yet. Try again in a minute.");
    mine.moves();
    const file = { ...mine, ca, until: session.expiresAt };
    reply.header("Cache-Control", "private, no-store");
    if (kind.data.kind === "apple") return reply.type("application/x-apple-aspen-config").send(applePasspoint(file));
    // Android refuses it with a file name.
    return reply.header("Content-Transfer-Encoding", "base64").type("application/x-wifi-config").send(androidPasspoint(file));
  });

  app.post("/api/portal/sms", async (req, reply) => {
    const parsed = z.object({ country: z.string().length(2), number: z.string().max(40) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Enter your mobile number.");
    const { page, free, allows } = await waysAt(req.ip);
    if (!allows("sms") || !free) return reply.forbidden("This sign-in option is turned off.");
    const mac = await identify(req.ip, reply);
    if (!mac) return;
    const refused = await app.texts!.ask(mac, parsed.data.country, parsed.data.number, (code) => `${code} is your Wi-Fi code for ${page.hotelName}. It works for 10 minutes.`);
    return refused ? reply.code(refused.status).send({ statusCode: refused.status, message: refused.message }) : reply.code(204).send();
  });

  app.post("/api/portal/signin", async (req, reply) => {
    const parsed = signinBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { area, free, roomPlans, currency, allows } = await waysAt(req.ip, true);
    const now = new Date(), areaId = area?.id ?? null;

    if (parsed.data.method === "terms" || parsed.data.method === "sms") {
      if (!allows(parsed.data.method)) return reply.forbidden("This sign-in option is turned off.");
      const mac = await identify(req.ip, reply);
      if (!mac) return;
      const plan = free;
      if (!plan) return reply.serviceUnavailable("Free Wi-Fi isn't available right now. Ask the front desk.");
      if (parsed.data.method === "sms" && !app.texts!.check(mac, parsed.data.code)) return reply.badRequest("That code isn't right, or it has run out. Check the text, or ask for another.");
      const expiresAt = termsExpiry(plan, now);
      const session = await app.wifi.startSession({ mac, ip: req.ip, method: "TERMS", planId: plan.id, codeId: null, areaId, ...resolveRate(plan), startedAt: now, expiresAt });
      app.experience?.begin("wifi",session.id);
      app.reconciler.kick();
      return { online: true, planName: plan.name, expiresAt, downKbps: plan.downKbps };
    }

    if (!allows(parsed.data.method) || (parsed.data.method === "room" && !roomPlans.length && !area?.vip.length)) return reply.forbidden("This sign-in option is turned off.");
    const tries = recentFailures(req.ip, now.getTime());
    if (tries.length >= MAX_FAILED_CODES) {
      return reply.tooManyRequests("Too many tries. Wait a few minutes or ask the front desk.");
    }
    // Counted before any await, so guesses sent all at once can't slip past the limit;
    // given back if the code works.
    const attempt = now.getTime();
    tries.push(attempt);
    const fail = (message: string) => reply.badRequest(message);

    let code: WifiCode | null;
    let stayId: string | undefined;
    let plan: WifiPlan | null;
    let mac: string | null = null;
    const forgive = () => {
      const list = failures.get(req.ip) ?? [];
      if (list.includes(attempt)) list.splice(list.indexOf(attempt), 1);
    };
    if (parsed.data.method === "room") {
      const { planId, promo: promoText, agreedCents } = parsed.data, room = parsed.data.room.trim();
      const guest = room ? await app.wifi.roomGuest(room) : null;
      // The surname alone when the PMS or staff gave one, so a title like "MR" doesn't match.
      const known = guest?.lastName || guest?.guestName;
      if (!guest?.isActive || !known || !surnameMatches(known, parsed.data.surname)) return fail(ROOM_NO_MATCH);
      stayId = guest.stayId;
      const level = guest.vip?.trim().toLowerCase(), gift = level ? area?.vip.find((v) => v.level.toLowerCase() === level) : undefined;
      const given = gift ? await app.wifi.getPlan(gift.planId) : null, included = !!given?.active;
      plan = included ? given : (roomPlans.find((p) => p.id === planId) ?? (!planId && roomPlans.length === 1 ? roomPlans[0] : null));
      if (!plan) { forgive(); return fail(planId ? "That plan isn't available. Choose another." : "Choose a plan."); }
      // Identify before making a code, so a device we can't see leaves nothing behind.
      const device = (mac = await identify(req.ip, reply));
      if (!device) return;
      const chosen = plan;
      const bought = await inTurn(room, async () => {
        const current = await app.wifi.roomGuest(room);
        if (!current?.isActive || current.stayId !== guest.stayId) throw new StayEndedError();
        // The room already has this plan: another device joins it and nothing is paid again.
        const live = await liveStayCode(app, room, chosen, now);
        if (live || included || !chosen.priceCents) return { code: live ?? (await newStayCode(app, room, chosen, guest.stayId)) };
        const wanted = promoText?.trim().toUpperCase(), promo = wanted ? (await app.wifi.promos()).find((p) => p.code === wanted && promoWorks(p, area?.id, now)) : undefined;
        if (wanted && !promo) return { refuse: "That promotion code isn't valid here." };
        const price = priceAfter(chosen, promo);
        if (agreedCents !== price) return { price };
        if (promo && !(await app.wifi.takePromo(promo.id))) return { refuse: "That promotion has been used up." };
        const code = await newStayCode(app, room, chosen, guest.stayId);
        if (price) {
          try {
            const { adapter } = await app.pmsStore.settings();
            await app.wifi.createCharge({ codeId: code.id, planId: chosen.id, planName: chosen.name, areaId, areaName: area?.name ?? "", roomNumber: room, reservationId: guest.reservationId, amountCents: price, currency,
              promo: promo?.code ?? null, state: adapter === "fias" || adapter === "ohip" ? "WAITING" : "MANUAL" });
          } catch (error) {
            await app.wifi.updateCode(code.id, { revokedAt: now }); // never free by accident
            throw error;
          }
        }
        return { code };
      }).catch(error => {
        if (error instanceof StayEndedError) return { refuse: ROOM_NO_MATCH, code: undefined, price: undefined };
        throw error;
      });
      if (bought.refuse) return fail(bought.refuse);
      if (bought.price !== undefined) {
        forgive();
        return reply.code(409).send({ statusCode: 409, message: bought.price ? `${chosen.name} costs ${money(bought.price, currency)}, added to your room bill.` : `${chosen.name} is free with this promotion.`, priceCents: bought.price });
      }
      code = bought.code!;
    } else {
      code = await app.wifi.findCode(normalizeCode(parsed.data.code));
      const shared = !code && area ? passwordNow(area, now) : null;
      if (shared && shared.text === normalizeCode(parsed.data.code)) {
        const open = await app.wifi.getPlan(area!.password!.planId);
        if (!open?.active) return fail(CODE_MESSAGES.PLAN_OFF);
        mac = await identify(req.ip, reply);
        if (!mac) return;
        forgive();
        // Everyone in the area knows it, so it counts as a free sign-in: no hotel TV on phones.
        const expiresAt = termsExpiry(open, now);
        await app.wifi.startSession({ mac, ip: req.ip, method: "TERMS", planId: open.id, codeId: null, areaId, ...resolveRate(open), startedAt: now, expiresAt });
        app.reconciler.kick();
        return { online: true, planName: open.name, expiresAt, downKbps: open.downKbps };
      }
      if (!code || !acceptsCode(area,code.areaIds)) return fail(code ? CODE_MESSAGES.WRONG_AREA : CODE_MESSAGES.UNKNOWN);
      plan = await app.wifi.getPlan(code.planId);
      if (!plan) return fail(CODE_MESSAGES.UNKNOWN);
    }
    mac ??= await identify(req.ip, reply);
    if (!mac) return;
    const check = checkCode(code, plan, await app.wifi.activeByCode(code.id), mac, now, area?.id);
    if (!check.ok) {
      if (parsed.data.method === "room" && check.reason === "FULL") {
        return fail("Your room is already using all its Wi-Fi devices. Ask the front desk to add more.");
      }
      return fail(check.message);
    }
    if (await usedUp(app.wifi, code, mac)) return fail("This code has been used by everyone it was made for. Ask the front desk for another.");

    forgive();
    if (code.kind === "GUEST" && !code.firstUsedAt) await app.wifi.updateCode(code.id, { firstUsedAt: now });
    const session = await app.wifi.startSession({
      mac,
      ip: req.ip,
      method: "CODE",
      planId: plan.id,
      codeId: code.id,
      areaId,
      ...resolveRate(plan, code),
      startedAt: now,
      expiresAt: check.expiresAt,
    }, stayId).catch(error => {
      if (error instanceof StayEndedError) return null;
      throw error;
    });
    if (!session) return fail("Access has ended. Please sign in again.");
    app.experience?.begin("wifi",session.id,undefined,code.roomNumber,undefined,stayId ?? code.stayId);
    app.reconciler.kick();
    return {
      online: true, planName: plan.name, expiresAt: check.expiresAt,
      downKbps: resolveRate(plan, code).downKbps,
      liveTv: !!db && (await getIptvSettings(db)).phoneLiveTv,
    };
  });
}
