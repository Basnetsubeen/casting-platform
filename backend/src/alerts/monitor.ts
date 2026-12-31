import type { Diagnostics } from "./guest-diagnostics.js";
import { checkQuality, type JourneyMeter, type Quality } from "./quality.js";
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { requireAnyPermission, requirePermission } from "../auth.js";
import { AlertEngine, type Condition } from "./engine.js";
import type { Reading, Snapshot } from "./checks.js";
import { registerMetrics, Telemetry } from "./telemetry.js";
import { REMIND_MS } from "./email.js";

const fields = ({ key, severity, title, detail, page, kind }: Condition) =>
  ({ key, severity, title, detail, page, kind });
const select = { id:true, title:true, detail:true, severity:true, openedAt:true, clearedAt:true,
  ackAt:true, ackBy:true, reopenCount:true };
const every = 30_000;
const episode = z.strictObject({
  reopenCount: z.number().int().min(0).max(2147483647),
  severity: z.enum(["warning", "critical"]),
});

export function registerMonitor(app: FastifyInstance, db: PrismaClient, sample: (now: number) => Promise<Snapshot>,
  afterTick?: (services: Reading[]) => Promise<void>, meter?: JourneyMeter, diagnose?: (snapshot: Snapshot, now: number) => Promise<Diagnostics>) {
  let diagnostics: Diagnostics | undefined;
  let latest:Quality|undefined;
  let engine = new AlertEngine();
  const telemetry = new Telemetry();
  registerMetrics(app, telemetry, process.env.MONITOR_SCRAPE_SHA256);
  let running = false;
  let timer: NodeJS.Timeout | undefined;
  let pruneAt = 0;

  async function tick() {
    if (running) return;
    running = true;
    try {
      const now = new Date();
      const snapshot = await sample(now.valueOf());
      const outcomes=meter?.snapshot(snapshot.resources);
      if(outcomes) checkQuality(snapshot,outcomes,snapshot.hostAt,meter);
      let report: Diagnostics | undefined;
      try { report = await diagnose?.(snapshot, now.valueOf()); }
      catch {
        snapshot.skipped.push("experience:", "player:", "stream:", "guide:");
        app.log.warn("Guest diagnostics unavailable");
      }
      if (telemetry.stale(now.valueOf())) engine = new AlertEngine();
      await db.$transaction(async tx => {
        // Serialize any overlapping appliance processes during a rolling restart.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(98461023)`;
        const recent = await tx.alert.findMany({ where: {
          OR: [{ clearedAt: null }, { clearedAt: { gte: new Date(now.valueOf() - 600000) } }],
        } });
        const previous = new Map(recent.map(r => [r.id, r]));
        const actions = engine.step(snapshot, recent, now);
        const creates = [];
        const clears: string[] = [];
        for (const a of actions) {
          if (a.type === "clear") { clears.push(a.id); continue; }
          const data = fields(a.condition);
          if (a.type === "open") creates.push({ ...data, openedAt: a.openedAt });
          else if (a.type === "reopen") {
            await tx.alert.update({ where: { id: a.id }, data: { ...data, clearedAt: null,
              ackAt: null, ackBy: null, ackNote: null, reopenCount: { increment: 1 } } });
          } else {
            const old = previous.get(a.id)!;
            if (old.detail !== data.detail || old.title !== data.title || old.severity !== data.severity) {
              const escalate = old.severity !== data.severity && data.severity === "critical";
              // Email goes out once the alert has stayed critical for five minutes, so a blip sends nothing.
              await tx.alert.update({ where: { id: a.id }, data: { ...data,
                ...(escalate && { ackAt: null, ackBy: null, ackNote: null, remindedAt: new Date(now.valueOf() - REMIND_MS + 5 * 60000) }) } });
            }
          }
        }
        if (creates.length) await tx.alert.createMany({ data: creates });
        if (clears.length) await tx.alert.updateMany({ where: { id: { in: clears } }, data: { clearedAt: now } });
        if (now.valueOf() >= pruneAt) await tx.alert.deleteMany({ where: { clearedAt: { lt: new Date(now.valueOf() - 90 * 86400000) } } });
      });
      if (now.valueOf() >= pruneAt) pruneAt = now.valueOf() + 86400000;
      telemetry.record(now.valueOf(), snapshot);
      latest=outcomes;
      diagnostics=report;
      // Not awaited: a slow mail server must not delay the checks.
      void afterTick?.(snapshot.services);
    } catch (error) {
      engine = new AlertEngine();
      app.log.error({ error }, "Service monitoring cycle failed");
    } finally { running = false; }
  }

  const read = requirePermission("system.view");
  app.get("/api/ops/monitor", { preHandler: read }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = Date.now();
    const { at, last } = telemetry;
    const stale = telemetry.stale(now);
    const summary = { checkedAt: at || null, stale };
    if ((req.query as { brief?: string }).brief === "1") {
      const where = { clearedAt: null, ackAt: null };
      const rows = await db.alert.findMany({ where, orderBy: { openedAt: "desc" }, select: { id: true, reopenCount: true, severity: true } });
      return { ...summary, unacknowledged: rows.length, episodes: rows.map(row => row.id + "-" + row.reopenCount + "-" + row.severity) };
    }
    const [open, history] = await Promise.all([
      db.alert.findMany({ where: { clearedAt: null }, select, orderBy: [{ severity: "asc" }, { openedAt: "desc" }] }),
      db.alert.findMany({ where: { clearedAt: { not: null } }, select, orderBy: { clearedAt: "desc" }, take: 40 }),
    ]);
    return { ...summary, diagnostics:stale?undefined:diagnostics, quality:stale?undefined:latest, trends: telemetry.trends(now), feeds: stale ? undefined : last?.feeds, services: last?.services ?? [], recovery: stale ? "unavailable" : last?.recovery,
      events: last?.events ?? [], open, history };
  });

  const handle = requireAnyPermission("devices.control", "config.manage");
  app.post<{ Params: { id: string } }>("/api/ops/monitor/:id/acknowledge", { onRequest: handle }, async (req, reply) => {
    // Compare in the write itself. An old tab must not silence a new page.
    const seen = episode.safeParse(req.body);
    if (!seen.success) return reply.badRequest("Refresh the monitor and review the current incident.");
    const { count } = await db.alert.updateMany({ where: { id: req.params.id, clearedAt: null, ackAt: null, ...seen.data },
      data: { ackAt: new Date(), ackBy: req.account!.username } });
    if (!count) return reply.conflict("This incident changed. Review the latest status before acknowledging.");
    return reply.code(204).send();
  });

  app.addHook("onClose", async () => { clearInterval(timer); });
  return {
    tick,
    readings: () => ({at:telemetry.at || null, stale:telemetry.stale(Date.now()), services:telemetry.last?.services ?? []}),
    repairsAllowed: () => !telemetry.stale(Date.now()) && telemetry.last?.recovery === "active",
    quality: () => telemetry.stale(Date.now())?undefined:latest,
    signals: () => telemetry.signals(Date.now()),
    start() {
      if (timer) return;
      timer = setInterval(() => void tick(), every);
      timer.unref();
      void tick();
    },
  };
}
