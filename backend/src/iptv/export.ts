import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { requireAnyPermission } from "../auth.js";

type Channel = { number: number; name: string; kind: string; source: string; guideId: string | null; category: string | null };
const xml = (s: string) => s.replace(/\p{Cc}/gu, " ").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const quoted = (s: string) => s.replace(/[\p{Cc}"]/gu, " ");
const guide = (c: Channel) => c.guideId ?? `channel-${c.number}`;
const stamp = (d: Date) => d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";

/** Players that want VLC's form of the address (an @ before the group) can have it; both open in most. */
export const m3u = (list: Channel[], at = false) => "#EXTM3U\n" + list.map((c) =>
  `#EXTINF:-1 tvg-id="${quoted(guide(c))}" tvg-chno="${c.number}" group-title="${c.kind === "RADIO" ? "Radio" : quoted(c.category ?? "TV")}",${quoted(c.name)}\n${at ? c.source.replace("://", "://@") : c.source}\n`).join("");
export const xspf = (list: Channel[], hotel: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<playlist version="1" xmlns="http://xspf.org/ns/0/"><title>${xml(hotel)}</title><trackList>\n${list.map((c) =>
  `<track><location>${xml(c.source.replace("://", "://@"))}</location><title>${xml(c.name)}</title><trackNum>${c.number}</trackNum></track>`).join("\n")}\n</trackList></playlist>\n`;
export const xmltv = (list: Channel[], rows: { guideId: string; startsAt: Date; endsAt: Date; title: string; description: string | null }[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n${list.map((c) => `<channel id="${xml(guide(c))}"><display-name>${xml(c.name)}</display-name><lcn>${c.number}</lcn></channel>`).join("\n")}\n${rows.map((r) =>
    `<programme start="${stamp(r.startsAt)}" stop="${stamp(r.endsAt)}" channel="${xml(r.guideId)}"><title>${xml(r.title)}</title>${r.description ? `<desc>${xml(r.description)}</desc>` : ""}</programme>`).join("\n")}\n</tv>\n`;

const FILES = {
  "channels.m3u": "audio/x-mpegurl", "channels-vlc.m3u": "audio/x-mpegurl", "channels.xspf": "application/xspf+xml", "guide.xml": "application/xml",
} as const;

/** The lineup and guide as files that TVs, set-top boxes and players import. */
export function registerIptvExport(app: FastifyInstance, db: PrismaClient) {
  const guard = requireAnyPermission("content.manage", "config.manage");
  app.get("/api/admin/iptv/export/:file", { onRequest: guard, preHandler: guard }, async (req, reply) => {
    const { file } = req.params as { file: string };
    if (!Object.hasOwn(FILES, file)) return reply.notFound();
    const list = await db.iptvChannel.findMany({ where: { isActive: true }, orderBy: { number: "asc" }, select: { number: true, name: true, kind: true, source: true, guideId: true, category: true } });
    const text = file === "guide.xml"
      ? xmltv(list, await db.iptvGuideProgramme.findMany({ where: { guideId: { in: list.flatMap((c) => c.guideId ?? []) }, endsAt: { gt: new Date() } }, orderBy: [{ guideId: "asc" }, { startsAt: "asc" }], take: 50_000 }))
      : file === "channels.xspf" ? xspf(list, process.env.PROPERTY_NAME ?? "Hotel TV") : m3u(list, file === "channels-vlc.m3u");
    return reply.type(FILES[file as keyof typeof FILES] + "; charset=utf-8").header("Cache-Control", "no-store").header("Content-Disposition", `attachment; filename="${file}"`).send(text);
  });
}
