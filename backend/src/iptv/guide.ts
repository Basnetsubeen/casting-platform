import {channelScope} from "../fleet/editions.js";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { requirePermission } from "../auth.js";
import { fromGuestWifi } from "../guest-network.js";
import { decodeXmltv, parseXmltv, XmltvError } from "./xmltv.js";

const hour = 60 * 60 * 1000;
const maxProgrammes = 10_000;
const bodyLimit = 8 * 1024 * 1024;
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

export function registerIptvGuide(app: FastifyInstance, db: PrismaClient, clock = Date.now) {
  // Own plugin scope so the XML parsers don't leak into other routes.
  void app.register(async (scope) => {
    scope.addContentTypeParser(["application/xml", "text/xml"], { parseAs: "buffer", bodyLimit }, (_req, body, done) => done(null, body));
    const canManage = requirePermission("content.manage");

    scope.get("/api/iptv/guide", async (req, reply) => {
      if (fromGuestWifi(req.ip)) return reply.code(403).send({ message: "Live TV isn't available on guest Wi-Fi." });
      reply.header("Cache-Control", "no-store");
      const channels = await db.iptvChannel.findMany({ where: { isActive: true, ...await channelScope(db, req.query), guideId: { not: null } }, select: { id: true, guideId: true } });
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
          const channels = await tx.iptvChannel.findMany({ where: { guideId: { not: null } }, select: { guideId: true } });
          const mapped = new Set(channels.map((row) => row.guideId));
          const bad = parsed.invalid.filter((row) => mapped.has(row.guideId));
          const skipped = bad.length;
          const eligible = parsed.rows.filter((row) => mapped.has(row.guideId) && row.endsAt.getTime() > now && row.startsAt.getTime() < now + 7 * 24 * hour);
          if (!eligible.length) return bad.length ? `${bad[0].reason} (${skipped} ${skipped === 1 ? "programme" : "programmes"} skipped.)` : null;
          // Over the cap, keep the earliest programmes.
          const rows = [...new Map(eligible.map((row) => [JSON.stringify([row.guideId, row.startsAt]), row])).values()]
            .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).slice(0, maxProgrammes);
          await tx.iptvGuideProgramme.deleteMany();
          for (let start = 0; start < rows.length; start += 1000) await tx.iptvGuideProgramme.createMany({ data: rows.slice(start, start + 1000) });
          return { programmes: rows.length, guideChannels: new Set(rows.map((row) => row.guideId)).size, skipped };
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
