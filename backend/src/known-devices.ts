import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { mac } from "./wifi-schema.js";
import { zodMessage } from "./zod-message.js";

const saved = z.strictObject({ devices: z.array(z.strictObject({ mac, name: z.string().trim().min(1, "Give the device a name").max(60, "Keep names to 60 characters").regex(/^[^\p{Cc}]*$/u, "Use plain text") })).min(1).max(500) });
const gone = z.strictObject({ macs: z.array(mac).min(1).max(500) });

/** Names for the hotel's own equipment, so anything else on a hotel network stands out. */
export function registerKnownDevices(app: FastifyInstance, db: PrismaClient) {
  const root = "/api/network/known-devices", it = { preHandler: requirePermission("network.manage") };
  app.get(root, it, async () => db.knownDevice.findMany({ orderBy: { name: "asc" }, take: 5000 }));
  app.post(root, it, async (req, reply) => {
    const body = saved.safeParse(req.body);
    if (!body.success) return reply.badRequest(zodMessage(body.error));
    const by = req.account!.username, names = new Map(body.data.devices.map((d) => [d.mac, d.name]));
    if ((await db.knownDevice.count({ where: { mac: { notIn: [...names.keys()] } } })) + names.size > 5000) return reply.badRequest("Use at most 5,000 named devices.");
    await db.$transaction([...names].map(([address, name]) => db.knownDevice.upsert({ where: { mac: address }, create: { mac: address, name, updatedBy: by }, update: { name, updatedBy: by } })));
    return { saved: names.size };
  });
  app.post(root + "/forget", it, async (req, reply) => {
    const body = gone.safeParse(req.body);
    if (!body.success) return reply.badRequest(zodMessage(body.error));
    return { removed: (await db.knownDevice.deleteMany({ where: { mac: { in: body.data.macs } } })).count };
  });
}
