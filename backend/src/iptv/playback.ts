import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAnyPermission } from "../auth.js";
import { guestAccess } from "./guest-access.js";
import type { ChannelHealth } from "./routes.js";
import type { ChannelViewing } from "./viewing.js";

const target = z.object({ traceId: z.string().uuid().optional(), channelId: z.string().regex(/^[\w-]{1,64}$/), source: z.enum(["primary", "backup"]) });
const reason = z.enum(["tune_failed", "no_signal"]);
const schema = z.discriminatedUnion("event", [
  target.omit({traceId:true}).extend({event:z.literal("recovered"), evidence:z.enum(["frame","audio","clock"]), elapsedMs:z.number().int().min(0).max(1_200_000)}).strict(),
  target.extend({ event: z.literal("started"), retried:z.literal(true).optional() }).strict(),
  target.extend({ event: z.literal("cancelled"), traceId:z.string().uuid() }).strict(),
  target.extend({ event: z.literal("source_error"), reason }).strict(),
  target.extend({ event: z.literal("fallback"), reason }).strict(),
  target.extend({ event: z.literal("unavailable"), reason }).strict(),
  target.extend({ event: z.literal("watching") }).strict(),
]);
type Report = Exclude<z.infer<typeof schema>, { event: "watching" | "cancelled" }>;
type Sample = { at: number; report: Report };
type Summary = {
  starts: number;
  backupStarts: number;
  fallbackSwitches: number;
  unavailable: number;
  recoveries: number;
  lastRecovery: { evidence:"frame"|"audio"|"clock"; elapsedMs:number; at:string } | null;
  lastSourceError: { source: Report["source"]; reason: z.infer<typeof reason>; at: string } | null;
};
const playerBin = () => ({ started:0, unavailable:0, fallback:0, at:0 });
export const playerWindow = () => ({ current:playerBin(), previous:playerBin() });
const windowMs = 60 * 60_000;
const capacity = 12_000;
const empty = (): Summary => ({ starts: 0, backupStarts: 0, fallbackSwitches: 0, unavailable: 0, recoveries: 0, lastRecovery: null, lastSourceError: null });

/** Reports live in memory only (1 h ring buffer); a restart forgets them. */
export class IptvPlaybackDiagnostics {
  private readonly samples = new Array<Sample | undefined>(capacity);
  private cursor = 0;

  constructor(private readonly now = Date.now) {}

  record(report: Report) {
    this.samples[this.cursor] = { at: this.now(), report };
    this.cursor = (this.cursor + 1) % capacity;
  }

  windows(allowed: Set<string>, now: number) {
    const rows = new Map<string, ReturnType<typeof playerWindow>>();
    for (const sample of this.samples) {
      if (!sample || sample.at > now || sample.at <= now - 30*60_000) continue;
      const { channelId, event } = sample.report;
      if (!allowed.has(channelId) || event === "source_error" || event === "recovered") continue;
      const row = rows.get(channelId) ?? playerWindow();
      const bin = sample.at > now - 15*60_000 ? row.current : row.previous;
      bin[event]++;
      bin.at = Math.max(bin.at, sample.at);
      rows.set(channelId, row);
    }
    return rows;
  }

  view(allowed: Set<string>) {
    const cutoff = this.now() - windowMs;
    const rows = new Map<string, { summary: Summary; lastErrorAt: number }>();
    for (const sample of this.samples) {
      if (!sample || sample.at <= cutoff || !allowed.has(sample.report.channelId)) continue;
      const { at, report } = sample;
      const row = rows.get(report.channelId) ?? { summary: empty(), lastErrorAt: -1 };
      if (report.event === "recovered") {
        row.summary.recoveries++;
        if (!row.summary.lastRecovery || at >= Date.parse(row.summary.lastRecovery.at))
          row.summary.lastRecovery = { evidence: report.evidence, elapsedMs: report.elapsedMs, at: new Date(at).toISOString() };
      } else if (report.event === "started") {
        row.summary.starts++;
        if (report.source === "backup") row.summary.backupStarts++;
      } else if (report.event === "fallback") {
        row.summary.fallbackSwitches++;
      } else if (report.event === "unavailable") {
        row.summary.unavailable++;
      } else if (at >= row.lastErrorAt) {
        row.lastErrorAt = at;
        row.summary.lastSourceError = { source: report.source, reason: report.reason, at: new Date(at).toISOString() };
      }
      rows.set(report.channelId, row);
    }
    return rows;
  }
}

export function registerIptvPlayback(app: FastifyInstance, db: PrismaClient, health: ChannelHealth, diagnostics = new IptvPlaybackDiagnostics(), viewing?: ChannelViewing) {
  const channels = db.iptvChannel;
  const canView = requireAnyPermission("system.view", "content.manage");
  let admitted = 0;
  let minute = -1;
  const sources = new Map<string, number>(); // cleared every minute, so it cannot outgrow 1024 entries
  // Unauthenticated: guest TVs post here, so the body is strict, bounded and rate limited.
  app.post("/api/iptv/playback", { bodyLimit: 1024 }, async (req, reply) => {
    const access = await guestAccess(app, db, req.ip);
    if (!access.ok) return reply.code(403).send({ message: access.message });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Invalid playback report");
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) {
      minute = now;
      admitted = 0;
      sources.clear();
    }
    const used = sources.get(req.ip) ?? 0;
    // 60 per TV (about one per channel change) means at least 100 sources to use up the shared 6000.
    if (admitted >= 6000 || used >= 60 || (!used && sources.size >= 1024)) return reply.tooManyRequests();
    admitted++;
    sources.set(req.ip, used + 1);
    const channel = await channels.findUnique({
      where: { id: parsed.data.channelId },
      select: { isActive: true, backupSource: true, kind: true },
    });
    if (!channel?.isActive || (parsed.data.source === "backup" && !channel.backupSource)) {
      return reply.notFound("Channel is unavailable");
    }
    if (parsed.data.event === "recovered") {
      if ((channel.kind === "TV") !== (parsed.data.evidence === "frame")) return reply.badRequest("Evidence does not match channel kind");
      diagnostics.record(parsed.data);
      return reply.code(204).send();
    }
    if (parsed.data.event==="cancelled") {
      app.experience?.cancel("iptv",JSON.stringify([parsed.data.channelId,req.ip,parsed.data.traceId]));
      return reply.code(204).send();
    }
    if (parsed.data.event === "watching") {
      viewing?.watching(parsed.data.channelId, req.ip);
      return reply.code(204).send();
    }
    if (parsed.data.event === "started") viewing?.started(parsed.data.channelId);
    const {traceId,...report}=parsed.data;
    if (traceId && (report.event==="started" || report.event==="unavailable")) {
      const key=JSON.stringify([report.channelId,req.ip,traceId]);
      if(report.event==="started" && report.retried) app.experience?.markRetried("iptv",key);
      app.experience?.finish("iptv",key,report.event==="started");
    }
    diagnostics.record(report);
    return reply.code(204).send();
  });

  app.get("/api/admin/iptv/playback", { onRequest: canView, preHandler: canView }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const rows = await channels.findMany({ where: { isActive: true }, orderBy: { number: "asc" } });
    const reports = diagnostics.view(new Set(rows.map(({ id }) => id)));
    return rows.map((row) => ({
      id: row.id, number: row.number, name: row.name, kind: row.kind,
      health: health.view(row), ...(reports.get(row.id)?.summary ?? empty()),
    }));
  });
}
