import { roomTvFor } from "../guest-services/token.js";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { channelScope } from "../fleet/editions.js";
import { guestAccess } from "./guest-access.js";
import { CatchUp } from "./catchup.js";
import { guideFor, spotlight } from "./guide.js";
import type { HlsClient } from "./hls-client.js";
import { channelRules, tvRules } from "./packages.js";
import { playsOutsideLg } from "./plays.js";
import { noHealth, type ChannelHealth } from "./routes.js";
import { getIptvSettings, type IptvSettings } from "./settings.js";
import { soundsOf, subtitlesOf } from "./sound.js";
import { Tickets } from "./tickets.js";

const UNAVAILABLE = "This channel isn't available right now.";
const SIGN_IN = "Sign in to the hotel Wi-Fi to watch TV.";
const BUSY = "This channel is busy right now. Try another channel.";
const FILE = /^(index\.m3u8|seg\d{1,9}\.(ts|json))$/;
const PIECE = /^(\d{13})-(\d{1,6})-[cj]\.(?:ts|json)$/;
const watchBody = z.object({ channelId: z.string().regex(/^[\w-]{1,64}$/), /** An earlier programme, by the start time in the guide. */ starts: z.iso.datetime().optional(), sound: z.string().regex(/^[a-z]{3}(-[2-4])?$/).optional() }).strict();
const listFields = { id: true, number: true, name: true, category: true, kind: true, source: true, backupSource: true, guideId: true, convert: true } as const;

