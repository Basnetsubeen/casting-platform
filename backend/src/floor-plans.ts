import { Prisma, type FloorPlan, type PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { decodeImage, imageBody } from "./fleet/wireless.js";

const name = z.string().trim().min(1).max(60), share = z.number().min(0).max(1);
const added = imageBody.extend({ name });
const changed = z.strictObject({
  name, /** How wide the whole drawing is in real life. */ metres: z.number().min(1).max(2000).nullable(), walls: z.enum(["open", "light", "solid"]),
  /** Access points by the controller's own ID, as a share of the drawing's width and height. */
  points: z.array(z.strictObject({ id: z.string().min(1).max(80), x: share, y: share })).max(500).refine((p) => new Set(p.map((x) => x.id)).size === p.length),
  /** Walls that stand out, from end to end. */
  barriers: z.array(z.strictObject({ x1: share, y1: share, x2: share, y2: share, kind: z.enum(["light", "brick", "concrete", "metal"]) })).max(300),
  /** The floor right under this one. */ below: z.string().min(1).max(40).nullable(),
  /** A place that is the same on every drawing, and how tall this drawing is for its width, so that floors can be laid on each other. */
  anchor: z.strictObject({ x: share, y: share, tall: z.number().min(0.01).max(100) }).nullable(),
  /** The version this change was made to. */ at: z.iso.datetime(),
});
const MOST = 100;
const shown = (p: Omit<FloorPlan, "data" | "mime">) => ({ id: p.id, name: p.name, metres: p.metres, walls: p.walls, points: p.points, barriers: p.barriers, below: p.below, anchor: p.anchor, at: p.updatedAt });
const problem = (e: unknown) => (e instanceof Prisma.PrismaClientKnownRequestError ? e.code : "");

/** Drawings of the hotel's floors with its access points on them, for the Wi-Fi coverage page. Staff only: they show where everything is. */
export function registerFloorPlans(app: FastifyInstance, db: PrismaClient) {
  const it = { preHandler: requirePermission("network.manage") }, idOf = (req: { params: unknown }) => (req.params as { id: string }).id, select = { id: true, name: true, metres: true, walls: true, points: true, barriers: true, below: true, anchor: true, updatedAt: true };
  const taken = "Another floor has that name.", gone = "This floor isn't here any more.";
  app.get("/api/floor-plans", it, async () => (await db.floorPlan.findMany({ select, orderBy: { name: "asc" } })).map(shown));
  app.get("/api/floor-plans/:id/picture", it, async (req, reply) => {
    const p = await db.floorPlan.findUnique({ where: { id: idOf(req) } });
    return p ? reply.type(p.mime).header("x-content-type-options", "nosniff").header("cache-control", "private, no-store").send(p.data) : reply.notFound(gone);
  });
  app.post("/api/floor-plans", { ...it, bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    const b = added.safeParse(req.body);
    if (!b.success) return reply.badRequest("Give the floor a name, and a PNG, JPEG or WebP picture of up to 4 MB.");
    let data: Buffer;
    try { data = decodeImage(b.data).data; } catch { return reply.badRequest("This file isn't a PNG, JPEG or WebP picture of up to 4 MB."); }
    if (await db.floorPlan.count() >= MOST) return reply.conflict(`There can be ${MOST} floors. Delete one first.`);
    try { return reply.code(201).send(shown(await db.floorPlan.create({ data: { name: b.data.name, mime: b.data.mime, data }, select }))); }
    catch (e) { if (problem(e) === "P2002") return reply.conflict(taken); throw e; }
  });
  app.put("/api/floor-plans/:id", it, async (req, reply) => {
    const b = changed.safeParse(req.body);
    if (!b.success) return reply.badRequest("Check the name, and that the drawing is between 1 and 2,000 metres wide.");
    const { at, anchor, ...rest } = b.data, where = { id: idOf(req) }, data = { ...rest, anchor: anchor ?? Prisma.DbNull };
    if (rest.below === where.id) return reply.badRequest("A floor can't be under itself.");
    try { return shown(await db.floorPlan.update({ where: { ...where, updatedAt: new Date(at) }, data, select })); }
    catch (e) {
      if (problem(e) === "P2002") return reply.conflict(taken);
      if (problem(e) !== "P2025") throw e;
      return await db.floorPlan.count({ where }) ? reply.conflict("Someone else changed this floor. Open it again, then make your change.") : reply.notFound(gone);
    }
  });
  app.delete("/api/floor-plans/:id", it, async (req, reply) => ((await db.floorPlan.deleteMany({ where: { id: idOf(req) } })).count ? reply.code(204).send() : reply.notFound(gone)));
}
