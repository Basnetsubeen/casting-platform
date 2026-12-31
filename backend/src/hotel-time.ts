import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";

const ID = "hotel-time";
/** A time of day, in minutes after midnight. */
export const minuteOfDay = z.number().int().min(0).max(1439);
const saved = z.object({ timeZone: z.string().max(60).refine((v) => v === "UTC" || Intl.supportedValuesOf("timeZone").includes(v)) }).strict();

/** Kitchen hours, lobby screens and daily Wi-Fi passwords all follow the process's clock, so one setting moves them together. */
export async function useHotelTime(db: PrismaClient) {
  const s = saved.safeParse((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload);
  if (s.success) process.env.TZ = s.data.timeZone;
}
export function registerHotelTime(app: FastifyInstance, db: PrismaClient) {
  const it = { preHandler: requirePermission("config.manage") };
  const view = async () => ({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, now: new Date().toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" }), set: !!(await db.siteConfig.findUnique({ where: { id: ID }, select: { id: true } })) });
  app.get("/api/hotel-time", it, view);
  app.put("/api/hotel-time", it, async (req, reply) => {
    const body = saved.safeParse(req.body);
    if (!body.success) return reply.badRequest("Choose a time zone from the list.");
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: body.data }, update: { payload: body.data } });
    process.env.TZ = body.data.timeZone;
    return view();
  });
}
