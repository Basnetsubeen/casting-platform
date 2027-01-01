import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "../attempt-limiter.js";
import { fromGuestWifi } from "../guest-network.js";
import { languageOf } from "./language.js";
import { pendingScreen, pendingScreens } from "./turnover.js";
import { personalizedWelcome } from "../pms/settings.js";
import { occupied } from "./occupied.js";
import { billState } from "./bill.js";
import { cancelOrder, orderCommand, placeOrder, roomOrders, takeBack, type Money } from "./orders.js";
import type { registerExpress } from "./express.js";
import { roomTvFor, stayKey } from "./token.js";
import type { TvStandby } from "./tv-standby.js";
import { answer, setWake, snooze, validWakeTime, wakeState } from "./wake.js";

const id = z.string().min(1).max(80);
const command = z.discriminatedUnion("type", [
  orderCommand,
  cancelOrder,
  z.object({ type: z.literal("reset-casting"), expiresAt: z.string().datetime() }).strict(),
  z.object({ type: z.literal("request"), optionId: id }).strict(),
  // Control and text-direction characters could disguise a message on the staff's screen.
  z.object({ type: z.literal("write"), text: z.string().max(600).transform((s) => s.replace(/[\p{Cc}\p{Cf}]/gu, "").trim()).pipe(z.string().min(1).max(300)) }).strict(),
  z.object({ type: z.literal("cancel"), id }).strict(),
  z.object({ type: z.literal("read"), id, reply: z.string().min(1).max(24).optional() }).strict(),
  z.object({ type: z.literal("wake"), at: z.string().datetime().nullable() }).strict(),
  z.object({ type: z.literal("snooze") }).strict(),
  z.object({ type: z.literal("answer") }).strict(),
  z.object({ type: z.literal("survey"), surveyId: id, answers: z.array(z.number().int().min(1).max(5)).min(1).max(5) }).strict(),
]);
const action = z.object({ stay: id, command }).strict();
/** Without the guest's words: this title is what alerts and the event list show. */
const WRITTEN = "Message from the guest";