/** The HLS lineup for Samsung/Android TVs and guests' phones, and the ticketed /live/ proxy to iptv-hls. */
export function registerIptvHls(app: FastifyInstance, db: PrismaClient, health: ChannelHealth, hls: HlsClient, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  // A channel nobody holds a ticket for is stopped at once, so zapping can't hoard iptv-hls slots.
  const tickets = new Tickets(now, (id) => { if (!tickets.hasChannel(id)) void hls.stop(id); });
  app.decorate("iptvEnded", (room: string) => tickets.endRoom(room));
  const preferences = new Map<string, { to: string; until: number }>();
  const outsideLg = (c: Parameters<NonNullable<ChannelHealth["outsideLg"]>>[0], s: IptvSettings) => { const q = { ...c, convert: c.convert && s.maxConversions !== 0 }; return health.outsideLg?.(q) ?? noHealth.outsideLg!(q); };
  const refuse = async (req: FastifyRequest, reply: FastifyReply) => {
    const access = await guestAccess(app, db, req.ip);
    if (!access.ok) reply.code(403).send({ message: access.message });
    return access;
  };
  const rulesFor = async (req: FastifyRequest, access: { phone: boolean; roomNumber?: string | null }) =>
    access.phone ? channelRules(db, { phone: true, room: access.roomNumber }) : tvRules(db, req);
  // Multicast addresses are read for the playability check only; they never leave this file.
  const playable = async (query: unknown) => {
    const settings = await getIptvSettings(db);
    return (await db.iptvChannel.findMany({ where: { isActive: true, ...await channelScope(db, query) }, orderBy: { number: "asc" }, select: listFields }))
      .filter((c) => playsOutsideLg(outsideLg(c, settings).playsOn));
  };

  app.get("/api/iptv/hls/channels", async (req, reply) => {
    const access = await refuse(req, reply);
    if (!access.ok) return reply;
    reply.header("Cache-Control", "no-store");
    const rules = await rulesFor(req, access);
    return (await playable(req.query)).filter(rules.offers).map(({ id, number, name, kind, category }) => ({ id, number, name, kind, category, ...(rules.locked({ category }) && { locked: true }) }));
  });

  app.get("/api/iptv/hls/guide", async (req, reply) => {
    const access = await refuse(req, reply);
    if (!access.ok) return reply;
    reply.header("Cache-Control", "no-store");
    const rules = await rulesFor(req, access);
    const stations = (await playable(req.query)).filter((c) => rules.offers(c) && !rules.locked(c));
    return (req.query as { spotlight?: string }).spotlight === "1"
      ? spotlight(db, stations, now()) : guideFor(db, stations, now());
  });

  const catchUp = new CatchUp(db, outsideLg, hls, now);
  catchUp.register(app);
  /** What a guest can watch from the start on one channel. */
  app.get("/api/iptv/hls/earlier", async (req, reply) => {
    const access = await refuse(req, reply);
    if (!access.ok) return reply;
    reply.header("Cache-Control", "no-store");
    const id = (req.query as { channel?: unknown }).channel, held = typeof id === "string" && catchUp.held(id);
    if (!held) return [];
    const rules = await rulesFor(req, access), channel = (await playable(req.query)).find((c) => c.id === id);
    return channel && rules.offers(channel) && !rules.locked(channel) ? catchUp.programmes(channel) : [];
  });

  let minute = -1;
  const watchers = new Map<string, number>(); // cleared every minute, so it cannot outgrow 1024 entries
  app.post("/api/iptv/watch", { bodyLimit: 1024 }, async (req, reply) => {
    // Limited before the guest check so a flood can't turn into portal lookups.
    const m = Math.floor(now() / 60_000);
    if (m !== minute) {
      minute = m;
      watchers.clear();
    }
    const used = watchers.get(req.ip) ?? 0;
    if (used >= 30 || (!used && watchers.size >= 1024)) return reply.tooManyRequests();
    watchers.set(req.ip, used + 1);
    const access = await refuse(req, reply);
    if (!access.ok) return reply;
    const parsed = watchBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid channel");
    const channel = await db.iptvChannel.findUnique({ where: { id: parsed.data.channelId } });
    const settings = await getIptvSettings(db);
    const plan = channel?.isActive ? outsideLg(channel, settings) : null;
    if (!channel || !plan || !playsOutsideLg(plan.playsOn)) return reply.notFound("Channel is unavailable");
    const tv = access.phone ? null : await roomTvFor(db, req);
    if (!access.phone && req.headers["x-room-tv"] !== undefined && (!tv?.room.isActive || tv.tv.resetId ||
        (req.headers["x-room-stay"] && req.headers["x-room-stay"] !== tv.room.stayId)))
      return reply.forbidden("This TV assignment or stay has changed.");
    const viewer = tv ? { room: tv.room.roomNumber, tvId: tv.tv.id, stayId: tv.room.stayId }
      : access.phone ? { room: access.roomNumber ?? "", codeId: access.codeId ?? undefined, wifiSessionId: access.wifiSessionId } : undefined;
    const rules = access.phone ? await channelRules(db, {phone:true, room:access.roomNumber}) : await tvRules(db, req, tv);
    if (!rules.offers(channel)) return reply.notFound("Channel is unavailable");
    if (rules.locked(channel)) return reply.code(403).send({ message: "This channel needs a PIN." });
    // A language this channel doesn't have gives its first one.
    const sounds = soundsOf(plan.tracks?.(plan.order[0])), sound = sounds.find((s) => s.id === parsed.data.sound)?.id;
    const subtitles = subtitlesOf(plan.tracks?.(plan.order[0])).map(({ id, name }) => ({ id, name }));
    const heard = { ...(sounds.length && { sounds, sound: sound ?? sounds[0].id }), ...(subtitles.length && { subtitles }) };
    if (parsed.data.starts) {
      const past = await catchUp.find(channel, new Date(parsed.data.starts));
      if (!past) return reply.notFound("This programme is no longer available.");
      reply.header("Cache-Control", "no-store");
      return { url: `/live/${tickets.issue(channel.id, req.ip, access.phone, past, sound, viewer)}/index.m3u8`, ...heard };
    }
    const traceId = app.experience && (req.query as { measure?:string }).measure === "1" ? randomUUID() : undefined;
    const trace = JSON.stringify([channel.id,req.ip,traceId]);
    if (traceId) {
      // Never take a room from the request body, query or network address.
      app.experience!.begin("iptv",trace,undefined,tv?.room.isActive ? tv.room.roomNumber : null,undefined,tv?.room.stayId);
    }
    const start = () => hls.start({ id: channel.id, kind: channel.kind }, plan.order, plan.aac, settings, plan.convert, plan.tracks);
    let result = await start();
    // Idempotent PUT, same channel. Never evict another viewer during recovery.
    if (result === "down") {
      await app.experience?.retry("iptv",async () => {
        const retried = await start();
        if (retried !== "started" && retried !== "running") return false;
        if (traceId) app.experience?.markRetried("iptv",trace);
        result = retried;
        return true;
      });
    }
    if (result === "busy") {
      // The guest's own previous channel may be holding the last slot: free it and try once more.
      // Wait for the stop, so the retry finds the slot free (onLeave's own stop is not awaited).
      await Promise.all(tickets.dropOthers(req.ip, channel.id).map((id) => hls.stop(id)));
      result = await hls.start({ id: channel.id, kind: channel.kind }, plan.order, plan.aac, settings, plan.convert, plan.tracks);
    }
    if (traceId && result !== "started" && result !== "running") app.experience!.finish("iptv",trace,false);
    if (result === "busy") return reply.code(503).send({ message: BUSY });
    if (result !== "started" && result !== "running") return reply.code(503).send({ message: UNAVAILABLE });
    reply.header("Cache-Control", "no-store");
    return { traceId, kind: channel.kind, recovery: traceId ? app.experience?.canRetry("iptv") : undefined, url: `/live/${tickets.issue(channel.id, req.ip, access.phone, undefined, sound, viewer)}/index.m3u8`, ...heard, converted: plan.convert(plan.order[0]),
      ...(settings.rewindMinutes && { rewind: settings.rewindMinutes }),
      ...(plan.order.length > 1 ? { hasFallback: true } : {}) };
  });

  function prefer(channel:NonNullable<Awaited<ReturnType<typeof db.iptvChannel.findUnique>>>,plan:ReturnType<typeof outsideLg>) {
    const target = health.view(channel).qualitySwitch;
    if (target && channel.backupSource && plan.order.length === 2) {
      const to = target === "backup" ? channel.backupSource : channel.source;
      const from = target === "backup" ? channel.source : channel.backupSource;
      const previous = preferences.get(channel.id);
      if (plan.order[0] === to && (previous?.to !== to || previous.until <= now())) {
        if (preferences.size >= 512) preferences.delete(preferences.keys().next().value!);
        preferences.set(channel.id, { to, until: now() + 3000 });
        const request=preferences.get(channel.id);
        void hls.prefer(channel.id,from,to).then(accepted=>{
          if (accepted && request && preferences.get(channel.id)===request) request.until=now()+10000;
        });
      }
    }
  }

  type Playlist = { status: number; headers?: Record<string, string>; bytes?: Buffer; error?: string };
  const pending = new Map<string, Promise<Playlist | null>>();

  // Share work only while a refresh is outstanding. There is no time-based
  // cache, so a completed switch or an unpublished channel is visible on
  // the very next refresh. Room authorization always runs before this.
  function playlist(id: string) {
    const existing = pending.get(id);
    if (existing) return existing;
    const task = loadPlaylist(id).finally(() => pending.delete(id));
    pending.set(id, task);
    return task;
  }

  async function loadPlaylist(id: string): Promise<Playlist | null> {
    const [channel, settings] = await Promise.all([
      db.iptvChannel.findUnique({ where: { id } }), getIptvSettings(db),
    ]);
    const plan = channel?.isActive ? outsideLg(channel, settings) : undefined;
    if (!channel || !plan || !playsOutsideLg(plan.playsOn)) return null;
    health.focus?.(channel, () => {
      if (tickets.hasRecentViewer(id) && health.view(channel).qualitySwitch)
        prefer(channel, outsideLg(channel, settings));
    });
    prefer(channel, plan);
    const { status, headers, body } = await hls.fetchFile(id, "index.m3u8");
    if (status !== 200 || !body) {
      body?.destroy();
      if (status !== 404) return { status, headers };
      // An idle worker can disappear between polls. Restart once per group.
      const result = await hls.start({ id, kind: channel.kind }, plan.order, plan.aac, settings, plan.convert, plan.tracks);
      if (result === "started" || result === "running") return { status: 503, headers: { "retry-after": "1" } };
      return { status: 503, error: result === "busy" ? BUSY : UNAVAILABLE };
    }
    // Only playlists are buffered. Limit both bytes and the wait after
    // headers so a broken worker cannot hold all of a channel's viewers.
    const timer = setTimeout(() => body.destroy(new Error("Playlist timed out")), 2000);
    try {
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of body) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        length += bytes.length;
        if (length > 65536) throw new Error("Oversized playlist");
        chunks.push(bytes);
      }
      return { status, headers, bytes: Buffer.concat(chunks, length) };
    } finally { clearTimeout(timer); }
  }

  app.get("/live/:ticket/:file", async (req, reply) => {
    const { ticket, file } = req.params as { ticket: string; file: string };
    const piece = PIECE.exec(file);
    if (!piece && !FILE.test(file)) return reply.notFound();
    const held = tickets.check(ticket, req.ip);
    if (!held) {
      const target = tickets.viewer(ticket);
      if (target?.room) await app.isolation?.record("playback", target.room);
      return reply.forbidden();
    }
    // Covers delayed ticket issuance during checkout, direct room updates
    // and other API workers. Only select the binding, never guest details.
    const viewer = tickets.viewer(ticket);
    const authorised = async () => {
      if (viewer?.tvId && !await db.roomTv.findFirst({
        where: { id: viewer.tvId, resetId: null, tokenHash: { not: null }, room: { isActive: true, roomNumber: viewer.room, stayId: viewer.stayId } },
        select: { id: true },
      })) {
        tickets.drop(ticket);
        reply.forbidden("This stay has ended.");
        return false;
      }
      if (held.phone) {
        const access = await guestAccess(app, db, req.ip).catch(() => ({ ok: false as const, message: SIGN_IN }));
        if (!access.ok || !access.phone || access.wifiSessionId !== viewer?.wifiSessionId || (access.codeId ?? undefined) !== viewer?.codeId || (access.roomNumber ?? "") !== viewer?.room) {
          tickets.drop(ticket);
          if (access.ok) await app.isolation?.record("playback", viewer?.room ?? "");
          reply.code(403).send({ message: access.ok ? SIGN_IN : access.message });
          return false;
        }
        tickets.verified(ticket);
      }
      return true;
    };
    if (!await authorised()) return;
    const { past } = held;
    if (past ? !(file === "index.m3u8" || (piece && Number(piece[1]) < past.to && Number(piece[1]) + Number(piece[2]) > past.from)) : !!piece) return reply.notFound();
    if (file === "index.m3u8" && !past) {
      const started = now();
      let result;
      try { result = await playlist(held.channelId); }
      catch { return reply.code(503).send({ message: UNAVAILABLE }); }
      // A cold tune may wait for a second segment. A checkout or ticket
      // expiry during that wait must not release the buffered playlist.
      if (!tickets.check(ticket, req.ip)) return reply.forbidden();
      if (now() - started >= 200 && !await authorised()) return;
      if (!result) {
        tickets.drop(ticket);
        return reply.notFound();
      }
      reply.header("Cache-Control", "no-cache");
      if (result.headers?.["retry-after"]) reply.header("Retry-After", result.headers["retry-after"]);
      if (result.error) return reply.code(result.status).send({ message: result.error });
      if (result.bytes) reply.type("application/vnd.apple.mpegurl");
      return reply.code(result.status).send(result.bytes);
    }
    let upstream;
    try {
      upstream = past ? await hls.fetchPast(held.channelId, file === "index.m3u8" ? past : file, held.sound) : await hls.fetchFile(held.channelId, file, held.sound);
    } catch {
      return reply.code(503).send({ message: UNAVAILABLE });
    }
    const { status, headers, body } = upstream;
    reply.code(status);
    if (headers["content-type"]) reply.type(headers["content-type"]);
    if (headers["retry-after"]) reply.header("Retry-After", headers["retry-after"]);
    if (status !== 200 || !body) {
      body?.destroy();
      return reply.send();
    }
    reply.raw.once("close", () => body.destroy()); // viewer left mid-segment: stop reading from iptv-hls
    return reply.send(body);
  });
  // Retry one failed worker for an existing viewer. Never stop or retune
  // a healthy stream, even if it has switched to an alternate source.
  async function recover() {
    const snapshot = await hls.status();
    const failed = z.object({id:z.string(),state:z.literal("failed")});
    for (const raw of snapshot?.channels ?? []) {
      const parsed = failed.safeParse(raw);
      if (!parsed.success || !tickets.hasRecentViewer(parsed.data.id)) continue;
      const channel = await db.iptvChannel.findUnique({where:{id:parsed.data.id}});
      if (!channel?.isActive) continue;
      const settings = await getIptvSettings(db);
      const plan = outsideLg(channel,settings);
      if (!plan.order.length || !playsOutsideLg(plan.playsOn) || !tickets.hasRecentViewer(channel.id)) continue;
      return (await hls.start(channel,plan.order,plan.aac,settings,plan.convert,plan.tracks)) === "started";
    }
    return false;
  }
  return { tickets, viewers: () => tickets.viewers(), recover, catchUp };
}
