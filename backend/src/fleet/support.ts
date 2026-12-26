import { matchesPlacement } from "./access.js";
import { authority, consent } from "./authority.js";
import { recoveryStatus, registerRecoverySigner } from "../controller-recovery.js";
import { timingSafeEqual } from "node:crypto";
import { Prisma, type PrismaClient, type SupportPeer } from "@prisma/client";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import type { UserRecord } from "../users.js";
import { extend, pin } from "./licensing.js";
import { hotelId } from "./report.js";

const wgKey = z
  .string()
  .regex(/^[A-Za-z0-9+/]{43}=$/)
  .refine((k) => {
    const raw = Buffer.from(k, "base64");
    return raw.toString("base64") === k && raw.some((n) => n !== 0);
  });
const reason = z
  .string()
  .trim()
  .min(4)
  .max(100)
  .regex(/^[^\x00-\x1f]+$/);
const change = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["temporary", "renew", "reissue"]), revision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal("enroll"), key: wgKey, reason }).strict(),
  z
    .object({
      action: z.literal("grant"),
      key: wgKey,
      reason,
      username: z.string().trim().min(1).max(100),
      port: z.union([z.literal(22), z.literal(443)]),
      minutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
    })
    .strict(),
  z.object({ action: z.literal("revoke"), serial: z.number().int().positive() }).strict(),
]);
type Site = { id: string; siteGroup: string; brand: string | null; region: string; units?: string[] };
export function eligible(u: UserRecord | null | undefined, h: Site, port: number) {
  if (!u?.active || (u.lockedUntil && +u.lockedUntil > Date.now())) return false;
  return (
    u.role === "ADMINISTRATOR" ||
    (port === 443 &&
      u.role === "IT_TECHNICIAN" &&
      matchesPlacement(u, h))
  );
}
const ip = (p: SupportPeer) => {
  if (!p.addressSlot) throw Error("Missing peer address");
  const host = p.addressSlot - (p.site ? 0 : 65535);
  return [10, p.site ? 252 : 253, host >> 8, host & 255].join(".");
};
function relay() {
  const { FLEET_WG_PUBLIC_KEY: key, FLEET_WG_ENDPOINT: endpoint, FLEET_WG_TOKEN: token } = process.env;
  if (
    !key ||
    !wgKey.safeParse(key).success ||
    !endpoint ||
    !/^[a-zA-Z0-9.-]+:[1-9]\d{0,4}$/.test(endpoint) ||
    Number(endpoint.split(":")[1]) > 65535 ||
    !token ||
    !/^[a-f0-9]{64}$/.test(token)
  )
    return null;
  return { key, endpoint, token };
}
function profile(peer: SupportPeer, site: SupportPeer) {
  const hub = relay();
  if (!hub) return null;
  return [
    "[Interface]",
    "Address = " + ip(peer) + "/32",
    "PrivateKey = <insert locally>",
    "",
    "[Peer]",
    "PublicKey = " + hub.key,
    "Endpoint = " + hub.endpoint,
    "AllowedIPs = " + (peer.site ? "10.253.0.0/16" : ip(site) + "/32"),
    "PersistentKeepalive = 25",
  ].join("\n");
}

export async function manifest(app: FastifyInstance, db: PrismaClient) {
  const at = Date.now();
  const { peers, hotels } = await db.$transaction(async (tx) => {
    const peers = await tx.supportPeer.findMany({
      where: { revoked: false, OR: [{ expires: null }, { expires: { gt: new Date(at) } }] },
    });
    const hotels = await tx.fleetHotel.findMany({
      where: { keyHash: { not: null }, supportHeldAt: null, id: { in: peers.filter((p) => p.site).map((p) => p.hotelId) } },
      select: { id: true, siteGroup: true, brand: true, region: true, units: true },
    });
    return { peers, hotels };
  }, { isolationLevel: "RepeatableRead" });
  const sites = new Map(hotels.map((h) => [h.id, h]));
  const relays = new Map(peers.filter((p) => p.site && sites.has(p.hotelId)).map((p) => [p.hotelId, p]));
  const users = new Map((await app.users.list()).map((u) => [u.id, u]));
  const grants = peers.flatMap((p) => {
    const site = relays.get(p.hotelId);
    if (!site || !p.expires || !p.engineer || !eligible(users.get(p.engineer), sites.get(p.hotelId)!, p.port))
      return [];
    return [
      { key: p.key, address: ip(p), target: ip(site), port: p.port, until: Math.min(at + 60000, +p.expires) },
    ];
  });
  return { at, sites: Array.from(relays.values(), (p) => ({ key: p.key, address: ip(p) })), grants };
}

