import {selectDesign} from "./wifi-schema.js";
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
import { DuplicateCodeError } from "./wifi-store.js";
import { hotelWebsite } from "./hotel-website.js";

const signinBody = z.discriminatedUnion("method", [
  z.object({ method: z.literal("terms") }),
  z.object({ method: z.literal("code"), code: z.string().min(1).max(40) }),
  z.object({ method: z.literal("room"), room: z.string().max(20), surname: z.string().max(80) }),
]);

// Same answer for every miss, so the form can't be used to find out who is in which room.
const ROOM_NO_MATCH = "We couldn't match that room number and surname. Check them, or ask the front desk.";

const MAX_FAILED_CODES = 10;
const FAIL_WINDOW_MS = 10 * 60_000;

/** Checkout: revoke the room's sign-in code so the reconciler disconnects its devices. */
export async function endRoomStay(app: FastifyInstance, roomNumber: string): Promise<void> {
  const codes = await app.wifi.roomCodes(roomNumber);
  if (codes.length === 0) return;
  const now = new Date();
  for (const c of codes) await app.wifi.updateCode(c.id, { revokedAt: now });
  app.reconciler.kick();
}

/** The stay's code: the room's live code, or a new one on the room plan. */
async function stayCode(app: FastifyInstance, room: string, plan: WifiPlan, now: Date): Promise<WifiCode> {
  const live = (await app.wifi.roomCodes(room)).find((c) => c.planId === plan.id && codeStatus(c, plan, now) !== "expired");
  if (live) return live;
  for (let i = 0; ; i++) {
    try {
      const [code] = await app.wifi.createCodes([generateCode()], {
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

  const identify = async (ip: string, reply: FastifyReply): Promise<string | null> => {
    let mac: string | null = null;
    try {
      mac = await app.portal.lookup(ip);
    } catch (error) {
      app.log.error({ error }, "portal-service lookup failed");
    }
    if (!mac) reply.badRequest("We couldn't identify your device. Reconnect to the Wi-Fi and try again.");
    return mac;
  };

  app.get("/api/portal/config", async (req,reply) => {
    reply.header("Cache-Control","private, no-store");
    const {networkDesigns,...base} = await portalSettings(app);
    const {access,...style}=selectDesign(networkDesigns ?? [],req.ip)??{};
    const settings = {...base,...style};
    if(access){
      settings.primaryMethod=access;
      settings.methodTerms &&= access==="terms";
      settings.methodRoom &&= access==="room";
      settings.methodCode &&= access==="code";
    }
    const free = await app.wifi.freePlan();
    return {
      ...settings,
      websiteUrl: db ? await hotelWebsite(db) : null,
      methodRoom: !!(settings.methodRoom && settings.roomPlanId && (await app.wifi.getPlan(settings.roomPlanId))?.active),
      freePlan: free?.active
        ? { name: free.name, durationMinutes: free.durationMinutes, downKbps: free.downKbps, upKbps: free.upKbps }
        : null,
    };
  });

  app.get("/api/portal/assets/:id", async (req, reply) => {
    const asset = await app.wifi.getAsset((req.params as { id: string }).id);
    if (!asset) return reply.notFound("Image not found");
    return reply.type(asset.mime).header("cache-control", "public, max-age=86400").send(asset.data);
  });

  app.get("/api/portal/status", async (req) => {
    const session = await activeGuestSession(app, req.ip);
    if (!session) return { online: false };
    const plan = await app.wifi.getPlan(session.planId);
    return {
      online: true,
      planName: plan?.name ?? "",
      expiresAt: session.expiresAt,
      downKbps: session.downKbps,
      upKbps: session.upKbps,
      liveTv: !!db && session.method === "CODE" && (await getIptvSettings(db)).phoneLiveTv,
    };
  });

  app.post("/api/portal/signin", async (req, reply) => {
    const parsed = signinBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const settings = await portalSettings(app);
    const access=selectDesign(settings.networkDesigns??[],req.ip)?.access;
    if(access && parsed.data.method!==access)return reply.forbidden("This sign-in option is unavailable on this network.");
    const now = new Date();

    if (parsed.data.method === "terms") {
      if (!settings.methodTerms) return reply.forbidden("This sign-in option is turned off.");
      const mac = await identify(req.ip, reply);
      if (!mac) return;
      const plan = await app.wifi.freePlan();
      if (!plan?.active) return reply.serviceUnavailable("Free Wi-Fi isn't available right now. Ask the front desk.");
      const expiresAt = termsExpiry(plan, now);
      const session = await app.wifi.startSession({ mac, ip: req.ip, method: "TERMS", planId: plan.id, codeId: null, ...resolveRate(plan), startedAt: now, expiresAt });
      app.experience?.begin("wifi",session.id);
      app.reconciler.kick();
      return { online: true, planName: plan.name, expiresAt, downKbps: plan.downKbps };
    }

    const enabled = parsed.data.method === "room" ? settings.methodRoom && !!settings.roomPlanId : settings.methodCode;
    if (!enabled) return reply.forbidden("This sign-in option is turned off.");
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
    if (parsed.data.method === "room") {
      const room = parsed.data.room.trim();
      const guest = room ? await app.wifi.roomGuest(room) : null;
      // The surname alone when the PMS or staff gave one, so a title like "MR" doesn't match.
      const known = guest?.lastName || guest?.guestName;
      if (!guest?.isActive || !known || !surnameMatches(known, parsed.data.surname)) return fail(ROOM_NO_MATCH);
      plan = await app.wifi.getPlan(settings.roomPlanId!);
      if (!plan?.active) return reply.serviceUnavailable("Room Wi-Fi isn't available right now. Ask the front desk.");
      // Identify before making a code, so a device we can't see leaves nothing behind.
      mac = await identify(req.ip, reply);
      if (!mac) return;
      code = await stayCode(app, room, plan, now);
    } else {
      code = await app.wifi.findCode(normalizeCode(parsed.data.code));
      if (!code) return fail(CODE_MESSAGES.UNKNOWN);
      plan = await app.wifi.getPlan(code.planId);
      if (!plan) return fail(CODE_MESSAGES.UNKNOWN);
    }
    mac ??= await identify(req.ip, reply);
    if (!mac) return;
    const check = checkCode(code, plan, await app.wifi.activeByCode(code.id), mac, now);
    if (!check.ok) {
      if (parsed.data.method === "room" && check.reason === "FULL") {
        return fail("Your room is already using all its Wi-Fi devices. Ask the front desk to add more.");
      }
      return fail(check.message);
    }

    const list = failures.get(req.ip) ?? [];
    if (list.includes(attempt)) list.splice(list.indexOf(attempt), 1);
    if (code.kind === "GUEST" && !code.firstUsedAt) await app.wifi.updateCode(code.id, { firstUsedAt: now });
    const session = await app.wifi.startSession({
      mac,
      ip: req.ip,
      method: "CODE",
      planId: plan.id,
      codeId: code.id,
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
