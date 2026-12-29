import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { zodMessage } from "../zod-message.js";
import { localDay } from "../wifi.js";

/** A TV reports in after each full five minutes on one channel. */
export const WATCHING_MINUTES = 5;
const KEEP_DAYS = 400, DAY = 86_400_000;
const query = z.object({ days: z.coerce.number().int().min(1).max(KEEP_DAYS).default(30) });

/** What is watched, by channel and day. Counted for the whole hotel, never for a room or a person. */
export class ChannelViewing {
  private waiting = new Map<string, { channelId: string; day: string; starts: number; minutes: number }>();
  private readonly seen = new Map<string, number>();
  private purged = "";
  constructor(private readonly db: PrismaClient, private readonly now = Date.now) {}

  started(channelId: string) { this.add(channelId, 1, 0); }
  /** `from` only stops one TV from reporting faster than time passes. It is not stored. */
  watching(channelId: string, from: string) {
    const at = this.now();
    if (at - (this.seen.get(from) ?? -Infinity) < (WATCHING_MINUTES - 1) * 60_000) return;
    this.seen.delete(from);
    if (this.seen.size >= 10_000) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(from, at);
    this.add(channelId, 0, WATCHING_MINUTES);
  }
  private add(channelId: string, starts: number, minutes: number) {
    const day = localDay(new Date(this.now())), id = day + channelId, row = this.waiting.get(id) ?? { channelId, day, starts: 0, minutes: 0 };
    row.starts += starts; row.minutes += minutes;
    this.waiting.set(id, row);
  }
  /** Saved once a minute, so a busy evening is a few writes and not thousands. */
  async flush() {
    const rows = [...this.waiting.values()], today = localDay(new Date(this.now()));
    this.waiting = new Map();
    for (const { channelId, day, starts, minutes } of rows) {
      try {
        await this.db.iptvChannelDay.upsert({ where: { channelId_day: { channelId, day } }, create: { channelId, day, starts, minutes }, update: { starts: { increment: starts }, minutes: { increment: minutes } } });
      } catch (error) {
        if ((error as { code?: string }).code !== "P2003") this.add(channelId, starts, minutes); // P2003: the channel was removed
      }
    }
    if (this.purged !== today) {
      await this.db.iptvChannelDay.deleteMany({ where: { day: { lt: localDay(new Date(this.now() - KEEP_DAYS * DAY)) } } });
      this.purged = today;
    }
  }
}

export function registerChannelViewing(app: FastifyInstance, db: PrismaClient, viewing: ChannelViewing, now = Date.now) {
  const save = () => viewing.flush().catch((error) => app.log.error({ error }, "channel viewing not saved"));
  const timer = setInterval(() => void save(), 60_000);
  timer.unref();
  app.addHook("onClose", async () => { clearInterval(timer); await save(); });
  app.get("/api/admin/iptv/viewing", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    reply.header("Cache-Control", "no-store");
    const { days } = parsed.data, from = localDay(new Date(now() - (days - 1) * DAY)), where = { day: { gte: from } };
    // Use calendar days on the controller. A daylight-saving change can shift a duration-based boundary.
    const date = new Date(now());
    const boundary = (n: number) => localDay(new Date(date.getFullYear(), date.getMonth(), date.getDate() - n, 12));
    const week = (offset: number) => db.iptvChannelDay.groupBy({
      by: ["channelId"],
      where: { day: { gte: boundary(offset + 7), lt: boundary(offset) } },
      _sum: { starts: true, minutes: true },
      _count: { day: true },
    });
    const [channels, sums, daily, first, recent, earlier] = await Promise.all([
      db.iptvChannel.findMany({ orderBy: { number: "asc" }, select: { id: true, number: true, name: true, kind: true, category: true, isActive: true } }),
      db.iptvChannelDay.groupBy({ by: ["channelId"], where, _sum: { starts: true, minutes: true }, _max: { day: true } }),
      db.iptvChannelDay.groupBy({ by: ["day"], where, _sum: { minutes: true, starts: true }, orderBy: { day: "asc" } }),
      db.iptvChannelDay.findFirst({ orderBy: { day: "asc" }, select: { day: true } }),
      week(0), week(7),
    ]);
    const periods = (rows: typeof recent) => new Map(rows.map(r => [r.channelId, {
      starts: r._sum.starts ?? 0, seconds: (r._sum.minutes ?? 0) * 60, days: r._count.day,
    }]));
    const current = periods(recent), prior = periods(earlier);
    const by = new Map(sums.map((s) => [s.channelId, s]));
    return {
      audience: channels.flatMap(c => {
        const a = current.get(c.id), b = prior.get(c.id);
        return a && b ? [{ key: c.id, name: c.number + " " + c.name, current: a, prior: b }] : [];
      }),
      from, since: first?.day ?? null,
      channels: channels.map((c) => ({ ...c, starts: by.get(c.id)?._sum.starts ?? 0, minutes: by.get(c.id)?._sum.minutes ?? 0, last: by.get(c.id)?._max.day ?? null })),
      days: daily.map((d) => ({ day: d.day, minutes: d._sum.minutes ?? 0, starts: d._sum.starts ?? 0 })),
    };
  });
}
