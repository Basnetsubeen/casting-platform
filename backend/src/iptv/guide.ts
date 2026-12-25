import {channelScope} from "../fleet/editions.js";
import { tvRules } from "./packages.js";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import { GUIDE } from "./headend.js";
import { PAST } from "./settings.js";
import { decodeXmltv, parseXmltv, XmltvError } from "./xmltv.js";

const hour = 60 * 60 * 1000;
const maxProgrammes = 10_000;
export const bodyLimit = 8 * 1024 * 1024;
const fields = { guideId: true, startsAt: true, endsAt: true, title: true, description: true } as const;
type Programme = Prisma.IptvGuideProgrammeGetPayload<{ select: typeof fields }>;

/** Up to 24 programmes per channel over the next 12 hours, keyed by channel id. */
export async function guideFor(db: PrismaClient, channels: { id: string; guideId: string | null }[], now: number) {
  const ids = [...new Set(channels.flatMap((c) => (c.guideId ? [c.guideId] : [])))];
  if (!ids.length) return {};
  const rows = await db.iptvGuideProgramme.findMany({
    where: { guideId: { in: ids }, startsAt: { lt: new Date(now + 12 * hour) }, endsAt: { gt: new Date(now) } },
    orderBy: { startsAt: "asc" },
    select: fields,
    take: maxProgrammes,
  });
  const byGuide = new Map<string, Omit<Programme, "guideId">[]>();
  for (const { guideId, ...entry } of rows) {
    const entries = byGuide.get(guideId) ?? [];
    if (entries.length < 24) entries.push(entry);
    byGuide.set(guideId, entries);
  }
  return Object.fromEntries(channels.flatMap(({ id, guideId }) => {
    const entries = guideId ? byGuide.get(guideId) : undefined;
    return entries?.length ? [[id, entries]] : [];
  }));
}

/** A small home-screen response, selected only from this room's playable TV stations. */
export async function spotlight(db: PrismaClient, channels: {
  id: string; number: number; name: string; kind: string; guideId: string | null;
}[], now: number) {
  const stations = channels.filter(c => c.kind === "TV" && c.guideId);
  if (!stations.length) return null;
  const at = new Date(now);
  const playing = await db.iptvGuideProgramme.findMany({
    where: { guideId: { in: stations.map(c => c.guideId!) }, startsAt: { lte: at }, endsAt: { gt: at } },
    select: { guideId: true, startsAt: true, endsAt: true, title: true },
    orderBy: { startsAt: "asc" },
  });
  const byId = new Map(playing.map(row => [row.guideId, row]));
  const channel = stations.find(c => byId.has(c.guideId!));
  if (!channel) return null;
  const { guideId, startsAt, endsAt, title } = byId.get(channel.guideId!)!;
  const next = await db.iptvGuideProgramme.findFirst({
    where: { guideId, startsAt: { gte: endsAt, lt: new Date(now + 12 * hour) } },
    select: { title: true }, orderBy: { startsAt: "asc" },
  });
  return { channelId: channel.id, number: channel.number, name: channel.name, startsAt, endsAt, title, next: next?.title ?? null };
}

