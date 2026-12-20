import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { channelScope } from "../fleet/editions.js";
import { guestAccess } from "./guest-access.js";
import { guideFor, spotlight } from "./guide.js";
import type { HlsClient } from "./hls-client.js";
import { playsOutsideLg } from "./plays.js";
import { noHealth, type ChannelHealth } from "./routes.js";
import { getIptvSettings, type IptvSettings } from "./settings.js";
import { Tickets } from "./tickets.js";

const UNAVAILABLE = "This channel isn't available right now.";
const SIGN_IN = "Sign in to the hotel Wi-Fi to watch TV.";
const BUSY = "This channel is busy right now. Try another channel.";
const FILE = /^(index\.m3u8|seg\d{1,9}\.ts)$/;
const watchBody = z.object({ channelId: z.string().regex(/^[\w-]{1,64}$/) }).strict();
const listFields = { id: true, number: true, name: true, kind: true, source: true, backupSource: true, guideId: true, convert: true } as const;

/** The HLS lineup for Samsung/Android TVs and guests' phones, and the ticketed /live/ proxy to iptv-hls. */
export function registerIptvHls(app: FastifyInstance, db: PrismaClient, health: ChannelHealth, hls: HlsClient, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  // A channel nobody holds a ticket for is stopped at once, so zapping can't hoard iptv-hls slots.
  const tickets = new Tickets(now, (id) => { if (!tickets.hasChannel(id)) void hls.stop(id); });
  const preferences = new Map<string, { to: string; until: number }>();
  const outsideLg = (c: Parameters<NonNullable<ChannelHealth["outsideLg"]>>[0], s: IptvSettings) => { const q = { ...c, convert: c.convert && s.maxConversions !== 0 }; return health.outsideLg?.(q) ?? noHealth.outsideLg!(q); };
  const refuse = async (req: FastifyRequest, reply: FastifyReply) => {
    const access = await guestAccess(app, db, req.ip);
    if (!access.ok) reply.code(403).send({ message: access.message });
    return access;
  };
  // Multicast addresses are read for the playability check only; they never leave this file.
  const playable = async (query: unknown) => {
    const settings = await getIptvSettings(db);
    return (await db.iptvChannel.findMany({ where: { isActive: true, ...await channelScope(db, query) }, orderBy: { number: "asc" }, select: listFields }))
      .filter((c) => playsOutsideLg(outsideLg(c, settings).playsOn));
  };

  app.get("/api/iptv/hls/channels", async (req, reply) => {
    if (!(await refuse(req, reply)).ok) return reply;
    reply.header("Cache-Control", "no-store");
    return (await playable(req.query)).map(({ id, number, name, kind }) => ({ id, number, name, kind }));
  });

  app.get("/api/iptv/hls/guide", async (req, reply) => {
    if (!(await refuse(req, reply)).ok) return reply;
    reply.header("Cache-Control", "no-store");
    const stations = await playable(req.query);
    return (req.query as { spotlight?: string }).spotlight === "1"
      ? spotlight(db, stations, now()) : guideFor(db, stations, now());
  });

  /** Asks iptv-hls to run the channel; on busy/down answers the 503 for the guest and returns the reply. */
  const startOrRefuse = async (channel: { id: string; kind: "TV" | "RADIO" }, plan: ReturnType<typeof outsideLg>, settings: IptvSettings, reply: FastifyReply) => {
    const result = await hls.start({ id: channel.id, kind: channel.kind }, plan.order, plan.aac, settings, plan.convert);
    if (result === "busy") return reply.code(503).send({ message: BUSY });
    if (result !== "started" && result !== "running") return reply.code(503).send({ message: UNAVAILABLE });
    return null;
  };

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
    let result = await hls.start({ id: channel.id, kind: channel.kind }, plan.order, plan.aac, settings, plan.convert);
    if (result === "busy") {
      // The guest's own previous channel may be holding the last slot: free it and try once more.
      // Wait for the stop, so the retry finds the slot free (onLeave's own stop is not awaited).
      await Promise.all(tickets.dropOthers(req.ip, channel.id).map((id) => hls.stop(id)));
      result = await hls.start({ id: channel.id, kind: channel.kind }, plan.order, plan.aac, settings, plan.convert);
    }
    if (result === "busy") return reply.code(503).send({ message: BUSY });
    if (result !== "started" && result !== "running") return reply.code(503).send({ message: UNAVAILABLE });
    reply.header("Cache-Control", "no-store");
    return { url: `/live/${tickets.issue(channel.id, req.ip, access.phone)}/index.m3u8`, converted: plan.convert(plan.order[0]),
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

  app.get("/live/:ticket/:file", async (req, reply) => {
    const { ticket, file } = req.params as { ticket: string; file: string };
    if (!FILE.test(file)) return reply.notFound();
    const held = tickets.check(ticket, req.ip);
    if (!held) return reply.forbidden();
    if (held.phone && tickets.due(ticket, 30_000)) {
      const access = await guestAccess(app, db, req.ip).catch(() => ({ ok: false as const, message: SIGN_IN }));
      if (!access.ok) {
        tickets.drop(ticket);
        return reply.code(403).send({ message: access.message });
      }
      tickets.verified(ticket);
    }
    let channel: Awaited<ReturnType<typeof db.iptvChannel.findUnique>> = null;
    let settings: IptvSettings | undefined;
    let plan: ReturnType<typeof outsideLg> | undefined;
    if (file === "index.m3u8") {
      // Only the playlist (every few seconds), not each segment: a channel switched off or no longer playable ends here.
      channel = await db.iptvChannel.findUnique({ where: { id: held.channelId } });
      settings = await getIptvSettings(db);
      plan = channel?.isActive ? outsideLg(channel, settings) : undefined;
      if (!channel || !plan || !playsOutsideLg(plan.playsOn)) {
        tickets.drop(ticket);
        return reply.notFound();
      }
      // Push health changes directly to a watched worker. Retain playlist
      // checks for older probes and failed or not-yet-ready handoffs.
      const watched=channel, config=settings;
      health.focus?.(watched,()=>{
        if (tickets.hasRecentViewer(watched.id) && health.view(watched).qualitySwitch)
          prefer(watched,outsideLg(watched,config));
      });
      prefer(channel,plan);
    }
    let upstream;
    try {
      upstream = await hls.fetchFile(held.channelId, file);
    } catch {
      return reply.code(503).send({ message: UNAVAILABLE });
    }
    const { status, headers, body } = upstream;
    if (status === 404 && channel) {
      // iptv-hls restarted or stopped the channel when idle: start it again and let the player poll, so playback heals.
      body?.destroy();
      return (await startOrRefuse(channel, plan!, settings!, reply)) ?? reply.code(503).header("Retry-After", "1").send();
    }
    reply.code(status);
    if (headers["content-type"]) reply.type(headers["content-type"]);
    if (headers["retry-after"]) reply.header("Retry-After", headers["retry-after"]);
    if (status !== 200 || !body) {
      body?.destroy();
      return reply.send();
    }
    if (file === "index.m3u8") reply.header("Cache-Control", "no-cache");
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
      return (await hls.start(channel,plan.order,plan.aac,settings,plan.convert)) === "started";
    }
    return false;
  }
  return { viewers: () => tickets.viewers(), recover };
}
