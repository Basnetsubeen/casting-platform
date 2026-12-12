import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { zodMessage } from "../zod-message.js";
import type { ChannelHealth } from "./routes.js";

export type IptvSettings = { interfaceName: string | null };
const body = z.object({ interfaceName: z.string().trim().regex(/^[A-Za-z0-9_.:@-]{1,15}$/, "Enter a network interface name such as eth1").nullable() });

/** SiteConfig id "iptv". */
export async function getIptvSettings(db: PrismaClient): Promise<IptvSettings> {
  const row = await db.siteConfig.findUnique({ where: { id: "iptv" } });
  const name = (row?.payload as { interfaceName?: unknown } | null)?.interfaceName;
  return { interfaceName: typeof name === "string" && name ? name : null };
}

export function registerIptvSettings(app: FastifyInstance, db: PrismaClient, health: ChannelHealth) {
  const guard = requirePermission("config.manage");
  const opts = { onRequest: guard, preHandler: guard };
  app.get("/api/admin/iptv/settings", opts, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return getIptvSettings(db);
  });
  app.put("/api/admin/iptv/settings", opts, async (req, reply) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const payload = { interfaceName: parsed.data.interfaceName };
    await db.siteConfig.upsert({ where: { id: "iptv" }, create: { id: "iptv", payload }, update: { payload } });
    void health.refreshTargets?.().catch(() => {});
    return payload;
  });
}