export async function publishGuide(tx: Prisma.TransactionClient, parsed: ReturnType<typeof parseXmltv>, now: number, scheduled: boolean) {
  const channels = await tx.iptvChannel.findMany({ where: { guideId: { not: null } }, select: { guideId: true } });
  // The headend keeps its own channels up to date from the broadcast.
  const mapped = new Set(channels.map((row) => row.guideId).filter((g) => !g?.startsWith(GUIDE)));
  const bad = parsed.invalid.filter((row) => mapped.has(row.guideId));
  const skipped = bad.length;
  const eligible = parsed.rows.filter((row) => mapped.has(row.guideId) && row.endsAt.getTime() > now && row.startsAt.getTime() < now + 7 * 24 * hour);
  if (!eligible.length) return bad.length ? `${bad[0].reason} (${skipped} ${skipped === 1 ? "programme" : "programmes"} skipped.)` : null;
  // Over the cap, keep the earliest programmes.
  const rows = [...new Map(eligible.map((row) => [JSON.stringify([row.guideId, row.startsAt]), row])).values()]
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).slice(0, maxProgrammes);
  if (scheduled) {
    if (skipped) throw new XmltvError("Invalid listings for mapped channels. Check the provider file.");
    // Do not erase a channel or create a new on-air gap on a partial download.
    const previous = await tx.iptvGuideProgramme.findMany({
      where: { endsAt: { gt: new Date(now) } }, select: { guideId: true, startsAt: true },
    });
    const available = new Set(rows.map(r => r.guideId));
    const playing = new Set(rows.filter(r => r.startsAt.getTime() <= now).map(r => r.guideId));
    if (previous.some(r => mapped.has(r.guideId) &&
      (!available.has(r.guideId) || (r.startsAt.getTime() <= now && !playing.has(r.guideId)))))
      throw new XmltvError("The new file would remove existing channel coverage.");
  }
  // Programmes that are over stay for a few days, for guests who watch them later.
  await tx.iptvGuideProgramme.deleteMany({ where: { NOT: { guideId: { startsWith: GUIDE } }, OR: [{ endsAt: { gt: new Date(now) } }, { endsAt: { lte: new Date(now - PAST) } },
    ...rows.filter((r) => r.startsAt.getTime() <= now).map(({ guideId, startsAt }) => ({ guideId, startsAt }))] } });
  for (let start = 0; start < rows.length; start += 1000) await tx.iptvGuideProgramme.createMany({ data: rows.slice(start, start + 1000) });
  return { programmes: rows.length, guideChannels: new Set(rows.map((row) => row.guideId)).size, skipped };
}

export function registerIptvGuide(app: FastifyInstance, db: PrismaClient, clock = Date.now,
  manual?: (tx: Prisma.TransactionClient, now: number) => Promise<void>) {
  // Own plugin scope so the XML parsers don't leak into other routes.
  void app.register(async (scope) => {
    scope.addContentTypeParser(["application/xml", "text/xml"], { parseAs: "buffer", bodyLimit }, (_req, body, done) => done(null, body));
    const canManage = requirePermission("content.manage");

    scope.get("/api/iptv/guide", async (req, reply) => {
      if (fromGuestWifi(req.ip)) return reply.code(403).send({ message: "Live TV isn't available on guest Wi-Fi." });
      reply.header("Cache-Control", "no-store");
      const rules = await tvRules(db, req), shown = <T extends { category: string | null }>(rows: T[]) => rows.filter((c) => rules.offers(c) && !rules.locked(c));
      const where = { isActive: true, ...await channelScope(db, req.query), guideId: { not: null } };
      if ((req.query as { spotlight?: string }).spotlight === "1") {
        const stations = shown(await db.iptvChannel.findMany({ where, orderBy: { number: "asc" },
          select: { id: true, number: true, name: true, kind: true, guideId: true, category: true } }));
        return spotlight(db, stations, clock());
      }
      const channels = shown(await db.iptvChannel.findMany({ where, select: { id: true, guideId: true, category: true } }));
      return guideFor(db, channels, clock());
    });

    // Checked in onRequest so an anonymous upload is refused before the body is read.
    scope.put("/api/admin/iptv/guide", { onRequest: canManage, preHandler: canManage, bodyLimit }, async (req, reply) => {
      if (!Buffer.isBuffer(req.body)) return reply.badRequest("Send the guide as an XML file.");
      let parsed;
      try { parsed = parseXmltv(decodeXmltv(req.body)); } catch (error) {
        if (error instanceof XmltvError) return reply.badRequest(error.message);
        throw error;
      }
      const now = clock();
      try {
        const result = await db.$transaction(async (tx) => {
          const result = await publishGuide(tx, parsed, now, false);
          if (result && typeof result !== "string") await manual?.(tx, now);
          return result;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        if (typeof result === "string") return reply.badRequest(result);
        return result ?? reply.badRequest("No current or upcoming programmes match the configured guide IDs");
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return reply.conflict("The guide changed during import. Try again.");
        throw error;
      }
    });
  });
}
