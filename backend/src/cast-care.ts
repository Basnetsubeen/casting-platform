import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { Refused, type Past, type ReviewSource } from "./review.js";
import { zodMessage } from "./zod-message.js";

const ID = "cast-care", MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** A restarted Chromecast needs this long before it can be judged again. */
const SETTLE = 4 * MIN, AGAIN = 6 * HOUR, AT_ONCE = 3;
type State = "restarting" | "fixed" | "staff";
interface Case { id: string; room: string; step: string; at: number; state: State; tried: number; restarted?: boolean; why?: string }
interface Kept { attempts?: { id:string; at:number }[]; on: boolean; cases: Case[]; past: Past[] }
export interface CastHands {
  /** Throws when the device can't be restarted now. */
  restart: (id: string) => Promise<unknown>;
  test: (id: string) => Promise<{ ok: boolean; step: string | null }>;
  /** Rooms a guest is in or casting to are left alone. */
  empty: (room: string, id: string) => Promise<boolean>;
  /** Hold a repair for a shared network incident or a missing gateway reading. */
  networkHold?: (step:string) => Promise<string | null>;
}

/** A Chromecast that failed its test is restarted and tested again. Only what that doesn't fix reaches staff. */
export function registerCastCare(app: FastifyInstance, db: PrismaClient, hands: CastHands, now: () => number = Date.now) {
  const load = async (): Promise<Kept> => ({ on: false, cases: [], past: [], ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined) });
  const save = async (k: Kept) => { const payload = JSON.parse(JSON.stringify({ ...k, past: k.past.slice(0, 50) })); await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } }); };
  // One at a time: a test, a decision and the clock would otherwise overwrite each other's cases.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };

  const toStaff = async (c: Case, why: string) => {
    Object.assign(c, { state: "staff", why });
    const room = await db.room.findUnique({ where: { roomNumber: c.room } });
    if (room) await db.roomRequest.createMany({ data: [{ roomId: room.id, title: "Check the Chromecast: casting does not work", source: "automation" }], skipDuplicates: true });
  };
  async function mend(k: Kept, c: Case) {
    const attempts = (k.attempts ?? []).filter(a => now() - a.at < AGAIN);
    if (attempts.some(a => a.id === c.id) || (c.tried && now() - c.tried < AGAIN))
      return toStaff(c, "Another restart was attempted in the last six hours.");
    if (attempts.filter(a => now() - a.at < 10 * MIN).length >= AT_ONCE) {
      c.why = "Three restart attempts in ten minutes. Check for a shared network fault.";
      return;
    }
    const hold = await hands.networkHold?.(c.step).catch(() => "Monitoring unavailable. Verify connectivity before restarting.");
    if (hold) { c.why = hold; return; }
    if (!(await hands.empty(c.room, c.id))) {
      c.why = "The room is in use or the receiver assignment changed. Check it before retrying.";
      return;
    }
    c.tried = now();
    k.attempts = [...attempts, {id:c.id, at:c.tried}];
    // Reserve the attempt before dispatch. An interrupted or failed request must
    // not permit another restart after a controller restart or staff dismissal.
    c.why = "Restart requested. Verify the receiver before retrying.";
    await save(k);
    try { await hands.restart(c.id); c.state = "restarting"; c.restarted = true; delete c.why; }
    catch (error) { await toStaff(c, (error as Error).message || "It could not be restarted."); }
  }
  /** The result of any casting test, whoever started it. */
  const heard = (id: string, room: string | null, result: { ok: boolean; step: string | null }) => serial(async () => {
    // A guest starting a cast can interrupt a scheduled diagnostic.
    if (!result.ok && (result.step === "busy" || result.step === "interrupted")) return;
    const k = await load(), old = k.cases.find((c) => c.id === id);
    if (result.ok) {
      if (!old || old.state === "fixed") return;
      k.past.unshift({ id: `${id}/${now()}`, at: now(), by: "Aurora", product: "casting", title: `Room ${old.room}: casting`, decision: (old.restarted ?? (old.state === "restarting")) ? "Repaired by a restart" : "Works again", note: "", ...((old.restarted ?? (old.state === "restarting")) && { fixed: true as const }) });
      Object.assign(old, { state: "fixed", at: now() });
      return save(k);
    }
    if (!k.on || !room || (old && old.state !== "fixed")) return;
    const c: Case = { id, room, step: result.step ?? "", at: now(), state: "staff", tried: old?.tried ?? 0, restarted: false };
    k.cases = [...k.cases.filter((x) => x.id !== id), c];
    // Many at once is the network or the internet. Restarting every room would not mend that.
    if (k.cases.filter((x) => x.state === "restarting").length >= AT_ONCE) c.why = "Several rooms failed at once. Check the TV network and the internet first.";
    else await mend(k, c);
    await save(k);
  });
  const round = () => serial(async () => {
    const k = await load(), due = k.cases.filter((c) => c.state === "restarting" && now() - c.tried >= SETTLE);
    for (const c of due) {
      if (!(await hands.empty(c.room, c.id))) { if (now() - c.tried > DAY) await toStaff(c, "It was restarted but never tested again, because the room was in use."); continue; }
      const r = await hands.test(c.id).catch(() => ({ ok: false, step: null }));
      if (!r.ok && (r.step === "busy" || r.step === "interrupted") && now() - c.tried < DAY) continue;
      if (r.ok) { Object.assign(c, { state: "fixed", at: now() }); k.past.unshift({ id: `${c.id}/${now()}`, at: now(), by: "Aurora", product: "casting", title: `Room ${c.room}: casting`, decision: "Repaired by a restart", note: "", fixed: true }); }
      else await toStaff(c, "It still fails after a restart.");
    }
    const kept = k.cases.filter((c) => c.state !== "fixed" || now() - c.at < AGAIN);
    if (due.length || kept.length !== k.cases.length) await save({ ...k, cases: kept });
  });

  app.get("/api/ops/cast-care", { preHandler: requirePermission("devices.view") }, async (_req, reply) => { const k = await load(); return reply.header("Cache-Control", "no-store").send({ on: k.on, cases: k.cases.map(({ room, state, at }) => ({ room, state, at })) }); });
  app.put("/api/ops/cast-care", { preHandler: requirePermission("devices.manage") }, async (req, reply) => {
    const b = z.strictObject({ on: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await serial(async () => save({ ...(await load()), on: b.data.on }));
    return b.data;
  });
  const review: ReviewSource = {
    id: "casting", name: "Casting", needs: "devices.control", kind: "service",
    async list() {
      const k = await load();
      return { past: k.past, items: k.cases.filter((c) => c.state === "staff").map((c) => ({ id: c.id, product: "casting", at: c.at, level: "warning", title: `Casting does not work in room ${c.room}`, detail: c.why ?? "",
        facts: [{ label: "Room", value: c.room }, { label: "Restarted", value: c.restarted ? "Yes, by itself" : "No confirmed restart" }],
        choices: [{ id: "retest", label: "Test it again", does: "Plays a short clip on the TV. It leaves this list if that works." }, { id: "done", label: "Close it", does: "Someone looked at it. The next failed test opens it again.", danger: true }],
        alert: "Casting could not be repaired in a room" })) };
    },
    decide: (id, choice, who, note) => serial(async () => {
      const k = await load(), c = k.cases.find((x) => x.id === id && x.state === "staff");
      if (!c) throw new Refused(409, "This is already settled. Reload the page.");
      if (choice !== "retest" && choice !== "done") throw new Refused(400, "Choose one of the answers shown.");
      if (choice === "retest") {
        if (!(await hands.empty(c.room, c.id))) throw new Refused(409, "A guest is using this room. Test it later.");
        const r = await hands.test(id).catch(() => { throw new Refused(502, "The test could not start. Try again."); });
        if (!r.ok) throw new Refused(409, "It still does not work. Check the Chromecast’s power, HDMI input and Wi-Fi.");
      }
      k.cases = k.cases.filter((x) => x !== c);
      k.past.unshift({ id: `${id}/${now()}`, at: now(), by: who.name, product: "casting", title: `Room ${c.room}: casting`, decision: choice === "retest" ? "Tested again and works" : "Closed", note });
      await save(k);
    }),
  };
  return { heard, round, review, start() { const timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "Casting repairs failed")), MIN); timer.unref(); return timer; } };
}
