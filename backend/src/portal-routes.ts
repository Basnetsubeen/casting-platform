import { areaFor, money, passwordNow, priceAfter, promoWorks, type Area } from "./areas.js";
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
} from "./wifi.js";
import { limitsFor } from "./fair-use.js";
import { DuplicateCodeError } from "./wifi-store.js";
import { hotelWebsite } from "./hotel-website.js";

const signinBody = z.discriminatedUnion("method", [
  z.object({ method: z.literal("terms") }),
  z.object({ method: z.literal("code"), code: z.string().min(1).max(40) }),
  z.object({ method: z.literal("room"), room: z.string().max(20), surname: z.string().max(80),
    planId: z.string().max(64).optional(), promo: z.string().max(40).optional(), agreedCents: z.number().int().min(0).optional() }),
]);

declare module "fastify" {
  interface FastifyInstance {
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
  // A Chromecast that can't be reached must not hold up a checkout.
  void app.castEnded?.(roomNumber).catch((error: unknown) => app.log.warn({ error }, "The TV of a room that checked out could not be cleared"));
  const codes = await app.wifi.roomCodes(roomNumber);
  if (codes.length === 0) return;
  const now = new Date();
  for (const c of codes) await app.wifi.updateCode(c.id, { revokedAt: now });
  app.reconciler.kick();
}

const liveStayCode = async (app: FastifyInstance, room: string, plan: WifiPlan, now: Date) =>
  (await app.wifi.roomCodes(room)).find((c) => c.planId === plan.id && codeStatus(c, plan, now) !== "expired");

async function newStayCode(app: FastifyInstance, room: string, plan: WifiPlan): Promise<WifiCode> {
  for (let i = 0; ; i++) {
    try {
      const [code] = await app.wifi.createCodes([generateCode(undefined, await app.roomWifi?.codeLength())], {
        kind: "GUEST",
        planId: plan.id,
        createdBy: "room-signin",
        note: `Room ${room}`,
        roomNumber: room,
      });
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
  const allows = (m: "terms" | "room" | "code") => (area ? area.methods.includes(m) : m === "terms" ? settings.methodTerms : m === "room" ? settings.methodRoom : settings.methodCode);
  return {
    area, free: free?.active ? free : null, roomPlans, currency: settings.currency, allows,
    page: { ...settings, ...page?.design, methodTerms: allows("terms"), methodCode: allows("code"), methodRoom: allows("room") && roomPlans.length > 0 },
  };
}

/**
 * Public routes the guest portal page calls before the guest is online. The guest is identified
 * by the MAC portal-service knows for the request's source IP; nothing personal is stored.
 */
export function registerPortalRoutes(app: FastifyInstance, db?: PrismaClient) {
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
    const { page, free, roomPlans, area } = await signInFor(app, req.ip);
    return {
      ...page,
      websiteUrl: area?.landingUrl ?? (db ? await hotelWebsite(db) : null),
      remember: !!area?.rememberDays,
      plans: page.methodRoom ? roomPlans.map(({ id, name, description, priceCents, durationMinutes, downKbps }) => ({ id, name, description, priceCents, durationMinutes, downKbps })) : [],
      freePlan: free ? { name: free.name, durationMinutes: free.durationMinutes, downKbps: free.downKbps, upKbps: free.upKbps } : null,
    };
  });

  /** Signs a remembered device back in. Only free sign-ins: codes and room plans end when they end. */
  app.post("/api/portal/return", async (req) => {
    const { area, free, allows } = await signInFor(app, req.ip), now = new Date();
    if (!area?.rememberDays || !free || !allows("terms")) return { online: false };
    const mac = await app.portal.lookup(req.ip).catch(() => null), last = mac ? await app.wifi.lastSession(mac, area.id) : null;
    if (!mac || last?.method !== "TERMS" || last.planId !== free.id || last.endReason === "DISCONNECTED" || now.getTime() - last.startedAt.getTime() > area.rememberDays * 86_400_000 || (await isBlocked(mac))) return { online: false };
    const expiresAt = termsExpiry(free, now);
    await app.wifi.startSession({ mac, ip: req.ip, method: "TERMS", planId: free.id, codeId: null, areaId: area.id, ...resolveRate(free), startedAt: now, expiresAt });
    app.reconciler.kick();
    return { online: true, planName: free.name, expiresAt, downKbps: free.downKbps };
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
    };
  });

  app.post("/api/portal/signin", async (req, reply) => {
    const parsed = signinBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { area, free, roomPlans, currency, allows } = await signInFor(app, req.ip);
    const now = new Date(), areaId = area?.id ?? null;

    if (parsed.data.method === "terms") {
      if (!allows("terms")) return reply.forbidden("This sign-in option is turned off.");
      const mac = await identify(req.ip, reply);
      if (!mac) return;
      const plan = free;
      if (!plan) return reply.serviceUnavailable("Free Wi-Fi isn't available right now. Ask the front desk.");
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
      const level = guest.vip?.trim().toLowerCase(), gift = level ? area?.vip.find((v) => v.level.toLowerCase() === level) : undefined;
      const given = gift ? await app.wifi.getPlan(gift.planId) : null, included = !!given?.active;
      plan = included ? given : (roomPlans.find((p) => p.id === planId) ?? (!planId && roomPlans.length === 1 ? roomPlans[0] : null));
      if (!plan) { forgive(); return fail(planId ? "That plan isn't available. Choose another." : "Choose a plan."); }
      // Identify before making a code, so a device we can't see leaves nothing behind.
      const device = (mac = await identify(req.ip, reply));
      if (!device) return;
      const chosen = plan;
      const bought = await inTurn(room, async () => {
        // The room already has this plan: another device joins it and nothing is paid again.
        const live = await liveStayCode(app, room, chosen, now);
        if (live || included || !chosen.priceCents) return { code: live ?? (await newStayCode(app, room, chosen)) };
        const wanted = promoText?.trim().toUpperCase(), promo = wanted ? (await app.wifi.promos()).find((p) => p.code === wanted && promoWorks(p, area?.id, now)) : undefined;
        if (wanted && !promo) return { refuse: "That promotion code isn't valid here." };
        const price = priceAfter(chosen, promo);
        if (agreedCents !== price) return { price };
        if (promo && !(await app.wifi.takePromo(promo.id))) return { refuse: "That promotion has been used up." };
        const code = await newStayCode(app, room, chosen);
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
      if (!code) return fail(CODE_MESSAGES.UNKNOWN);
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
    });
    app.experience?.begin("wifi",session.id,undefined,code.roomNumber);
    app.reconciler.kick();
    return {
      online: true, planName: plan.name, expiresAt: check.expiresAt,
      downKbps: resolveRate(plan, code).downKbps,
      liveTv: !!db && (await getIptvSettings(db)).phoneLiveTv,
    };
  });
}
