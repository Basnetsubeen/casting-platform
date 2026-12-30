import { randomUUID } from "node:crypto";
import net from "node:net";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { Refused, type ReviewItem, type ReviewSource } from "../review.js";
import { zodMessage } from "../zod-message.js";
import type { OrderLine } from "./orders.js";

const ID = "kitchen-printers", EVERY = 5_000, OLD = 12 * 3_600_000, TELL = 2 * 60_000;
const INSIDE = /^(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$/;
/** Only addresses hotels use inside, on the ports receipt printers listen on, so this can't be pointed at anything else. */
export const printerSchema = z.strictObject({
  id: z.string().max(40).optional(), name: z.string().trim().min(1, "Name the printer").max(40),
  host: z.string().trim().refine((v) => net.isIPv4(v) && INSIDE.test(v), "Enter the printer’s address in the hotel, such as 10.10.40.30"),
  port: z.number().int().min(9100, "Printers use ports 9100 to 9109").max(9109, "Printers use ports 9100 to 9109"),
  /** Empty prints every menu. */
  menus: z.array(z.string().max(80)).max(50), columns: z.union([z.literal(32), z.literal(42), z.literal(48)]),
});
type Printer = z.infer<typeof printerSchema> & { id: string; since: number };
type Slip = { number: number; room: string; createdAt: Date; dueAt: Date; note: string | null; lines: Pick<OrderLine, "name" | "qty">[] };

/** Every printer knows these letters. Anything else, above all control characters in a guest's note, never reaches it. */
const plain = (s: string) => s.normalize("NFKD").replace(/[\p{M}\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" ? " " : "")).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/[^\x20-\x7e]/g, "?");
function wrap(text: string, columns: number, indent = "") {
  const out: string[] = []; let line = "";
  for (let word of plain(text).split(" ")) {
    while (word.length > columns - indent.length) { if (line) { out.push(line); line = ""; } out.push((out.length ? indent : "") + word.slice(0, columns - indent.length)); word = word.slice(columns - indent.length); }
    if (line && line.length + 1 + word.length > columns) { out.push(line); line = ""; }
    line = line ? line + " " + word : (out.length ? indent : "") + word;
  }
  return [...out, line].join("\n");
}
const clock = (d: Date) => String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
/** ESC/POS, which nearly every receipt printer understands. */
export function ticket(o: Slip, columns: number, title = ""): Buffer {
  const big = "\x1d!\x11", tall = "\x1d!\x01", normal = "\x1d!\x00", rule = "-".repeat(columns) + "\n";
  return Buffer.from("\x1b@" + (title ? big + wrap(title, columns / 2) + "\n" + normal : "") + big + wrap("ROOM " + o.room, columns / 2) + "\n" + normal
    + `Order ${o.number}\nOrdered ${clock(o.createdAt)}, due ${clock(o.dueAt)}\n` + rule + tall + o.lines.map((l) => wrap(`${l.qty} x ${l.name}`, columns, "  ") + "\n").join("") + normal + rule
    + (o.note ? tall + wrap("Note: " + o.note, columns) + "\n" + normal + rule : "") + "\x1dV\x42\x03", "latin1");
}

export class NotPrinted extends Error { constructor(message: string, /** The ticket may exist all the same. */ readonly sent = false) { super(message); } }
const WHY: Record<string, string> = { ECONNREFUSED: "Something answers at that address, but it isn’t a printer.", EHOSTUNREACH: "Nothing answers at that address.", ENETUNREACH: "Nothing answers at that address." };
/** Asks how the printer is, prints, and waits until it has worked through the ticket. A printer that never answers gets the ticket without the check. */
export function sendTicket({ host, port }: { host: string; port: number }, data: Buffer, patience = 15_000): Promise<void> {
  return new Promise((ok, no) => {
    const socket = net.connect({ host, port });
    let step: "asked" | "sent" = "asked", talks = false, seen: number[] = [], timer = setTimeout(() => fail("Nothing answers at that address."), Math.min(patience, 5_000));
    const wait = (ms: number, then: () => void) => { clearTimeout(timer); timer = setTimeout(then, ms); };
    const fail = (message: string) => { clearTimeout(timer); socket.destroy(); no(new NotPrinted(message, step === "sent")); };
    const done = () => { clearTimeout(timer); socket.end(() => ok()); };
    const print = () => {
      step = "sent";
      socket.write(Buffer.concat([data, Buffer.from([0x1d, 0x72, 1])]), () => { if (!talks) done(); });
      if (talks) wait(patience, () => fail("The printer stopped answering while it printed."));
    };
    socket.on("error", (e: NodeJS.ErrnoException) => fail(WHY[e.code ?? ""] ?? "The connection to the printer failed."));
    socket.on("close", () => { clearTimeout(timer); no(new NotPrinted("The printer closed the connection.", step === "sent")); });
    socket.on("connect", () => { socket.write(Buffer.from([0x10, 4, 2, 0x10, 4, 4])); wait(Math.min(patience, 1_000), print); });
    socket.on("data", (d) => {
      if (step === "sent") { const b = d.find((v) => (v & 0x90) === 0); if (b === undefined) return; if (b & 0x0c) fail("The printer is out of paper."); else done(); return; }
      seen = [...seen, ...[...d].filter((v) => (v & 0x93) === 0x12)];
      talks ||= seen.length > 0;
      if (seen.length < 2) return;
      if (seen[1] & 0x60) fail("The printer is out of paper."); else if (seen[0] & 0x04) fail("The printer’s cover is open."); else if (seen[0] & 0x40) fail("The printer reports a fault."); else print();
    });
  });
}

/** Prints each new order in the kitchen, and tells staff when it can't. */
export function registerKitchen(app: FastifyInstance, db: PrismaClient, send: typeof sendTicket = sendTicket, now: () => number = Date.now) {
  const desk = { preHandler: requirePermission("guests.manage") }, owner = { preHandler: requirePermission("content.manage") };
  const fault = new Map<string, { since: number; why: string; waiting: number }>(), last = new Map<string, number>(), maybe = new Set<string>();
  const load = async () => ((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as { printers?: Printer[] } | undefined)?.printers ?? [];
  /** What this printer has to do with an order. A dish whose menu is gone is printed everywhere. */
  async function forPrinter(p: Printer, lines: OrderLine[]) {
    if (!p.menus.length) return lines;
    const items = new Map((await db.menuItemEntry.findMany({ where: { id: { in: lines.map((l) => l.itemId) } }, select: { id: true, menuId: true } })).map((i) => [i.id, i.menuId]));
    return lines.filter((l) => { const m = items.get(l.itemId); return !m || p.menus.includes(m); });
  }
  const due = (p: Printer) => db.roomOrder.findMany({ where: { minibar: false, createdAt: { gte: new Date(Math.max(p.since, now() - OLD)) }, OR: [
    { state: "NEW", NOT: { printed: { has: p.id } } }, { state: "CANCELLED", printed: { has: p.id }, NOT: { printed: { has: "x" + p.id } } }] },
    orderBy: { number: "asc" }, take: 50, include: { room: { select: { roomNumber: true } } } });
  const mark = (id: string, p: Printer, state: string) => db.roomOrder.updateMany({ where: { id }, data: { printed: { push: (state === "CANCELLED" ? "x" : "") + p.id } } });

  async function serve(p: Printer) {
    const orders = await due(p);
    for (const [i, o] of orders.entries()) {
      const lines = await forPrinter(p, o.lines as OrderLine[]), key = o.id + o.state + p.id;
      if (lines.length) {
        try { await send(p, ticket({ ...o, room: o.room.roomNumber, lines }, p.columns, o.state === "CANCELLED" ? "CANCELLED" : maybe.has(key) ? "MAY BE A COPY" : "")); }
        catch (error) {
          if ((error as NotPrinted).sent) maybe.add(key);
          fault.set(p.id, { since: fault.get(p.id)?.since ?? now(), why: (error as Error).message, waiting: orders.length - i });
          return;
        }
        last.set(p.id, now());
      }
      maybe.delete(key);
      await mark(o.id, p, o.state);
    }
    fault.delete(p.id);
  }
  let busy: Promise<unknown> | null = null;
  const round = () => (busy ??= load().then((all) => { for (const id of fault.keys()) if (!all.some((p) => p.id === id)) fault.delete(id); return Promise.all(all.map(serve)); }).finally(() => { busy = null; }));

  app.get("/api/ops/kitchen-printers", desk, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const [printers, menus] = await Promise.all([load(), db.hotelMenu.findMany({ where: { minibar: false }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } })]);
    return { menus, printers: printers.map(({ since, ...p }) => ({ ...p, fault: fault.get(p.id) ?? null, last: last.get(p.id) ?? null })) };
  });
  app.put("/api/ops/kitchen-printers", owner, async (req, reply) => {
    const b = z.strictObject({ printers: z.array(printerSchema).max(10, "Ten printers is the most.") }).safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const old = await load(), payload = { printers: b.data.printers.map((p) => { const was = old.find((o) => o.id === p.id); return { ...p, id: was?.id ?? randomUUID(), since: was?.since ?? now() }; }) };
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } });
    return reply.code(204).send();
  });
  app.post("/api/ops/kitchen-printers/test", owner, async (req, reply) => {
    const b = printerSchema.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const at = new Date(now());
    try { await send(b.data, ticket({ number: 0, room: "TEST", createdAt: at, dueAt: at, note: "This is a test. Nobody ordered this.", lines: [{ qty: 1, name: b.data.name }] }, b.data.columns)); }
    catch (error) { return reply.badGateway((error as Error).message); }
    return { ok: true };
  });
  app.post("/api/ops/orders/:id/print", desk, async (req, reply) => {
    const o = await db.roomOrder.findUnique({ where: { id: (req.params as { id: string }).id }, include: { room: { select: { roomNumber: true } } } });
    if (!o || o.minibar) return reply.notFound("This order is gone. Reload the page.");
    let printed = 0;
    for (const p of await load()) {
      const lines = await forPrinter(p, o.lines as OrderLine[]);
      if (!lines.length) continue;
      try { await send(p, ticket({ ...o, room: o.room.roomNumber, lines }, p.columns, "COPY")); printed++; } catch (error) { return reply.badGateway(`${p.name}: ${(error as Error).message}`); }
    }
    return printed ? { ok: true } : reply.conflict("No printer is set up for these dishes.");
  });

  const review: ReviewSource = {
    id: "kitchen", name: "Kitchen printers", needs: "guests.manage", kind: "service",
    async list() {
      return { past: [], items: (await load()).flatMap((p): ReviewItem[] => {
        const f = fault.get(p.id);
        if (!f || now() - f.since < TELL) return [];
        return [{ id: p.id, product: "staff", level: "critical", at: f.since, title: `${p.name} isn’t printing room orders`, detail: "It keeps trying by itself. Until then, tell the kitchen what is on the Room orders page.",
          facts: [{ label: "Reason", value: f.why }, { label: "Orders waiting", value: String(f.waiting) }, { label: "Printer", value: `${p.host}, port ${p.port}` }],
          choices: [{ id: "told", label: "The kitchen has them", does: "The orders waiting now aren’t printed. The next one is." }], alert: "A kitchen printer isn’t printing room orders" }];
      }) };
    },
    async decide(id, choice) {
      if (choice !== "told") throw new Refused(400, "Choose one of the answers shown.");
      const p = (await load()).find((v) => v.id === id);
      if (!p || !fault.has(id)) throw new Refused(409, "This is already settled. Reload the page.");
      for (const o of await due(p)) await mark(o.id, p, o.state);
      fault.delete(id);
    },
  };
  return { round, review, start() { const timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "Room orders could not be printed")), EVERY); timer.unref(); app.addHook("onClose", async () => clearInterval(timer)); } };
}
