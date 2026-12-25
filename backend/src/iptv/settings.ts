import { allowedHeadend } from "../guest-network.js";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { zodMessage } from "../zod-message.js";
import type { ChannelHealth } from "./routes.js";

export type IptvSettings = { interfaceName: string | null; maxChannels: number; phoneLiveTv: boolean; maxConversions: "auto" | number; /** How far guests can go back in live TV. 0 is off. */ rewindMinutes: number;
  /** Hours that chosen channels are kept, so guests can watch earlier programmes. 0 is off. */ catchupHours: number; catchupGb: number; catchupChannels: string[] };
export const REWIND = [0, 5, 15, 30], CATCHUP = [0, 6, 24, 48, 72];
/** Listings are kept this long after a programme ends, as long as the longest recording. */
export const PAST = 72 * 3_600_000;
const CONVERSIONS = "Choose Automatic or a whole number from 0 to 32";
// A settings bag, not a channel: a left-out field keeps its stored value.
const body = z.object({
  interfaceName: z.string().trim().regex(/^[A-Za-z0-9_.:@-]{1,15}$/, "Enter a network interface name such as eth1").nullable(),
  maxChannels: z.number().int("Enter a whole number from 1 to 64").min(1, "Enter a whole number from 1 to 64").max(64, "Enter a whole number from 1 to 64"),
  phoneLiveTv: z.boolean(),
  maxConversions: z.custom<"auto" | number>((v) => v === "auto" || (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 32), CONVERSIONS),
  rewindMinutes: z.number().refine((v) => REWIND.includes(v), "Choose 5, 15 or 30 minutes, or off"),
  catchupHours: z.number().refine((v) => CATCHUP.includes(v), "Choose 6, 24, 48 or 72 hours, or off"),
  catchupGb: z.number().int().min(20, "Allow at least 20 GB").max(20_000, "Allow at most 20,000 GB"),
  catchupChannels: z.array(z.string().regex(/^[\w-]{1,64}$/)).max(32, "Choose up to 32 channels").transform((v) => [...new Set(v)]),
}).partial();

/** SiteConfig id "iptv". */
export async function getIptvSettings(db: PrismaClient): Promise<IptvSettings> {
  const row = await db.siteConfig.findUnique({ where: { id: "iptv" } });
  const p = (row?.payload ?? {}) as { interfaceName?: unknown; maxChannels?: unknown; phoneLiveTv?: unknown; maxConversions?: unknown; rewindMinutes?: unknown; catchupHours?: unknown; catchupGb?: unknown; catchupChannels?: unknown };
  const max = p.maxChannels;
  return {
    interfaceName: typeof p.interfaceName === "string" && p.interfaceName && allowedHeadend(p.interfaceName) ? p.interfaceName : null,
    maxChannels: typeof max === "number" && Number.isInteger(max) && max >= 1 && max <= 64 ? max : 16,
    phoneLiveTv: p.phoneLiveTv === true,
    maxConversions: typeof p.maxConversions === "number" && Number.isInteger(p.maxConversions) && p.maxConversions >= 0 && p.maxConversions <= 32 ? p.maxConversions : "auto",
    rewindMinutes: REWIND.includes(p.rewindMinutes as number) ? (p.rewindMinutes as number) : 0,
    catchupHours: CATCHUP.includes(p.catchupHours as number) ? (p.catchupHours as number) : 0,
    catchupGb: typeof p.catchupGb === "number" && p.catchupGb >= 20 ? p.catchupGb : 200,
    catchupChannels: Array.isArray(p.catchupChannels) ? p.catchupChannels.filter((v): v is string => typeof v === "string") : [],
  };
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
    if(parsed.data.interfaceName && !allowedHeadend(parsed.data.interfaceName)) return reply.badRequest("Choose an active IPTV, VLAN, management or WAN interface.");
    const payload = { ...await getIptvSettings(db), ...parsed.data };
    await db.siteConfig.upsert({ where: { id: "iptv" }, create: { id: "iptv", payload }, update: { payload } });
    void health.refreshTargets?.().catch(() => {});
    return payload;
  });
}
