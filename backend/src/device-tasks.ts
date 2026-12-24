import type { DeviceTask, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import type { DeviceManagerCall } from "./device-routes.js";
import { zodMessage } from "./zod-message.js";

type Device = { id: string; name: string; roomNumber?: string; state: { status: string } };
const MAX_TRIES = 3;
const body = z.object({
  ids: z.array(z.string().min(1).max(80)).min(1, "Choose at least one TV").max(1000),
  action: z.string().regex(/^[\w-]+:[\w-]+$/),
  args: z.record(z.string().max(40), z.string().max(500)).default({}),
  runAt: z.iso.datetime({ offset: true }).nullable().default(null),
  hours: z.number().int().min(1).max(24 * 14),
}).strict();

/** Runs an action once on each TV when it is next on. It only sends what staff asked for, at most three times, and gives up at the end of its window. */
export class TaskRunner {
  private busy: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  constructor(private readonly db: PrismaClient, private readonly call: DeviceManagerCall, private readonly log: { warn: (m: string) => void }, private readonly now: () => Date = () => new Date()) {}
  start(everyMs = 30_000) { this.timer ??= setInterval(() => void this.runOnce(), everyMs); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  runOnce(): Promise<void> {
    this.busy ??= this.pass().catch(() => this.log.warn("Waiting TV actions could not be run")).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async pass() {
    const now = this.now(), tasks = this.db.deviceTask;
    // Only this process sends, so one still marked as going out was cut off by a restart. Sending it again could restart a TV twice.
    if (!this.started) await tasks.updateMany({ where: { state: "RUNNING" }, data: { state: "FAILED", doneAt: now, message: "The server restarted while this was being sent. Check the TV." } });
    this.started = true;
    await tasks.updateMany({ where: { state: "WAITING", expiresAt: { lte: now } }, data: { state: "EXPIRED", doneAt: now, message: "The TV did not come on in time." } });
    await tasks.deleteMany({ where: { doneAt: { lt: new Date(now.getTime() - 30 * 86_400_000) } } });
    const due = await tasks.findMany({ where: { state: "WAITING", runAt: { lte: now } }, orderBy: { createdAt: "asc" }, take: 500 });
    if (!due.length) return;
    const { status, body } = await this.call("GET", "devices");
    if (status !== 200) return;
    const devices = new Map((body as Device[]).map((d) => [d.id, d]));
    const seen = new Set<string>(), ready: DeviceTask[] = [];
    for (const t of due) {
      const d = devices.get(t.deviceId);
      if (!d) await tasks.updateMany({ where: { id: t.id, state: "WAITING" }, data: { state: "FAILED", doneAt: now, message: "This TV was removed." } });
      // One action a TV per pass, in the order they were asked for.
      else if (["online", "degraded"].includes(d.state.status) && !seen.has(t.deviceId)) { seen.add(t.deviceId); ready.push(t); }
    }
    for (let i = 0; i < ready.length; i += 10) await Promise.all(ready.slice(i, i + 10).map((t) => this.send(t)));
  }
  private async send(t: DeviceTask) {
    const tasks = this.db.deviceTask, tries = t.tries + 1;
    if (!(await tasks.updateMany({ where: { id: t.id, state: "WAITING" }, data: { state: "RUNNING", tries } })).count) return;
    let ok = false, final = false, message = "The TV service did not answer.";
    try {
      const r = await this.call("POST", `devices/${encodeURIComponent(t.deviceId)}/actions/${t.action}`, { args: t.args }, t.createdBy);
      const b = r.body as { ok?: boolean; message?: string } | null;
      ok = r.status === 200 && b?.ok !== false;
      final = r.status === 404 || r.status === 400;
      message = b?.message ?? (ok ? "Done." : "The TV refused it.");
    } catch { final = true; message = "No answer, so it may have worked. Check the TV."; }
    const done = ok || final || tries >= MAX_TRIES;
    await tasks.update({ where: { id: t.id }, data: { state: ok ? "DONE" : done ? "FAILED" : "WAITING", message: message.slice(0, 300), doneAt: done ? this.now() : null, ...(done ? {} : { runAt: new Date(this.now().getTime() + 5 * 60_000) }) } });
  }
}

export function registerDeviceTasks(app: FastifyInstance, db: PrismaClient, call: DeviceManagerCall): TaskRunner {
  const runner = new TaskRunner(db, call, app.log);
  app.addHook("onClose", async () => runner.stop());
  app.get("/api/device-tasks", { preHandler: requirePermission("devices.view") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return db.deviceTask.findMany({ orderBy: [{ doneAt: { sort: "desc", nulls: "first" } }, { runAt: "asc" }], take: 1000 });
  });
  app.post("/api/device-tasks", { preHandler: requirePermission("devices.control") }, async (req, reply) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { action, args, hours } = parsed.data, ids = [...new Set(parsed.data.ids)], runAt = new Date(Math.max(Date.now(), parsed.data.runAt ? Date.parse(parsed.data.runAt) : 0));
    if (runAt.getTime() > Date.now() + 90 * 86_400_000) return reply.badRequest("Choose a time in the next 90 days.");
    const list = await call("GET", "devices").catch(() => null);
    if (list?.status !== 200) return reply.badGateway("Device manager service unavailable");
    const known = new Map((list.body as Device[]).map((d) => [d.id, d]));
    if (ids.some((i) => !known.has(i))) return reply.badRequest("One of those TVs was removed. Reload the page.");
    // Asked of each TV, so nothing waits for days only to fail as unsupported.
    const offers = await Promise.all(ids.map(async (i) => ((await call("GET", `devices/${encodeURIComponent(i)}/actions`)).body as { key: string; label: string }[]).find((a) => a.key === action)));
    const label = offers.find(Boolean)?.label, able = ids.filter((_, i) => offers[i]);
    if (!label) return reply.badRequest("None of those TVs can do that.");
    await db.deviceTask.createMany({ data: able.map((i) => ({ deviceId: i, deviceName: known.get(i)!.name, roomNumber: known.get(i)!.roomNumber ?? null, action, label, args, runAt, expiresAt: new Date(runAt.getTime() + hours * 3_600_000), createdBy: "console:" + req.account!.username })) });
    void runner.runOnce();
    return reply.code(201).send({ added: able.length, skipped: ids.length - able.length });
  });
  app.delete("/api/device-tasks/:id", { preHandler: requirePermission("devices.control") }, async (req, reply) => {
    const { count } = await db.deviceTask.deleteMany({ where: { id: (req.params as { id: string }).id, state: "WAITING" } });
    return count ? reply.code(204).send() : reply.conflict("This has already been sent.");
  });
  return runner;
}
