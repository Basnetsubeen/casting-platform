import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "../attempt-limiter.js";
import { requirePermission } from "../auth.js";
import { permissionsFor } from "../permissions.js";
import { endRoomStay } from "../portal-routes.js";
import { zodMessage } from "../zod-message.js";
import { PmsApplier } from "./apply.js";
import { PmsServiceError, type PmsClient } from "./client.js";
import { roomKey } from "./format.js";
import type { PmsSettingsRecord } from "./settings.js";
import type { PmsStore } from "./store.js";
import { PmsSync, serviceConfig } from "./sync.js";

declare module "fastify" {
  interface FastifyInstance {
    pmsClient: PmsClient;
    pmsStore: PmsStore;
    pmsApplier: PmsApplier;
    pmsSync: PmsSync;
  }
}

const UNREACHABLE = "PMS service is not reachable";
const DAY_MS = 24 * 60 * 60_000;

// Same bounds as pms-service, which validates again.
const fiasSchema = z.object({
  mode: z.enum(["connect", "listen"]),
  host: z.string().max(255),
  port: z.number().int().min(1).max(65535),
  keepAliveSec: z.number().int().min(1).max(3600),
  charset: z.enum(["utf-8", "windows-1252"]),
});
const ohipSchema = z.object({
  gatewayUrl: z.string().url().max(500).refine((u) => /^https:\/\//i.test(u), "must be an https URL"),
  clientId: z.string().min(1).max(500),
  clientSecret: z.string().max(500).optional(), // blank or missing keeps the stored secret
  appKey: z.string().min(1).max(500),
  hotelId: z.string().min(1).max(100),
  pollSec: z.number().int().min(5).max(86_400),
  /** Needed to put charges on a room bill. */
  transactionCode: z.string().trim().max(20).optional(),
  cashierId: z.string().trim().max(20).optional(),
});
const common = {
  nameFormat: z.string().trim().min(1).max(100).optional(),
  welcomeSentence: z.string().trim().min(1).max(200).optional(),
  ignoreZeros: z.boolean().optional(),
  guestBill: z.enum(["off", "view", "checkout"]).optional(),
  roomStatus: z.boolean().optional(),
};
const configBody = z.discriminatedUnion("adapter", [
  z.object({ adapter: z.literal("manual"), ...common }),
  z.object({ adapter: z.literal("webhook"), ...common }),
  z.object({ adapter: z.literal("fias"), fias: fiasSchema, ...common }),
  z.object({ adapter: z.literal("ohip"), ohip: ohipSchema, ...common }),
]);
type ConfigBody = z.infer<typeof configBody>;

const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => z.string().trim().max(max).nullable().default(null);
const guestSchema = z.object({
  title: optional(40),
  firstName: optional(100),
  lastName: text(100),
  language: optional(20),
  bookingLocale: optional(20),
  bookingCountry: optional(2),
  vip: optional(20),
}).transform(({ bookingLocale, bookingCountry, ...guest }) => ({
  ...guest,
  language: guest.language || bookingLocale ||
    (bookingCountry && /^[a-z]{2}$/i.test(bookingCountry) ? "und-" + bookingCountry.toUpperCase() : null),
}));
// Resync events are not accepted: a webhook can't send a complete snapshot safely.
const webhookEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("checkIn"), room: text(20), reservationId: text(100), guest: guestSchema, arrival: optional(40), departure: optional(40) }),
  z.object({ type: z.literal("checkOut"), room: text(20), reservationId: text(100) }),
  z.object({ type: z.literal("guestChange"), room: text(20), reservationId: text(100), guest: guestSchema }),
  z.object({ type: z.literal("roomMove"), fromRoom: text(20), toRoom: text(20), reservationId: text(100) }),
]);

