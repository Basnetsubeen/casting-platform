import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import type { CheckResult, Condition } from "./alerts/engine.js";
import { fromGuestWifi } from "./guest-network.js";
import { activeGuestSession } from "./iptv/guest-access.js";
import type { Tickets } from "./iptv/tickets.js";

const reasons = {
  overlap: "Conflicting Wi-Fi sessions disconnected",
  lease: "Wi-Fi access ended after a DHCP address changed devices",
  code: "Wi-Fi code revoked after a room assignment changed",
  pair: "Casting blocked across room assignments",
  receiver: "Casting blocked on a receiver assigned to multiple rooms",
  session: "Casting session ended after its room or receiver changed",
  playback: "IPTV access blocked after a room or device mismatch",
};
type Reason = keyof typeof reasons;
const prefix = "/isolation/";
const label = (room: string) => room.replace(/[^a-zA-Z0-9 ._-]/g, "").slice(0, 48) || "Shared network";
export function receiverAddress(ip: string) {
  if (!ip.includes(":")) return ip;
  const value = `http://[${ip}]/`;
  return URL.canParse(value) ? new URL(value).hostname : ip;
}

declare module "fastify" {
  interface FastifyInstance { isolation?: GuestIsolation }
}

/** All decisions are based on stored assignments, signed claims and gateway
 * observations. A caller-supplied room or device ID never revokes a grant. */
export class GuestIsolation {
  private recent = new Map<string, number>();
  constructor(private app: FastifyInstance, private db: PrismaClient) {}

  async record(reason: Reason, room: string) {
    const target = label(room);
    const key = reason + ":" + target;
    const now = Date.now();
    if ((this.recent.get(key) ?? 0) > now) return;
    if (this.recent.size >= 4096) this.recent.delete(this.recent.keys().next().value!);
    this.recent.set(key, now + 60_000);
    try {
      await this.db.auditEvent.create({ data: { username: "system", method: "ISOLATE",
        route: prefix + reason, target, status: 200 } });
    } catch (error) {
      this.recent.delete(key);
      throw error;
    }
  }

  async unique(room: string, ip: string) {
    const other = await this.db.room.findMany({ where: { isActive: true, roomNumber: { not: room },
      chromecastIp: ip.includes(":") ? { contains: ":" } : ip }, select: { chromecastIp: true } });
    if (!other.some(r => receiverAddress(ip) === receiverAddress(r.chromecastIp))) return true;
    await this.record("receiver", room);
    return false;
  }

  async binding(ip: string, room: string, meeting: boolean, previous?: string | null): Promise<{ wifiSessionId?: string } | null> {
    const client = ip.replace(/^::ffff:/i, "");
    if (!fromGuestWifi(client)) return previous ? null : {};
    const session = await activeGuestSession(this.app, client);
    if (!session) return null;
    if ((previous !== undefined && previous !== session.id) ||
        (!meeting && session.roomNumber && session.roomNumber !== room)) {
      await this.record("pair", room);
      return null;
    }
    return { wifiSessionId: session.id };
  }

  async check(tickets: Tickets, now: number): Promise<CheckResult> {
    const conditions: Condition[] = [], skipped: string[] = [];
    try {
      const leases = await this.sweep(tickets, new Date(now));
      if (!leases) conditions.push({ key: "isolation:dhcp", kind: "security", severity: "warning",
        title: "Guest DHCP coverage incomplete", page: "system-status",
        detail: "Some sign-ins lack a current local lease. Check the portal service or upstream DHCP. Room assignment checks continue." });
      const rows = await this.db.auditEvent.findMany({ where: { at: { gte: new Date(now - 600_000) },
        username: "system", method: "ISOLATE", route: { startsWith: prefix } },
        select: { route: true, target: true }, orderBy: { at: "desc" }, take: 4096 });
      for (const [reason, title] of Object.entries(reasons)) {
        const rooms = new Set(rows.filter(r => r.route === prefix + reason).map(r => r.target));
        if (rooms.size) conditions.push({ key: "isolation:" + reason, kind: "security", severity: "critical",
          title, page: "system-status", detail: `Past 10 minutes · ${[...rooms].slice(0, 8).join(", ")}${rooms.size > 8 ? " and more" : ""}. Check room assignments and gateway leases before reconnecting.` });
      }
    } catch {
      this.app.log.error("Guest isolation sweep incomplete");
      skipped.push("isolation:");
      conditions.push({ key: "guest-isolation-unavailable", severity: "critical", kind: "security",
        title: "Guest isolation verification incomplete", page: "system-status", detail: "Check the property database and monitor logs." });
    }
    return { conditions, skipped };
  }

