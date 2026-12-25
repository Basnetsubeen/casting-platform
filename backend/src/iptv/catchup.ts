import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { requireAnyPermission } from "../auth.js";
import { pids, type HlsClient, type Recordings } from "./hls-client.js";
import { playsOutsideLg } from "./plays.js";
import type { ChannelHealth } from "./routes.js";
import { getIptvSettings, type IptvSettings } from "./settings.js";

const MINUTE = 60_000;
/** Broadcasts start early and end late. */
export const BEFORE = MINUTE, AFTER = 3 * MINUTE;
type Station = { id: string; guideId: string | null };
type Plan = ReturnType<NonNullable<ChannelHealth["outsideLg"]>>;

/** Tells iptv-hls which channels to keep on disk, and finds the programmes in what it kept. */
export class CatchUp {
  private last: Recordings | null = null;
  private seen = 0;
  private unchecked = new Set<string>();
  private told = true; // the first pass also tells a service that still has old settings
  constructor(private readonly db: PrismaClient, private readonly plan: (c: { kind: "TV" | "RADIO"; source: string; backupSource: string | null; convert: boolean }, s: IptvSettings) => Plan, private readonly hls: HlsClient, private readonly now: () => number) {}

  async tick() {
    const s = await getIptvSettings(this.db);
    if (!s.catchupHours && !this.told) return;
    const rows = s.catchupHours ? await this.db.iptvChannel.findMany({ where: { id: { in: s.catchupChannels }, isActive: true } }) : [];
    this.unchecked.clear();
    const channels = rows.flatMap((c) => { const p = this.plan(c, s); if (p.playsOn === "unchecked") this.unchecked.add(c.id); return playsOutsideLg(p.playsOn) ? [{ id: c.id, kind: c.kind, interfaceName: s.interfaceName, sources: p.order.map((url) => ({ url, audioIsAac: p.aac(url), ...pids(p.tracks?.(url) ?? []), video: p.convert(url) ? "convert" as const : "copy" as const })) }] : []; });
    const answer = await this.hls.record({ hours: s.catchupHours, maxGb: s.catchupGb, maxChannels: s.maxChannels, channels });
    if (!answer) return;
    this.told = s.catchupHours > 0;
    this.last = answer;
    this.seen = this.now();
  }
  /** What is on disk for a channel. Nothing when the service hasn't answered for two minutes. */
  held(id: string) { return this.now() - this.seen < 2 * MINUTE ? this.last?.channels.find((c) => c.id === id) : undefined; }

  /** Programmes a guest can watch from the start, the one on air included. Newest first. */
  async programmes(c: Station) {
    const held = this.held(c.id);
    if (!held || !c.guideId) return [];
    return this.db.iptvGuideProgramme.findMany({ where: { guideId: c.guideId, startsAt: { gte: new Date(held.from), lt: new Date(Math.min(held.to, this.now()) - MINUTE) } },
      select: { startsAt: true, endsAt: true, title: true, description: true }, orderBy: { startsAt: "desc" }, take: 100 });
  }
  /** The times to play for one programme, or null when it isn't on disk. */
  async find(c: Station, startsAt: Date) {
    const p = (await this.programmes(c)).find((v) => +v.startsAt === +startsAt);
    return p ? { from: +p.startsAt - BEFORE, to: Math.min(+p.endsAt + AFTER, +p.startsAt + 5 * 60 * MINUTE) } : null;
  }

  register(app: FastifyInstance) {
    app.get("/api/admin/iptv/recordings", { preHandler: requireAnyPermission("content.manage", "config.manage") }, async () => {
      const s = await getIptvSettings(this.db), fresh = this.now() - this.seen < 2 * MINUTE ? this.last : null;
      const rows = await this.db.iptvChannel.findMany({ where: { id: { in: s.catchupChannels } }, orderBy: { number: "asc" }, select: { id: true, number: true, name: true, isActive: true, guideId: true } });
      return { hours: s.catchupHours, answering: !!fresh, bytes: fresh?.bytes ?? null, maxBytes: fresh?.maxBytes ?? null, free: fresh?.free ?? null,
        channels: rows.map((c) => { const kept = fresh?.channels.find((v) => v.id === c.id), result = fresh?.results.find((v) => v.id === c.id)?.result;
          return { id: c.id, number: c.number, name: c.name, guide: !!c.guideId, from: kept?.from ?? null, to: kept?.to ?? null, bytes: kept?.bytes ?? 0,
            state: !fresh ? "unknown" : !c.isActive ? "off" : !result ? (this.unchecked.has(c.id) ? "unchecked" : "unsupported") : result === "started" || result === "running" ? (kept && this.now() - kept.to < 2 * MINUTE ? "recording" : "starting") : result }; }) };
    });
  }
  start(app: FastifyInstance) {
    const run = () => void this.tick().catch((error: unknown) => app.log.warn({ error }, "Earlier programmes: the recorder was not updated"));
    const timer = setInterval(run, 30_000);
    timer.unref();
    run();
    app.addHook("onClose", async () => clearInterval(timer));
  }
}