/** The body applied over the stored settings, or null when OHIP has no usable secret. */
function merge(stored: PmsSettingsRecord, b: ConfigBody): PmsSettingsRecord | null {
  const next: PmsSettingsRecord = {
    ...stored,
    adapter: b.adapter,
    nameFormat: b.nameFormat ?? stored.nameFormat,
    welcomeSentence: b.welcomeSentence ?? stored.welcomeSentence,
    ignoreZeros: b.ignoreZeros ?? stored.ignoreZeros,
    guestBill: b.guestBill ?? stored.guestBill,
    roomStatus: b.roomStatus ?? stored.roomStatus,
  };
  if (b.adapter === "fias") next.fias = b.fias;
  if (b.adapter === "ohip") {
    const { clientSecret, ...ohip } = b.ohip;
    next.ohip = ohip;
    // The stored secret goes only to the gateway and client it was entered for.
    const sameTarget = stored.ohip?.gatewayUrl === ohip.gatewayUrl && stored.ohip?.clientId === ohip.clientId;
    next.ohipSecret = clientSecret?.trim() ? clientSecret : sameTarget ? stored.ohipSecret : undefined;
    if (!next.ohipSecret) return null;
  }
  return next;
}

/** Settings as the console sees them: secrets become booleans. */
function publicView(s: PmsSettingsRecord) {
  return {
    adapter: s.adapter,
    ...(s.fias && { fias: s.fias }),
    ...(s.ohip && { ohip: s.ohip }),
    clientSecretSet: Boolean(s.ohipSecret),
    webhookTokenSet: Boolean(s.webhookTokenHash),
    nameFormat: s.nameFormat,
    welcomeSentence: s.welcomeSentence,
    ignoreZeros: s.ignoreZeros,
    guestBill: s.guestBill ?? "off",
    roomStatus: s.roomStatus ?? false,
  };
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();

function tokenMatches(header: string | undefined, storedHex: string | undefined) {
  const token = /^Bearer\s+(\S+)$/i.exec(header ?? "")?.[1];
  if (!token || !storedHex) return false;
  const want = Buffer.from(storedHex, "hex");
  const got = sha256(token);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Decorates the PMS client, store, applier and sync loop, and registers the PMS routes. */
export function wirePms(app: FastifyInstance, deps: { client: PmsClient; store: PmsStore; rotatePairing: (room: string) => Promise<void> }) {
  const { client, store } = deps;
  const applier = new PmsApplier(store, { endStay: (room) => endRoomStay(app, room), rotatePairing: deps.rotatePairing }, async () => {
    const s = await store.settings();
    return { nameFormat: s.nameFormat, ignoreZeros: s.ignoreZeros };
  });
  app.decorate("pmsClient", client);
  app.decorate("pmsStore", store);
  app.decorate("pmsApplier", applier);
  app.decorate("pmsSync", new PmsSync(client, applier, store, { info: (m) => app.log.info(m), warn: (m) => app.log.warn(m) }));
  registerPmsRoutes(app);
}

function registerPmsRoutes(app: FastifyInstance) {
  const webhookFailures = new AttemptLimiter(10, 10 * 60_000);

  app.get("/api/pms/config", { preHandler: requirePermission("config.manage") }, async () => publicView(await app.pmsStore.settings()));

  app.put("/api/pms/config", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const parsed = configBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const next = merge(await app.pmsStore.settings(), parsed.data);
    if (!next) return reply.badRequest("Enter the OHIP client secret");
    await app.pmsStore.saveSettings(next);
    let warning: string | undefined;
    try {
      await app.pmsSync.pushConfig();
    } catch (err) {
      warning = err instanceof PmsServiceError ? `Saved, but the PMS service refused it: ${err.message}` : "Saved, but the PMS service is not reachable";
    }
    return { ...publicView(next), ...(warning && { warning }) };
  });

  app.post("/api/pms/test", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const parsed = configBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    if (parsed.data.adapter === "manual" || parsed.data.adapter === "webhook") return reply.badRequest("Nothing to test for this interface");
    const next = merge(await app.pmsStore.settings(), parsed.data);
    if (!next) return reply.badRequest("Enter the OHIP client secret");
    try {
      return await app.pmsClient.test(serviceConfig(next));
    } catch (err) {
      return { ok: false, message: err instanceof PmsServiceError ? err.message : UNREACHABLE };
    }
  });

  app.post("/api/pms/resync", { preHandler: requirePermission("config.manage") }, async (_req, reply) => {
    try {
      await app.pmsClient.resync();
    } catch (err) {
      if (err instanceof PmsServiceError && err.status === 409) return reply.conflict(err.message);
      return reply.serviceUnavailable(UNREACHABLE);
    }
    return reply.code(202).send();
  });

  app.get("/api/pms/status", { preHandler: requirePermission("system.view") }, async () => {
    const s = await app.pmsStore.settings();
    const newest = (await app.pmsStore.recentEvents(1))[0]?.at ?? null;
    const lastEventAt = newest?.toISOString() ?? null;
    if (s.adapter === "manual") return { adapter: "manual", state: "off", message: null, lastEventAt, lastResyncAt: null };
    if (s.adapter === "webhook") {
      // Only the webhook writes events while it is selected, so the newest row is the last call.
      const live = newest && Date.now() - newest.getTime() < DAY_MS;
      return { adapter: "webhook", state: live ? "connected" : "off", message: live ? null : "Waiting for webhook calls", lastEventAt, lastResyncAt: null };
    }
    try {
      return { ...(await app.pmsClient.status()), adapter: s.adapter };
    } catch {
      return { adapter: s.adapter, state: "error", message: UNREACHABLE, lastEventAt, lastResyncAt: null };
    }
  });

  app.get("/api/pms/events", { preHandler: requirePermission("system.view") }, async (req, reply) => {
    const names = permissionsFor(req.account!.role).includes("guests.manage");
    const q = z.object({ room: z.string().trim().max(20).optional() }).safeParse(req.query);
    if (!q.success) return reply.badRequest(zodMessage(q.error));
    const { ignoreZeros } = await app.pmsStore.settings();
    const key = q.data.room ? roomKey(q.data.room, ignoreZeros) : "";
    // shortcut: a room filter scans the newest 2000 rows; enough for 30 days of one room's events.
    const rows = key
      ? (await app.pmsStore.recentEvents(2000, key)).filter((r) => r.room != null && roomKey(r.room, ignoreZeros) === key).slice(0, 200)
      : await app.pmsStore.recentEvents(200);
    // Names are never stored: show the room's current guest only while that reservation is still in it.
    const rooms = new Map((await app.pmsStore.rooms()).map((r) => [roomKey(r.roomNumber, ignoreZeros), r]));
    return rows.map((r) => {
      const room = r.room == null ? undefined : rooms.get(roomKey(r.room, ignoreZeros));
      const here = names && r.reservationId != null && room?.reservationId === r.reservationId;
      return { ...r, guestName: here ? room!.guestDisplayName : null };
    });
  });

  app.post("/api/pms/webhook/token", { preHandler: requirePermission("config.manage") }, async () => {
    const token = randomBytes(32).toString("base64url");
    const s = await app.pmsStore.settings();
    await app.pmsStore.saveSettings({ ...s, webhookTokenHash: sha256(token).toString("hex") });
    return { token };
  });

  app.post("/api/pms/webhook", { bodyLimit: 16_384 }, async (req, reply) => {
    if (webhookFailures.blocked(req.ip)) return reply.tooManyRequests("Too many failed attempts. Try again later.");
    const s = await app.pmsStore.settings();
    if (!tokenMatches(req.headers.authorization, s.webhookTokenHash)) {
      webhookFailures.fail(req.ip);
      return reply.unauthorized("Invalid or missing token");
    }
    if (s.adapter !== "webhook") return reply.forbidden("The webhook interface is not enabled");
    const parsed = webhookEvent.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid PMS event"); // fixed: never echo the body
    // Applying is idempotent, so a failure asks the sender to retry.
    if ((await app.pmsApplier.apply(parsed.data)) === "ERROR") return reply.serviceUnavailable("The event could not be applied; retry later");
    return reply.code(202).send();
  });
}
