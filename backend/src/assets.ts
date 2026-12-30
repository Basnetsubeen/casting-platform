import type { Asset, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { Refused, type ReviewItem, type ReviewSource } from "./review.js";
import { zodMessage } from "./zod-message.js";

const DAY = 86_400_000, WARN = 60;
const day = z.string().regex(/^20\d\d-\d\d-\d\d$/, "Enter a date").refine((v) => { const d = new Date(v + "T00:00:00Z"); return !Number.isNaN(+d) && d.toISOString().startsWith(v); }, "Enter a real date").nullable();
const text = (max: number) => z.string().trim().max(max).default("");
const body = z.strictObject({ name: z.string().trim().min(1, "Enter what it is").max(80), quantity: z.number().int().min(1).max(100_000), place: text(80), serials: text(4000), supplier: text(200), warrantyUntil: day, supportUntil: day, note: text(500) });

const ENDS = { warrantyUntil: "warranty", supportUntil: "maker’s support" } as const;
/** The first date of the two that needs a decision: from 60 days ahead until someone settles it. */
export function ending(a: Pick<Asset, "warrantyUntil" | "supportUntil">, now: number): { what: string; until: string; days: number } | null {
  const d = new Date(now), today = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return (Object.keys(ENDS) as (keyof typeof ENDS)[]).flatMap((k) => (a[k] ? [{ what: ENDS[k], until: a[k]!, days: Math.round((Date.parse(a[k] + "T00:00:00Z") - today) / DAY) }] : []))
    .filter((e) => e.days <= WARN).sort((x, y) => y.days - x.days)[0] ?? null;
}

/** What the hotel bought, with a reminder before its warranty or support ends. */
export function registerAssets(app: FastifyInstance, db: PrismaClient, now: () => number = Date.now) {
  const it = { preHandler: requirePermission("config.manage") }, root = "/api/ops/assets", id = (req: { params: unknown }) => (req.params as { id: string }).id;
  app.get(root, it, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return (await db.asset.findMany({ orderBy: { name: "asc" }, take: 2000 })).map((a) => ({ ...a, ending: ending(a, now()) }));
  });
  app.post(root, it, async (req, reply) => {
    const b = body.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await db.asset.count() >= 2000) return reply.conflict("Two thousand entries is the most. Put the same model on one line with its number.");
    return reply.code(201).send(await db.asset.create({ data: { ...b.data, updatedBy: req.account!.username } }));
  });
  app.put(root + "/:id", it, async (req, reply) => {
    const b = body.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const old = await db.asset.findUnique({ where: { id: id(req) } });
    if (!old) return reply.notFound("It was removed. Reload the page.");
    // A new date needs a new decision when it comes near.
    const again = old.warrantyUntil !== b.data.warrantyUntil || old.supportUntil !== b.data.supportUntil;
    await db.asset.updateMany({ where: { id: old.id }, data: { ...b.data, updatedBy: req.account!.username, ...(again ? { settledBy: null, settledAt: null, settledNote: null } : {}) } });
    return reply.code(204).send();
  });
  app.delete(root + "/:id", it, async (req, reply) => { await db.asset.deleteMany({ where: { id: id(req) } }); return reply.code(204).send(); });

  const review: ReviewSource = {
    id: "warranty", name: "Warranties", needs: "config.manage", kind: "service",
    async list() {
      const rows = await db.asset.findMany({ where: { OR: [{ warrantyUntil: { not: null } }, { supportUntil: { not: null } }] } });
      return { past: [], items: rows.flatMap((a): ReviewItem[] => {
        const e = ending(a, now()); if (!e) return [];
        return [{ id: a.id, product: "gateway", level: "warning", at: Date.parse(e.until + "T00:00:00Z") - WARN * DAY,
          title: `${a.name}: ${e.what} ${e.days < 0 ? "has ended" : e.days === 0 ? "ends today" : `ends in ${e.days} ${e.days === 1 ? "day" : "days"}`}`,
          detail: "Report open faults to the supplier before that day, then extend it or plan a replacement.",
          facts: [{ label: "Until", value: e.until }, { label: "How many", value: String(a.quantity) }, ...(a.place ? [{ label: "Where", value: a.place }] : []), ...(a.supplier ? [{ label: "Supplier", value: a.supplier }] : [])],
          choices: [{ id: "arranged", label: "It’s arranged", does: "It leaves this list until you change its dates." }],
          ...(a.settledAt ? { settled: { by: a.settledBy ?? "", at: +a.settledAt, note: a.settledNote ?? "" } } : {}), alert: e.days < 0 ? "A warranty or support contract has ended" : "A warranty or support contract ends soon" }];
      }) };
    },
    async decide(assetId, choice, who, note) {
      if (choice !== "arranged") throw new Refused(400, "Choose one of the answers shown.");
      const { count } = await db.asset.updateMany({ where: { id: assetId, settledAt: null }, data: { settledBy: who.name, settledAt: new Date(now()), settledNote: note } });
      if (!count) throw new Refused(409, "This is already settled. Reload the page.");
    },
  };
  return { review };
}
