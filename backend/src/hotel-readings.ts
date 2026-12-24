import type { PrismaClient } from "@prisma/client";
import { occupied } from "./guest-services/occupied.js";
import type { HostAnswer } from "./host-service.js";
import { STEP, type Reading } from "./trends.js";

type Health = { probeStale(): boolean; view(c: { kind?: string; source: string; backupSource: string | null }): { primary: { status: string }; backup: { status: string } | null } };
type Found = { kind: string; platform: string; castBuiltIn?: boolean; state: { status: string; nowPlaying?: unknown } }[];
const body = <T,>(a: HostAnswer) => { if (a.status !== 200) throw new Error("Answered " + a.status); return a.body as T; };

/** Where each number for the charts comes from. A source that fails leaves its own numbers unknown. */
export function hotelReadings(o: { db: PrismaClient; health: Health; sessions: () => Promise<number>; devices: () => Promise<HostAnswer>; security: (path: string) => Promise<HostAnswer>; lines: () => Promise<HostAnswer>; now?: () => number }): (() => Promise<Reading>)[] {
  const now = o.now ?? Date.now;
  let before: { threats: number; blocked: number } | undefined;
  return [
    async () => {
      const all = body<Found>(await o.devices()), up = (d: Found[number]) => ["online", "degraded"].includes(d.state.status), casts = all.filter((d) => d.platform === "chromecast" || d.castBuiltIn), tvs = all.filter((d) => d.kind !== "cast-dongle");
      return { tvs: tvs.length, tvsUp: tvs.filter(up).length, casts: casts.length, castsUp: casts.filter(up).length, casting: casts.filter((d) => d.state.nowPlaying).length };
    },
    async () => ({ phones: await o.db.castSession.count({ where: { status: "ACTIVE", endedAt: null, expiresAt: { gt: new Date(now()) } } }) }),
    async () => ({ guests: await o.sessions() }),
    async () => {
      // The last five minutes that are complete, over every internet line.
      const { lines } = body<{ lines: { day: [number, unknown, unknown, number, number][] }[] }>(await o.lines()), at = Math.floor(now() / STEP) * STEP - STEP;
      const done = lines.flatMap((l) => l.day.filter((b) => b[0] === at)), mbps = (i: 3 | 4) => (done.length ? Math.round((done.reduce((n, b) => n + b[i], 0) * 8) / (STEP / 1000) / 1e4) / 100 : null);
      return { down: mbps(3), up: mbps(4) };
    },
    async () => {
      const pads = await o.db.roomTablet.findMany({ where: { lastSeen: { not: null }, room: { isActive: true } }, select: { lastSeen: true } });
      return { tablets: pads.length, tabletsUp: pads.filter((p) => now() - +p.lastSeen! < 120_000).length };
    },
    async () => {
      const { state } = body<{ state: string }>(await o.security("/status"));
      if (state !== "running") { before = undefined; return {}; }
      const { threats } = body<{ threats: { count: number; blocked: boolean }[] }>(await o.security("/events")), sum = (rows: typeof threats) => rows.reduce((n, t) => n + t.count, 0);
      const total = { threats: sum(threats), blocked: sum(threats.filter((t) => t.blocked)) }, last = before;
      before = total;
      // Entries leave the list after a week, so a lower total means nothing new.
      return last ? { threats: Math.max(0, total.threats - last.threats), blocked: Math.max(0, total.blocked - last.blocked) } : {};
    },
    async () => {
      const live = await o.db.iptvChannel.findMany({ where: { isActive: true }, select: { kind: true, source: true, backupSource: true } });
      const dead = (c: (typeof live)[number]) => { const v = o.health.view(c); return v.primary.status === "unhealthy" && (!v.backup || v.backup.status === "unhealthy"); };
      return { channels: live.length, channelsDown: o.health.probeStale() ? null : live.filter(dead).length };
    },
    async () => ({ requests: await o.db.roomRequest.count({ where: { doneAt: null } }) }),
    async () => ({ occupied: (await o.db.room.findMany({ where: { isActive: true }, select: { isActive: true, guestDisplayName: true, reservationId: true, guestDeparture: true } })).filter(occupied).length }),
  ];
}
