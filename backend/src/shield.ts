import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { existsSync } from "node:fs";
import { BlockList, isIP, isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import { z } from "zod";
import { securitySample } from "./alerts/security.js";
import { requirePermission } from "./auth.js";
import { knownGuest } from "./guest-network.js";
import { signingKey } from "./signing-key.js";

declare module "fastify" {
  interface FastifyInstance {
    shield?: Shield;
  }
}

const WINDOW = 10 * 60_000;
const BLOCK = 15 * 60_000;
const LIMIT = 30;
const PER_MINUTE = 1200;
const MAX_TRACKED = 5000;
export type Reason = "trap" | "staff" | "flood";

const plain = (ip: string) => ip.replace(/^::ffff:/i, "");
const own = new BlockList();
own.addSubnet("127.0.0.0", 8);
own.addAddress("::1", "ipv6");
// Inside a container the subnet holds only our own services. Outside one it would be the whole office network.
if (existsSync("/.dockerenv"))
  for (const a of Object.values(networkInterfaces()).flatMap((n) => n ?? []))
    if (a.cidr) own.addSubnet(a.address, Number(a.cidr.split("/")[1]), a.family === "IPv6" ? "ipv6" : "ipv4");
/** This machine or its own container network: the console, the casting proxy and local health checks. */
export const trusted = (ip: string) => !!isIP(ip) && own.check(ip, isIPv6(ip) ? "ipv6" : "ipv4");

/** Who is really connecting. Behind the console that is the address it stamped (cms/client-address.cjs); null if unknown. */
export function clientAddress(req: FastifyRequest): string | null {
  const peer = plain(req.ip);
  if (!trusted(peer)) return peer;
  const hop = plain(String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim());
  return isIP(hop) && !trusted(hop) ? hop : null;
}

/** Everything TVs, phones, tablets and outside systems may call. Any other route is for staff, so new routes start closed. */
export const DEVICE_ROUTES = new Set([
  "GET /", "GET /health", "GET /metrics",
  "GET /api/portal/config", "GET /api/portal/assets/:id", "GET /api/portal/status", "GET /api/portal/passpoint", "POST /api/portal/signin", "POST /api/portal/sms", "POST /api/portal/return", "POST /api/portal/brand/start", "POST /api/portal/brand",
  "GET /api/rooms/:roomNumber/pairing-code", "GET /api/rooms/:roomNumber/meeting", "GET /api/rooms/:roomNumber/guest-experience", "POST /api/pair",
  "GET /api/sessions/:guestSessionId", "GET /api/sessions/:guestSessionId/authorize-proxy", "POST /api/sessions/:guestSessionId/end", "POST /api/sessions/:guestSessionId/discovered",
  "POST /api/tablet/enroll", "POST /api/tablet/setup", "GET /api/tablet", "GET /api/tablet/times/:id", "POST /api/tablet/actions",
  "GET /api/tv/home", "GET /api/tv/local-info", "GET /api/tv/room", "GET /api/tv/room/bill", "GET /api/tv/room/times/:id", "GET /api/room-phone/times/:id", "GET /api/tv/room/phone", "POST /api/room-phone/join", "GET /api/room-phone", "POST /api/room-phone/actions", "POST /api/room-phone/texts", "POST /api/room-phone/texts/code", "DELETE /api/room-phone/texts", "POST /api/tv/room/standby", "POST /api/tv/room/check-out", "POST /api/tv/room/actions", "POST /api/tv/pair", "POST /api/tv/launch", "POST /api/tv/room/reset",
  "POST /api/tv/landing-receipt", "POST /api/tv/announcement-receipt",
  "POST /api/tv/housekeeping/enter", "POST /api/tv/housekeeping", "GET /api/tv/phone", "GET /api/tv/speed", "POST /api/tv/speed",
  "GET /api/tv/films", "POST /api/tv/films/:id/watch", "PUT /api/tv/films/:id/position", "GET /api/tv/films/stream/:ticket",
  "GET /api/iptv/signal/:id", "GET /api/iptv/channels", "GET /api/iptv/guide", "GET /api/iptv/hls/channels", "GET /api/iptv/hls/guide", "GET /api/iptv/hls/earlier",
  "POST /api/iptv/watch", "POST /api/iptv/unlock", "POST /api/iptv/playback", "GET /live/:ticket/:file", "GET /media/files/:id",
  "GET /api/landing-page", "GET /api/menus", "GET /api/announcements", "GET /api/services", "GET /api/pages", "GET /api/schedules", "GET /api/media",
  "POST /api/casting/app-start", "POST /api/pms/webhook", "POST /api/screen/pair", "GET /api/screen", "GET /api/cast-page/view/:token",
  "GET /api/emergency", "POST /api/emergency/panel",
]);

// Nothing here exists on this server. Only scanners ask for it.
const TRAPS = /\/\.(env|git|aws|ssh|svn|htaccess)|\/wp-|\/(phpmyadmin|cgi-bin|actuator|vendor\/phpunit|etc\/passwd)|\.(php|aspx?|jsp|cgi)($|\/)|(\.|%2e){2}(\/|%2f|\\|%5c)/i;

/** Counts hostile behaviour per address and blocks the address for a while. */
// shortcut: in memory, resets on restart; use a shared store if the API ever runs as more than one process.
export class Shield {
  private readonly points = new Map<string, { at: number; n: number }[]>();
  private readonly minutes = new Map<string, { from: number; n: number }>();
  private readonly blocks = new Map<string, { until: number; reason: Reason }>();
  constructor(private readonly onBlock: (ip: string, reason: Reason) => void, private readonly now = Date.now) {}

  private room(map: Map<string, unknown>) {
    if (map.size >= MAX_TRACKED) map.delete(map.keys().next().value!);
  }
  blocked(ip: string) {
    const b = this.blocks.get(ip);
    if (b && b.until <= this.now()) this.blocks.delete(ip);
    return this.blocks.has(ip);
  }
  strike(ip: string, n: number, reason: Reason) {
    const now = this.now();
    const recent = [...(this.points.get(ip) ?? []).filter((p) => now - p.at < WINDOW), { at: now, n }];
    this.points.delete(ip);
    if (recent.reduce((sum, p) => sum + p.n, 0) < LIMIT) {
      this.room(this.points);
      this.points.set(ip, recent);
      return;
    }
    this.room(this.blocks);
    this.blocks.set(ip, { until: now + BLOCK, reason });
    this.onBlock(ip, reason);
  }
  /** False once an address goes over its requests for this minute. */
  allow(ip: string) {
    const now = this.now();
    let m = this.minutes.get(ip);
    if (!m || now - m.from >= 60_000) {
      this.minutes.delete(ip);
      this.room(this.minutes);
      this.minutes.set(ip, (m = { from: now, n: 0 }));
    }
    if (++m.n === PER_MINUTE + 1) this.strike(ip, LIMIT / 2, "flood");
    return m.n <= PER_MINUTE;
  }
  list() {
    return [...this.blocks].filter(([ip]) => this.blocked(ip)).map(([address, b]) => ({ address, reason: b.reason, until: new Date(b.until) }));
  }
  release(ip: string) {
    return this.blocks.delete(ip);
  }
}

/**
 * Guards every route. `property` is a hotel site, where guests share the network: staff routes are refused from
 * guest Wi-Fi, and on the appliance (`consoleOnly`) from everywhere except the console.
 */
export function registerShield(app: FastifyInstance, { property = false, consoleOnly = false, now = Date.now, tell }: { property?: boolean; consoleOnly?: boolean; now?: () => number; tell?: (ip: string, what: "probe" | "staff") => void } = {}) {
  const shield = new Shield((ip, reason) => {
    app.log.warn({ reason }, "Address blocked");
    app.users.addAudit({ username: "aurora-shield", method: "BLOCK", route: "security/" + reason, target: ip, status: 429 })
      .catch(() => app.log.warn("Could not record a blocked address"));
    // A flood may only be a broken app. The other two are someone looking for a way in.
    if (reason !== "flood") tell?.(ip, reason === "trap" ? "probe" : "staff");
  }, now);
  app.decorate("shield", shield);

  app.addHook("onRequest", async (req, reply) => {
    // Judge the person behind the console, never the console itself: blocking that would lock out the hotel.
    const ip = clientAddress(req);
    if (!ip) return;
    if (shield.blocked(ip)) return reply.code(403).send({ message: "This device is blocked for 15 minutes." });
    if (!shield.allow(ip)) return reply.code(429).header("retry-after", "60").send({ message: "Too many requests. Try again in a minute." });
    if (TRAPS.test(req.raw.url?.split("?")[0] ?? "")) {
      shield.strike(ip, 10, "trap");
      return reply.code(404).send({ message: "Not found" });
    }
    const url = req.routeOptions.url;
    const method = req.method === "HEAD" ? "GET" : req.method;
    if (!property || !url || trusted(plain(req.ip)) || method === "OPTIONS" || DEVICE_ROUTES.has(method + " " + url)) return;
    if (consoleOnly || knownGuest(ip)) {
      shield.strike(ip, 3, "staff");
      return reply.code(403).send({ message: "Staff controls aren't available on this network. Use the staff console." });
    }
  });

  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer").header("x-frame-options", "DENY");
    if (!reply.hasHeader("content-security-policy")) reply.header("content-security-policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'");
  });
}

export function registerProtection(app: FastifyInstance, db: PrismaClient) {
  app.get("/api/ops/protection", { preHandler: requirePermission("network.manage") }, async (_req, reply) => {
    reply.header("cache-control", "no-store");
    const now = Date.now();
    const [sample, day] = await Promise.all([
      securitySample(db, now),
      db.auditEvent.groupBy({ by: ["route"], where: { method: "BLOCK", at: { gte: new Date(now - 86_400_000) } }, _count: true }),
    ]);
    const count = (reason: Reason) => day.find((d) => d.route === "security/" + reason)?._count ?? 0;
    return {
      blocked: app.shield?.list() ?? [],
      day: { trap: count("trap"), staff: count("staff"), flood: count("flood") },
      sample, weakKey: signingKey().weak, consoleOnly: process.env.CASTING_MONITOR_REQUIRED === "1",
    };
  });
  app.post("/api/ops/protection/unblock", { preHandler: requirePermission("network.manage") }, async (req, reply) => {
    const parsed = z.strictObject({ address: z.string().max(64) }).safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Choose a blocked address.");
    if (!app.shield?.release(parsed.data.address)) return reply.notFound("This address is no longer blocked.");
    return reply.code(204).send();
  });
}