type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export function registerSupport(app: FastifyInstance, db: PrismaClient, admin: Check, read: Check) {
  registerRecoverySigner(app, db, admin);
  const path = "/api/fleet/hotels/:id/access";
  const site = (req: FastifyRequest) => (req.params as { id: string }).id;
  app.get("/api/fleet/support/relay", async (req, reply) => {
    const configured = relay();
    const auth = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from("Bearer " + configured?.token);
    if (!configured || auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return reply.unauthorized();
    reply.header("Cache-Control", "no-store");
    return manifest(app, db);
  });
  const mine = "/api/fleet/hotels/portfolio/my-access";
  app.get(mine, { preHandler: read }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const user = req.account!;
    if (user.role !== "ADMINISTRATOR" && user.role !== "IT_TECHNICIAN") return reply.forbidden();
    // One snapshot prevents attaching an old grant to a newly re-enrolled appliance.
    const grants = await db.$transaction(async (tx) => {
      const rows = await tx.supportPeer.findMany({
        where: { engineer: user.id, revoked: false, expires: { gt: new Date() } },
        orderBy: { expires: "asc" },
      });
      if (!rows.length) return [];
      const ids = rows.map((p) => p.hotelId);
      const hotels = await tx.fleetHotel.findMany({
        where: { keyHash: { not: null }, supportHeldAt: null, id: { in: ids } },
        select: { id: true, name: true, region: true, brand: true, siteGroup: true, units: true },
      });
      const appliances = await tx.supportPeer.findMany({ where: { site: { in: ids }, revoked: false } });
      const locations = new Map(hotels.map((h) => [h.id, h]));
      const targets = new Map(appliances.map((p) => [p.site, p]));
      return rows.flatMap((p) => {
        const h = locations.get(p.hotelId), target = targets.get(p.hotelId);
        if (!h || !target || !eligible(user, h, p.port) || !p.expires || +p.expires <= Date.now()) return [];
        return [{ ...h, serial: p.serial, port: p.port, expires: p.expires,
          target: ip(target), deviceKey: p.key, profile: profile(p, target) }];
      });
    }, { isolationLevel: "RepeatableRead" });
    return { grants, now: Date.now(), relayConfigured: !!relay() };
  });
  app.post(mine, { preHandler: read }, async (req, reply) => {
    const user = req.account!;
    if (user.role !== "ADMINISTRATOR" && user.role !== "IT_TECHNICIAN") return reply.forbidden();
    const result = z.object({ serial: z.number().int().positive() }).strict().safeParse(req.body);
    if (!result.success) return reply.badRequest();
    const serial = result.data.serial;
    const ended = await db.$transaction(async (tx) => {
      const where = { serial, engineer: user.id, site: null, revoked: false, expires: { gt: new Date() } };
      const peer = await tx.supportPeer.findFirst({ where });
      if (!peer || !(await tx.supportPeer.updateMany({ where, data: { revoked: true } })).count) return false;
      await tx.auditEvent.create({
        data: { method: "CHANGE", route: "/fleet/access/end", username: user.username,
          target: peer.hotelId + " · end · peer " + serial, status: 200 },
      });
      return true;
    });
    return ended ? { serial } : reply.notFound("Grant unavailable.");
  });
  app.get("/api/fleet/hotels/portfolio/licenses", { preHandler: admin }, async (req, reply) => {
    const parsed = z
      .object({
        q: z.string().trim().max(100),
        page: z.coerce.number().int().min(1).max(100000),
        status: z.enum(["all", "expired", "due", "pending", "legacy", "unconfirmed"]),
      })
      .strict()
      .safeParse(req.query);
    if (!parsed.success) return reply.badRequest("Check license filters.");
    const { q, page, status } = parsed.data;
    const now = new Date(),
      soon = new Date(+now + 30 * 86400000);
    const condition = {
      all: Prisma.sql`TRUE`,
      expired: Prisma.sql`revision>0 AND expires<=${now}`,
      due: Prisma.sql`expires>${now} AND expires<=${soon}`,
      pending: Prisma.sql`revision=0`,
      unconfirmed: Prisma.sql`revision>0 AND acknowledged<>revision`,
      legacy: Prisma.sql`revision IS NULL`,
    }[status];
    return db.$queryRaw`SELECT id,name,region,revision,term,expires,count(*) over()::int AS total
      FROM "FleetHotel" LEFT JOIN "SiteLicense" ON "hotelId"=id
      WHERE ${condition} AND (strpos(lower(name),lower(${q}))>0 OR strpos(id,lower(${q}))>0)
      ORDER BY expires ASC NULLS LAST,name,id LIMIT 12 OFFSET ${(page - 1) * 12}`;
  });
  app.get(path, { preHandler: admin }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const id = site(req);
    if (!hotelId.safeParse(id).success) return reply.badRequest();
    const h = await db.fleetHotel.findUnique({ where: { id }, select: { keyHash: true, name: true } });
    if (!h) return reply.notFound();
    const license = await db.siteLicense.findUnique({ where: { hotelId: id } });
    const appliance = await db.supportPeer.findUnique({ where: { site: id } });
    const peers = await db.supportPeer.findMany({
      where: { hotelId: id, revoked: false, expires: { gt: new Date() } },
      orderBy: { created: "desc" },
    });
    const users = new Map((await app.users.list()).map((u) => [u.id, u.username]));
    return {
      id,
      name: h.name,
      enabled: !!h.keyHash,
      recovery: recoveryStatus(req.account!),
      sshAuthority: authority(req.account!),
      license,
      expired: !!license && +license.expires <= Date.now(),
      pin: pin(),
      relayConfigured: !!relay(),
      peers: appliance
        ? [appliance, ...peers].map((p) => ({
            serial: p.serial,
            address: ip(p),
            port: p.port,
            username: p.engineer ? users.get(p.engineer) : null,
            expires: p.expires,
            actor: p.actor,
            reason: p.reason,
            profile: profile(p, appliance),
          }))
        : [],
    };
  });
  app.post(path, { preHandler: admin }, async (req, reply) => {
    const id = site(req),
      parsed = change.safeParse(req.body);
    if (!parsed.success || !hotelId.safeParse(id).success)
      return reply.badRequest("Check the key, reason and access settings.");
    const c = parsed.data,
      actor = req.account!.username;
    const user = c.action === "grant" ? await app.users.findByUsername(c.username) : null;
    const error = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "FleetHotel" WHERE id=${id} FOR UPDATE`;
      const h = await tx.fleetHotel.findUnique({
        where: { id },
        select: { id: true, siteGroup: true, keyHash: true, region: true, brand: true, units: true, accessRevision: true, supportHeldAt: true },
      });
      if (!h || (!h.keyHash && c.action !== "revoke")) return "Hotel is not enrolled.";
      let detail = "";
      if ("revision" in c) {
        const where = { hotelId: id };
        const prev = await tx.siteLicense.findUnique({ where });
        if ((prev?.revision ?? 0) !== c.revision) return "License changed. Refresh and review.";
        if (prev?.revision && c.action === "temporary")
          return "Temporary licenses are for first activation only.";
        const now = new Date(),
          base = prev && prev.expires > now ? prev.expires : now;
        if (c.action === "reissue" && (!prev?.revision || prev.expires <= now))
          return "An active license is required. Renew an expired site first.";
        const data = c.action === "reissue" && prev ? {
          actor, term: prev.term, revision: c.revision + 1, expires: prev.expires,
        } : {
          term: c.action === "temporary" ? "temporary" : "annual",
          actor,
          revision: c.revision + 1,
          expires: extend(base, c.action === "temporary" ? 1 : 12),
        };
        await tx.siteLicense.upsert({ where, create: { ...where, ...data }, update: data });
        detail = "revision " + data.revision + " until " + data.expires.toISOString();
      } else if (c.action === "revoke") {
        const peer = await tx.supportPeer.findFirst({
          where: { serial: c.serial, hotelId: id, revoked: false },
        });
        if (!peer) return "Peer already revoked or unknown.";
        await tx.supportPeer.updateMany({
          where: { hotelId: id, revoked: false, ...(!peer.site && { serial: c.serial }) },
          data: { revoked: true, site: null },
        });
        detail = "peer " + peer.serial + (peer.site ? " and dependent grants" : "");
      } else {
        if (h.supportHeldAt) return "Support access is suspended. Check Fleet Security.";
        if (!relay()) return "Configure the VPN relay before enrolling or granting access.";
        const isSite = c.action === "enroll";
        const registered = await tx.supportPeer.findUnique({ where: { site: id } });
        if (isSite === !!registered)
          return isSite ? "Revoke the old site peer first." : "Enroll the site first.";
        if (!isSite && (!user || !eligible(user, h, c.port)))
          return "Account is inactive, locked or outside the required role or hotel scope.";
        // Serialize allocations across hotels. Never reassign a site's identity.
        // Leave expired engineer addresses unused past the relay's maximum lease.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(813382560)`;
        if (!isSite)
          await tx.supportPeer.updateMany({
            where: { addressSlot: { not: null }, expires: { lt: new Date(Date.now() - 120000) } },
            data: { addressSlot: null, revoked: true },
          });
        if (!isSite && c.port===22) {
          const decision=await consent(app,tx,req.account!,id,"ssh",[c,user!.id,registered!.serial,h.accessRevision],h.keyHash!,user!.username+" "+c.minutes+" min "+c.reason);
          if (decision==="denied") return "SSH requires matching independent review and a designated super admin with MFA.";
          if (decision==="reviewed") return "reviewed";
        }
        const first = isSite ? 1 : 65536;
        const [free] = await tx.$queryRaw<{ slot: number }[]>`
          SELECT n::int AS slot FROM generate_series(${first}::int,${first + 65533}::int) n
          WHERE NOT EXISTS(SELECT 1 FROM "SupportPeer" WHERE "addressSlot"=n)
          ORDER BY n LIMIT 1`;
        if (!free) return "No support addresses available.";
        const entry = {
          addressSlot: free.slot,
          key: c.key,
          actor,
          hotelId: id,
          reason: c.reason,
          ...(isSite
            ? { site: id, port: 0 }
            : { port: c.port, engineer: user!.id, expires: new Date(Date.now() + c.minutes * 60000) }),
        };
        if (
          c.key === relay()?.key ||
          !(await tx.supportPeer.createMany({ data: [entry], skipDuplicates: true })).count
        )
          return "Use a fresh device public key.";
        const p = await tx.supportPeer.findUniqueOrThrow({ where: { key: c.key } });
        detail =
          "peer " +
          p.serial +
          " " +
          (isSite ? "site" : user!.username + " tcp/" + c.port + " until " + p.expires!.toISOString()) +
          " " +
          c.reason;
      }
      await tx.auditEvent.create({
        data: {
          method: "CHANGE",
          route: "/fleet/access/" + c.action,
          username: actor,
          target: [id, c.action, detail].join(" · "),
          status: 200,
        },
      });
      return null;
    });
    return error === "reviewed" ? {id,reviewed:true} : error ? reply.conflict(error) : { id };
  });
}