  private async sweep(tickets: Tickets, now: Date) {
    const held = tickets.bindings();
    const [snapshot, leases] = await Promise.all([
      this.db.$transaction([
        this.db.room.findMany({ select: { id: true, roomNumber: true, stayId: true, isActive: true, chromecastIp: true, meeting: true } }),
        this.db.wifiCode.findMany({ where: { revokedAt: null, OR: [{ roomNumber: { not: null } }, { stayId: { not: null } }] },
          select: { id: true, roomNumber: true, stayId: true } }),
        this.db.wifiSession.findMany({ where: { endedAt: null, expiresAt: { gt: now } },
          select: { id: true, codeId: true, mac: true, ip: true }, orderBy: [{ startedAt: "desc" }, { id: "asc" }] }),
        this.db.castSession.findMany({ where: { status: "ACTIVE", expiresAt: { gt: now } },
          select: { id: true, roomId: true, stayId: true, receiver: true, wifiSessionId: true } }),
        this.db.roomTv.findMany({ where: { tokenHash: { not: null }, resetId: null }, select: { id: true, roomId: true } }),
      ], { isolationLevel: "RepeatableRead" }),
      this.app.portal.guestLeases?.().catch(() => undefined),
    ]);
    const [rooms, codes, wifi, casts, screens] = snapshot;
    const active = rooms.filter(r => r.isActive);
    const byId = new Map(active.map(r => [r.id, r]));
    const byNumber = new Map(active.map(r => [r.roomNumber, r]));
    const byCode = new Map(codes.map(c => [c.id, c.roomNumber ?? ""]));
    const byScreen = new Map(screens.map(s => [s.id, byId.get(s.roomId)]));
    const events = new Map<string, [Reason, string]>();
    const report = (reason: Reason, room: string) => events.set(reason + ":" + room, [reason, room]);
    const receivers = new Map<string, string>();
    const ambiguous = new Set<string>();
    for (const r of active) {
      const ip = receiverAddress(r.chromecastIp);
      const prior = receivers.get(ip);
      if (prior) {
        ambiguous.add(ip);
        report("receiver", prior);
        report("receiver", r.roomNumber);
      }
      receivers.set(ip, r.roomNumber);
    }
    const stale = new Set<string>();
    for (const c of codes) {
      const room = byNumber.get(c.roomNumber ?? "");
      if (!room || (c.stayId && room.stayId !== c.stayId)) {
        stale.add(c.id);
        report("code", c.roomNumber ?? "");
      }
    }
    const disconnected: string[] = [];
    const live = new Map<string, string>();
    const seen = new Map<string, string>();
    for (const s of wifi) {
      const mac = leases?.get(s.ip);
      const room = byCode.get(s.codeId ?? "") ?? "";
      if (mac && mac !== s.mac.toLowerCase()) {
        disconnected.push(s.id);
        report("lease", room);
      } else if (s.codeId && stale.has(s.codeId)) disconnected.push(s.id);
      else {
        // In a concurrent sign-in race only the newest verified assignment
        // may hold either address. Never remove its replacement by IP.
        const device = s.mac.toLowerCase();
        const prior = seen.get(device) ?? seen.get(s.ip);
        if (prior !== undefined) {
          disconnected.push(s.id);
          if (room !== prior) report("overlap", room);
        } else {
          seen.set(device, room);
          seen.set(s.ip, room);
          live.set(s.id, room);
        }
      }
    }

    const ended: string[] = [];
    for (const s of casts) {
      const r = byId.get(s.roomId);
      const assigned = s.wifiSessionId ? live.get(s.wifiSessionId) : "";
      if (!r || r.stayId !== s.stayId || (s.receiver && s.receiver !== r.chromecastIp) ||
          ambiguous.has(receiverAddress(r.chromecastIp)) || assigned === undefined ||
          (!r.meeting && assigned && assigned !== r.roomNumber)) {
        ended.push(s.id);
        if (r && assigned !== undefined) report("session", r.roomNumber);
      }
    }
    if (stale.size || disconnected.length || ended.length) {
      await this.db.$transaction([
        this.db.wifiCode.updateMany({ where: { id: { in: [...stale] }, revokedAt: null }, data: { revokedAt: now } }),
        this.db.wifiSession.updateMany({ where: { id: { in: disconnected }, endedAt: null }, data: { endedAt: now, endReason: "DISCONNECTED" } }),
        this.db.castSession.updateMany({ where: { id: { in: ended }, status: "ACTIVE" }, data: { status: "TERMINATED", endedAt: now } }),
      ]);
      if (stale.size || disconnected.length) this.app.reconciler.kick();
    }
    for (const [key, v] of held) {
      const tv = v.tvId ? byScreen.get(v.tvId) : null;
      const assigned = v.wifiSessionId ? live.get(v.wifiSessionId) : "";
      if ((v.tvId && (!tv || tv.stayId !== v.stayId || tv.roomNumber !== v.room)) ||
          (v.wifiSessionId && assigned !== v.room)) {
        tickets.drop(key);
        if ((tv && tv.roomNumber !== v.room) || (assigned && assigned !== v.room)) report("playback", v.room);
      }
    }
    const batch = [...events.values()];
    for (let i = 0; i < batch.length; i += 8)
      await Promise.all(batch.slice(i, i + 8).map(([reason,room]) => this.record(reason,room)));
    // External DHCP and static clients may have no local lease evidence.
    return !wifi.length || (!!leases && wifi.every(s => leases.has(s.ip)));
  }
}