/** Paired room TV: whole room state in one call, guest commands through one actions endpoint. */
export function registerTvRoom(app: FastifyInstance, db: PrismaClient, money: () => Promise<Money> = async () => ({ currency: "USD", posts: false }), wifi: (room: string) => Promise<{ name: string; key: string } | null> = async () => null,
  checkout?: ReturnType<typeof registerExpress>["forTv"], standby?: TvStandby) {
  const commands = new AttemptLimiter(60, 60_000);

  // A URL or a trusted subnet alone cannot identify a room TV.
  app.get("/api/rooms/:roomNumber/guest-experience", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { roomNumber } = req.params as { roomNumber: string };
    const [room, landing, screen] = await Promise.all([
      db.room.findUnique({ where: { roomNumber }, select: { id:true, stayId:true, isActive:true } }),
      db.hotelLandingPage.findFirst({ select: { hotelName: true } }),
      fromGuestWifi(req.ip) ? null : roomTvFor(db, req),
    ]);
    if (!room?.isActive) return reply.notFound("Room not found");
    const hotelName = landing?.hotelName ?? "Hotel";
    const generic = {roomNumber, hotelName, guestDisplayName:null, checkedIn:false, personalizedWelcome:null, cmsFallbackGuestName:null};
    if (!screen || screen.tv.resetId || screen.room.id !== room.id || screen.room.stayId !== room.stayId ||
        !occupied(screen.room)) return generic;
    const guestDisplayName = screen.room.guestDisplayName?.trim();
    if (!guestDisplayName) return generic;
    const welcome = await personalizedWelcome(app.pmsStore, guestDisplayName, hotelName);
    // A checkout or a device reassignment can race the settings read.
    const valid = await db.roomTv.findFirst({
      where: { id:screen.tv.id, tokenHash:screen.tv.tokenHash, resetId:null,
        room:{ id:room.id, roomNumber, stayId:room.stayId, isActive:true, guestDisplayName:screen.room.guestDisplayName } },
      select:{ id:true },
    });
    return valid ? { ...generic, guestDisplayName, checkedIn:true, personalizedWelcome:welcome } : generic;
  });

  // A reset receipt belongs to one enrolled screen and one checkout. Do not
  // let an old browser tab clear a later turnover, or trust a supplied room.
  app.post("/api/tv/room/reset", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const body = z.object({ resetId: z.string().uuid() }).strict().safeParse(req.body);
    if (!body.success) return reply.badRequest("Invalid reset receipt.");
    const found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    const { tv } = found;
    const { count } = await db.roomTv.updateMany({
      where: { id: tv.id, roomId: tv.roomId, tokenHash: tv.tokenHash, resetId: body.data.resetId, resetConfirmedAt: null },
      data: { resetConfirmedAt: new Date(), resetId: null },
    });
    if (!count) return reply.code(409).send({ message: "Refresh the room state." });
    return { ok: true };
  });

  app.get("/api/tv/room", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    const { room } = found;
    const now = new Date();
    const vacant = { ...(found.tv.resetId && { resetId: found.tv.resetId }), room: room.roomNumber, now, occupied: false, stay: null, language: null as string | null, options: [], requests: [], messages: [], orders: [],
      currency: null as string | null,
      wifi: null, wakeUp: null, survey: null, bill: "off", checkOut: null, album: null as null | { name: string; pictures: { id: string; url: string; title: string }[] } };
    const staff = await db.housekeeper.count() > 0;
    // Reset receipts are per screen. A new arrival must never release a pending screen.
    if (!occupied(room)) return { ...vacant, staff, ...standby?.visit(found.tv.id, room.roomNumber, (req.query as { standby?: string }).standby === "1") };
    // Nobody's film stops because of an order from before they came.
    standby?.forget(found.tv.id); standby?.visit(found.tv.id, room.roomNumber, (req.query as { standby?: string }).standby === "1");
    if (found.tv.resetId) return { ...vacant, staff };
    const [options, requests, messages, call, survey, orders, cash, ownWifi, bill, group, express] = await Promise.all([
      db.requestOption.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { title: "asc" }], select: { id: true, title: true } }),
      db.roomRequest.findMany({ where: { roomId: room.id, createdAt: { gte: new Date(now.getTime() - 86_400_000) } },
        orderBy: { createdAt: "desc" }, take: 30, select: { id: true, title: true, note: true, createdAt: true, doneAt: true, source: true } }),
      db.roomMessage.findMany({ where: { roomId: room.id, readAt: null }, orderBy: { sentAt: "desc" },
        select: { id: true, title: true, body: true, sentAt: true, choices: true } }),
      db.wakeUpCall.findUnique({ where: { roomId: room.id } }),
      db.survey.findFirst({ where: { isActive: true }, orderBy: { createdAt: "desc" } }),
      roomOrders(db, room, now), money(),
      // The TV works without it.
      wifi(room.roomNumber).catch(() => null),
      // Orders, messages and wake-up calls work without the bill.
      billState(app, db, room, now).catch(() => ({ bill: "off" as const, checkOut: null })),
      db.guestGroup.findFirst({ where: { stays: { has: room.stayId }, NOT: { pictures: { isEmpty: true } } }, orderBy: { name: "asc" } }),
      checkout?.(room.id, room.stayId),
    ]);
    const shown = group ? await db.mediaGallery.findMany({ where: { id: { in: group.pictures }, type: "IMAGE", uploaded: true, isActive: true }, select: { id: true, url: true, title: true } }) : [];
    const album = shown.length ? { name: group!.name, pictures: group!.pictures.flatMap((id) => shown.find((p) => p.id === id) ?? []) } : null;
    const answered = survey && await db.surveyResponse.findUnique({
      where: { surveyId_stayKey: { surveyId: survey.id, stayKey: stayKey(survey.id, room.stayId) } } });
    // A slow request for Wi-Fi details can outlive the original stay.
    const current = await db.room.findUniqueOrThrow({ where: { id: room.id }, select: { stayId: true, roomNumber: true, tvs: pendingScreens } });
    if (current.stayId !== room.stayId || current.roomNumber !== room.roomNumber)
      return reply.code(409).send({ message: "Refresh the room state." });
    if (bill && !await db.roomTv.findFirst({ where: { id: found.tv.id, tokenHash: found.tv.tokenHash, resetId: null,
      room: { id: room.id, stayId: room.stayId, isActive: true } }, select: { id: true } }))
      return reply.conflict("Refresh the room state.");
    const state = wakeState(call, now);
    const since = state === "answered" ? call!.answeredAt! : state === "missed" ? call!.snoozedUntil ?? call!.at : null;
    const stale = since !== null && now.getTime() - since.getTime() > 3600_000;
    return { ...vacant, staff, occupied: true, stay: room.stayId, canResetCasting: !room.meeting && !current.tvs.length, language: languageOf(room.guestLanguage), options, requests, messages, orders, currency: cash.currency, wifi: ownWifi, ...bill, album, ...(express && { express }),
      wakeUp: call && state !== "none" && !stale ? { at: call.at, snoozedUntil: call.snoozedUntil, answeredAt: call.answeredAt, state } : null,
      survey: survey && !answered ? { id: survey.id, title: survey.title, questions: survey.questions as string[] } : null };
  });

  // The body is parsed before the TV is known, and zod reports every bad array item, so keep it small.
  app.post("/api/tv/room/actions", { bodyLimit: 8192 }, async (req, reply) => {
    if (fromGuestWifi(req.ip)) return reply.forbidden("Use the hotel TV network.");
    const parsed = action.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid room action.");
    const found = await roomTvFor(db, req);
    if (!found) return reply.unauthorized("Set up this TV.");
    if (found.tv.resetId) return reply.conflict("Finish resetting this TV before using guest services.");
    if (commands.blocked(found.tv.id)) return reply.tooManyRequests("Please wait before trying again.");
    commands.fail(found.tv.id);
    const { stay, command } = parsed.data;
    const roomId = found.room.id;
    const cash = command.type === "order" ? await money() : null;
    try {
      let ended: string[] = [];
      const result = await db.$transaction(async tx => {
      // Serialize with checkout (which rotates stayId) and with other TVs in the room.
      const rows = await tx.$queryRaw<{ id: string; stayId: string }[]>`SELECT r.id, r."stayId" FROM "Room" r WHERE r.id = ${roomId} FOR UPDATE`;
      if (rows[0]?.stayId !== stay) return reply.forbidden("This stay has ended.");
      const room = await tx.room.findUniqueOrThrow({ where: { id: roomId } });
      if (!occupied(room)) return reply.forbidden("Guest services open when you check in.");
      if (!await tx.roomTv.findFirst({ where: { id: found.tv.id, roomId, tokenHash: found.tv.tokenHash, resetId: null }, select: { id:true } }))
        return reply.forbidden("Refresh this TV before using guest services.");
      const now = new Date();
      switch (command.type) {
        case "reset-casting": {
          // Bind confirmation to the displayed code generation. A delayed
          // double press must never disconnect a newly paired device.
          if (room.meeting || await tx.roomTv.count({where:{roomId,...pendingScreen}}))
            return reply.forbidden("This TV cannot reset casting.");
          if (+room.pairingCodeUntil <= +now || +room.pairingCodeUntil !== Date.parse(command.expiresAt))
            return reply.conflict("The code changed. Review the current code before resetting.");
          // Expire now. The normal code endpoint issues a different value on refresh.
          await tx.room.update({ where: { id: roomId }, data: { pairingCodeUntil: new Date(0) } });
          const where = { roomId, status: "ACTIVE" as const };
          ended = (await tx.castSession.findMany({ where, select: { guestSessionId: true } })).map(s => s.guestSessionId);
          const cleared = await tx.castSession.updateMany({ where, data: { status: "TERMINATED", endedAt: now } });
          await tx.auditEvent.create({ data: { username: "room-tv/" + found.tv.id, method: "POST",
            route: "tv/reset-casting", target: room.roomNumber + " · " + cleared.count + " sessions", status: 200 } });
          break;
        }
        case "request": {
          const option = await tx.requestOption.findFirst({ where: { id: command.optionId, isActive: true } });
          if (!option) return reply.badRequest("Request unavailable.");
          const recent = await tx.roomRequest.findFirst({ where: { roomId, source: "tv", createdAt: { gt: new Date(now.getTime() - 10_000) } },
            orderBy: { createdAt: "desc" } });
          if (recent) return reply.tooManyRequests("Please wait before trying again.");
          if (await tx.roomRequest.count({ where: { roomId, doneAt: null } }) >= 10) return reply.conflict("Too many open requests.");
          await tx.roomRequest.createMany({ data: [{ roomId, title: option.title, source: "tv" }], skipDuplicates: true });
          break;
        }
        case "write": {
          const open = await tx.roomRequest.findFirst({ where: { roomId, title: WRITTEN, doneAt: null } });
          if (!open) {
            if (await tx.roomRequest.count({ where: { roomId, doneAt: null } }) >= 10) return reply.conflict("Too many open requests.");
            await tx.roomRequest.createMany({ data: [{ roomId, title: WRITTEN, note: command.text, source: "tv" }], skipDuplicates: true });
            break;
          }
          const note = open.note + "\n" + command.text;
          if (note.length > 1000) return reply.conflict("Too many open requests.");
          await tx.roomRequest.update({ where: { id: open.id }, data: { note } });
          break;
        }
        case "cancel": {
          const result = await tx.roomRequest.deleteMany({ where: { roomId, id: command.id, doneAt: null } });
          if (!result.count) return reply.conflict("This request is no longer pending.");
          break;
        }
        case "order": {
          const refused = await placeOrder(tx, room, "tv", command, cash!, now);
          if (refused) return reply.conflict(refused);
          break;
        }
        case "cancel-order":
          if (!await takeBack(tx, room, command.id, now)) return reply.conflict("The kitchen has started this order. Please call the front desk.");
          break;
        case "read": {
          const message = await tx.roomMessage.findFirst({ where: { id: command.id, roomId } });
          if (!message) return reply.notFound("Message not found.");
          if (command.reply && !message.choices.includes(command.reply)) return reply.badRequest("Choose one of the answers.");
          if (!message.readAt) await tx.roomMessage.update({ where: { id: message.id }, data: { readAt: now, ...(command.reply && { reply: command.reply }) } });
          break;
        }
        case "wake": {
          const at = command.at ? new Date(command.at) : null;
          if (at && !validWakeTime(at, now)) return reply.badRequest("Choose a time within the next day.");
          await setWake(tx, roomId, at, "tv", now);
          break;
        }
        case "snooze":
        case "answer":
          if (!await (command.type === "snooze" ? snooze : answer)(tx, roomId, now)) return reply.conflict("No wake-up call is ringing.");
          break;
        case "survey": {
          const survey = await tx.survey.findUnique({ where: { id: command.surveyId } });
          if (!survey?.isActive) return reply.badRequest("Survey unavailable.");
          if (command.answers.length !== (survey.questions as string[]).length) return reply.badRequest("Answer every question.");
          const key = stayKey(survey.id, room.stayId);
          if (await tx.surveyResponse.findUnique({ where: { surveyId_stayKey: { surveyId: survey.id, stayKey: key } } })) {
            return reply.conflict("Already answered.");
          }
          await tx.surveyResponse.create({ data: { surveyId: survey.id, stayKey: key, answers: command.answers } });
          break;
        }
      }
      return { ok: true };
      });
      for (const session of ended) {
        app.experience?.cancel("cast", session);
        app.experience?.cancel("launch", session);
      }
      return result;
    } catch (err) {
      // Another TV in the room answered the survey at the same moment.
      if (command.type === "survey" && (err as { code?: string }).code === "P2002") return reply.conflict("Already answered.");
      req.log.error({ err }, "tv room action failed");
      return reply.serviceUnavailable("Could not confirm the change. Check the room and try again.");
    }
  });
}
