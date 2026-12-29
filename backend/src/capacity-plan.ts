import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";

const count = z.number().int().min(0).max(1_000_000);
const rate = count.min(1);
const fields = z.object({
  counts: z.tuple([count, count, count, count, rate, rate]),
  reserve: z.number().refine(n => [10,20,25,30,40,50].includes(n)),
  revision: z.guid().nullable()
}).strict();

// Estimates stay independent of the active firewall and its trial/rollback state.
export function registerCapacityPlan(app: FastifyInstance, db: PrismaClient) {
  const id = "firewall-capacity-plan";
  app.route({
    method: ["GET", "PUT"], url: "/api/network/capacity-plan",
    preHandler: requirePermission("network.manage"),
    handler: async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (req.method === "GET") {
        const row = await db.siteConfig.findUnique({ where: { id } });
        return { plan: row?.payload ?? null };
      }
      const input = fields.safeParse(req.body);
      if (!input.success) return reply.badRequest("Check the device counts, rates and reserve.");
      const { revision, ...values } = input.data;
      const payload = { ...values, revision: randomUUID(), actor: req.account!.username, savedAt: new Date().toISOString() };
      const result = revision
        ? await db.siteConfig.updateMany({ where: { id, payload: { path: ["revision"], equals: revision } }, data: { payload } })
        : await db.siteConfig.createMany({ data: [{id, payload}], skipDuplicates: true });
      if (result.count !== 1) return reply.conflict("Another administrator saved a plan. Reload the saved values before editing.");
      return { plan: payload };
    }
  });
}
