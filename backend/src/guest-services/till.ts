import { createHmac, randomBytes } from "node:crypto";
import type { PrismaClient, RoomOrder } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { Answered, publicPost } from "../public-post.js";
import { Refused, type ReviewItem, type ReviewSource } from "../review.js";
import type { OrderLine } from "./orders.js";

const ID = "till", EVERY = 5_000, OLD = 12 * 3_600_000, TELL = 2 * 60_000, AGAIN = 60_000;
const OPEN = ["NEW", "PREPARING", "ON_THE_WAY"];
/** In `printed`: "?till" before the first try, "till" once the till said yes, "xtill" once it knows of the cancellation. */
export const tillHas = (marks: string[]) => marks.includes("till");
type Kept = { on: boolean; address: string; secret: string; bills: "us" | "till"; since: number };
type Order = RoomOrder & { room: { roomNumber: string } };

const settings = z.strictObject({
  on: z.boolean(), bills: z.enum(["us", "till"]),
  /** Left out to keep the saved one: it can hold a key, so it is never sent back. */
  address: z.string().trim().max(500).refine((v) => /^https:\/\/[^\s@]+$/.test(v) && URL.canParse(v), "Enter the full address, starting with https://.").optional(),
  newSecret: z.boolean().optional(),
});

/** Hands every room order to the hotel's till, or to the service in front of it. */
export function registerTill(app: FastifyInstance, db: PrismaClient, post: typeof publicPost = publicPost, now: () => number = Date.now) {
  const desk = { preHandler: requirePermission("guests.manage") }, owner = { preHandler: requirePermission("config.manage") };
  const load = async () => ((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Kept | undefined) ?? null;
  let fault: { since: number; why: string; waiting: number } | null = null, last: number | null = null, quiet = 0;
  const later = new Map<string, number>();

  const send = (k: Kept, body: { event: string }, id: string) => {
    const at = Math.floor(now() / 1000), sum = createHmac("sha256", k.secret).update(at + "." + JSON.stringify(body)).digest("hex");
    return post(k.address, body, { headers: { "x-signature": `t=${at},v1=${sum}`, "idempotency-key": id } });
  };
  /** No guest name: the till needs the room and what to make. */
  async function describe(k: Kept, o: Order) {
    const lines = o.lines as OrderLine[], codes = new Map((await db.menuItemEntry.findMany({ where: { id: { in: lines.map((l) => l.itemId) } }, select: { id: true, tillCode: true } })).map((i) => [i.id, i.tillCode]));
    return { id: o.id, number: o.number, room: o.room.roomNumber, placedAt: o.createdAt.toISOString(), dueAt: o.dueAt.toISOString(), note: o.note, currency: o.currency, total: o.totalCents, bill: k.bills === "till" ? "till" : "hotel",
      lines: lines.map((l) => ({ code: codes.get(l.itemId) ?? null, name: l.name, quantity: l.qty, price: l.priceCents })) };
  }
  const due = (k: Kept) => db.roomOrder.findMany({ where: { minibar: false, createdAt: { gte: new Date(Math.max(k.since, now() - OLD)) }, OR: [
    { state: { in: OPEN }, NOT: { printed: { has: "till" } } }, { state: "CANCELLED", printed: { has: "?till" }, NOT: { printed: { has: "xtill" } } }] },
    orderBy: { number: "asc" }, take: 50, include: { room: { select: { roomNumber: true } } } });
  const mark = (id: string, m: string) => db.roomOrder.updateMany({ where: { id, NOT: { printed: { has: m } } }, data: { printed: { push: m } } });

  async function serve() {
    const k = await load();
    if (!k?.on) { fault = null; return; }
    if (now() < quiet) return;
    const orders = await due(k);
    let why = "", waiting = 0;
    for (const [i, o] of orders.entries()) {
      if (now() < (later.get(o.id) ?? 0)) { waiting++; why ||= fault?.why ?? ""; continue; }
      const gone = o.state === "CANCELLED";
      // Before it leaves, so an answer that gets lost is never taken for "the till doesn't have it".
      if (!gone) await mark(o.id, "?till");
      try { await send(k, { event: gone ? "order.cancelled" : "order.placed", order: await describe(k, o) } as { event: string }, o.id + (gone ? ":cancelled" : ":placed")); }
      catch (error) {
        why = (error as Error).message;
        // It read this order and doesn't want it: the next one may be fine. Anything else is about the till itself.
        if (error instanceof Answered && [400, 409, 422].includes(error.status)) { later.set(o.id, now() + AGAIN); waiting++; continue; }
        waiting = orders.length - i; quiet = now() + AGAIN / 2; break;
      }
      await mark(o.id, gone ? "xtill" : "till");
      later.delete(o.id); last = now();
    }
    for (const id of later.keys()) if (!orders.some((o) => o.id === id)) later.delete(id);
    fault = waiting ? { since: fault?.since ?? now(), why, waiting } : null;
  }
  let busy: Promise<void> | null = null;
  const round = () => (busy ??= serve().finally(() => { busy = null; }));

  /** Who puts a delivered order on the room bill. "unsure" when the till was asked and never said yes. */
  async function bills(o: { printed: string[] }): Promise<"us" | "till" | "unsure"> {
    if (!o.printed.includes("?till") || (await load())?.bills !== "till") return "us";
    return tillHas(o.printed) ? "till" : "unsure";
  }

  app.get("/api/ops/till", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const k = await load(), uncoded = await db.menuItemEntry.count({ where: { tillCode: null, priceCents: { not: null }, menu: { ordering: true, minibar: false } } });
    return { on: !!k?.on, host: k ? new URL(k.address).hostname : null, bills: k?.bills ?? "us", uncoded, fault, last };
  });
  app.put("/api/ops/till", owner, async (req, reply) => {
    const b = settings.safeParse(req.body), old = await load();
    if (!b.success) return reply.badRequest(b.error.issues[0]?.path[0] === "address" ? b.error.issues[0].message : "Choose who puts orders on the room bill.");
    const { newSecret, ...next } = b.data, address = next.address ?? old?.address;
    if (!address) return reply.badRequest("Enter the full address, starting with https://.");
    const fresh = !old || newSecret ? randomBytes(32).toString("base64url") : null;
    // What was ordered before the till was connected is already being made.
    const payload: Kept = { ...next, address, secret: fresh ?? old!.secret, since: old?.on ? old.since : now() };
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } });
    quiet = 0;
    return { secret: fresh };
  });
  app.post("/api/ops/till/test", owner, async (_req, reply) => {
    const k = await load();
    if (!k) return reply.conflict("Save the till’s address first.");
    try { await send(k, { event: "test" }, "test:" + now()); } catch (error) { return reply.badGateway((error as Error).message); }
    return { ok: true };
  });

  const review: ReviewSource = {
    id: "till", name: "Till", needs: "guests.manage", kind: "service",
    async list() {
      if (!fault || now() - fault.since < TELL) return { past: [], items: [] };
      const item: ReviewItem = { id: "till", product: "staff", level: "critical", at: fault.since, title: "The till isn’t taking room orders", detail: "It keeps trying by itself. Until then, enter the orders on the Room orders page by hand.",
        facts: [{ label: "Reason", value: fault.why }, { label: "Orders waiting", value: String(fault.waiting) }],
        choices: [{ id: "entered", label: "They’re in the till", does: "The orders waiting now aren’t sent. The next one is." }], alert: "The till isn’t taking room orders" };
      return { past: [], items: [item] };
    },
    async decide(_id, choice) {
      if (choice !== "entered") throw new Refused(400, "Choose one of the answers shown.");
      const k = await load();
      if (!k || !fault) throw new Refused(409, "This is already settled. Reload the page.");
      for (const o of await due(k)) for (const m of o.state === "CANCELLED" ? ["xtill"] : ["?till", "till"]) await mark(o.id, m);
      fault = null;
    },
  };
  return { round, bills, review, start() { const timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "Room orders could not be sent to the till")), EVERY); timer.unref(); app.addHook("onClose", async () => clearInterval(timer)); } };
}
