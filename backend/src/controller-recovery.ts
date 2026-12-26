import { pqKey, authorize, authorized } from "./fleet/pq.js";
import { authority, consent } from "./fleet/authority.js";
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { hotelId } from "./fleet/report.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { normalizeUsername, type UserRecord } from "./users.js";

const ttl = 600_000;
const identity = z
  .object({
    username: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._-]{1,40}$/)
      .transform(normalizeUsername),
  })
  .strict();
const request = identity.extend({ challenge: z.string().regex(/^(?:pq1\.)?[\w-]{32}\.[\w-]{43}$/) });
const issue = request.extend({
  ticket: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._#-]{4,64}$/),
  currentPassword: z.string().min(1).max(1024),
});
const complete = request.extend({
  approval: z.string().regex(/^(?:[\w-]{86}|pq1\.[\w-]{86}\.[\w-]{4412})$/),
  newPassword: z
    .string()
    .max(128)
    .refine((v) => v.trim().length >= 15),
});
function message(site: string, username: string, challenge: string) {
  return Buffer.from(JSON.stringify(["controller-admin-reset-v1", site, username, challenge]));
}
function reference(data: Buffer) {
  return createHash("sha256").update(data).digest("hex").slice(0, 20);
}
function nonceOf(challenge: string) {
  return challenge.split(".").at(-2)!;
}
function expiry(challenge: string) {
  const issued = Number(Buffer.from(nonceOf(challenge), "base64url").readBigUInt64BE());
  const now = Date.now();
  return issued <= now + 10000 && issued + ttl > now ? issued + ttl : 0;
}
function signer() {
  try {
    const key = createPrivateKey({
      key: Buffer.from(process.env.FLEET_RECOVERY_PRIVATE_KEY || "", "base64"),
      format: "der",
      type: "pkcs8",
    });
    if (key.asymmetricKeyType === "ed25519")
      return { ed: key, pq: pqKey(process.env.FLEET_RECOVERY_MLDSA_PRIVATE_KEY, "private") };
  } catch {
    /* Disabled or invalid key. */
  }
}
function verifier() {
  try {
    const key = createPublicKey({
      key: Buffer.from(process.env.FLEET_RECOVERY_PUBLIC_KEY || "", "base64"),
      format: "der",
      type: "spki",
    });
    if (key.asymmetricKeyType === "ed25519")
      return { ed: key, pq: pqKey(process.env.FLEET_RECOVERY_MLDSA_PUBLIC_KEY, "public") };
  } catch {
    /* Disabled or invalid pin. */
  }
}

export function recoveryStatus(actor: UserRecord) {
  return signer() ? authority(actor) : "unconfigured";
}

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export function registerRecoverySigner(app: FastifyInstance, db: PrismaClient, guard: Guard) {
  const attempts = new AttemptLimiter(5, 900_000);
  app.post("/api/fleet/hotels/:id/recovery", { preHandler: guard, bodyLimit: 4096 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const actor = req.account!;
    const key = signer();
    if (!key || !["review", "ready"].includes(recoveryStatus(actor)))
      return reply.forbidden("Recovery authority required.");
    const site = (req.params as { id: string }).id;
    const parsed = issue.safeParse(req.body);
    if (!hotelId.safeParse(site).success || !parsed.success)
      return reply.badRequest("Check the account, request and ticket.");
    const { username, challenge, currentPassword, ticket } = parsed.data;
    const hybrid = challenge.startsWith("pq1.");
    if (hybrid && !key.pq) return reply.conflict("Configure the fleet ML-DSA recovery key first.");
    if (attempts.blocked(actor.id)) return reply.tooManyRequests("Wait 15 minutes before another approval.");
    // Reserve the attempt before starting asynchronous work, including concurrent requests.
    attempts.fail(actor.id);
    if (!(await verifyPassword(currentPassword, actor.passwordHash)))
      return reply.badRequest("Check your fleet password.");
    const hotel = await db.fleetHotel.findUnique({ where: { id: site }, select: { keyHash: true } });
    if (!hotel?.keyHash) return reply.conflict("Hotel must be enrolled.");
    const expires = expiry(challenge);
    if (!expires) return reply.badRequest("Request expired or clocks disagree. Start again on the controller.");
    const data = message(site, username, challenge);
    const result = await db.$transaction(async (tx) => {
      const [live] = await tx.$queryRaw<
        { keyHash: string | null; accessRevision: number }[]
      >`SELECT "keyHash", "accessRevision" FROM "FleetHotel" WHERE id=${site} AND "supportHeldAt" IS NULL FOR UPDATE`;
      if (!live?.keyHash || !expiry(challenge)) return "denied";
      const check = await consent(
        app,
        tx,
        actor,
        site,
        "recovery",
        [username, challenge, ticket, live.accessRevision],
        live.keyHash,
        username + " " + ticket,
      );
      if (check !== "allowed") return check;
      await tx.auditEvent.create({
        data: {
          username: actor.username,
          method: "APPROVE",
          route: "/fleet/recovery",
          status: 200,
          target: JSON.stringify({ site, username, ticket, actor: actor.id, ref: reference(data) }),
        },
      });
      return "allowed";
    });
    if (result === "denied")
      return reply.conflict("A matching independent review from the last five minutes is required.");
    if (result === "reviewed") return { reviewed: true, expires: Math.min(expires, Date.now() + 300000) };
    return { approval: authorize("controller-reset", data, key.ed, hybrid ? key.pq : undefined), expires };
  });
}

export function registerControllerRecovery(app: FastifyInstance, db: PrismaClient) {
  const site = process.env.FLEET_HOTEL_ID;
  const key = verifier();
  const enabled = !!key && hotelId.safeParse(site).success;
  const secret = randomBytes(32); // Restarting the site API cancels all pending challenges.
  const attempts = new AttemptLimiter(60, 60_000);
  const path = "/api/auth/recovery";
  function bind(nonce: string, name: string, user: UserRecord | null) {
    const admin = user?.active && user.role === "ADMINISTRATOR" ? user : null;
    return createHmac("sha256", secret)
      .update(JSON.stringify([nonce, site, name, admin?.id, admin?.passwordHash]))
      .digest("base64url");
  }
  async function available(req: FastifyRequest, reply: FastifyReply) {
    reply.header("Cache-Control", "no-store");
    if (!enabled) return reply.conflict("Fleet recovery is not configured. Contact your site administrator.");
    if (attempts.blocked("controller")) return reply.tooManyRequests("Try again in one minute.");
    attempts.fail("controller");
  }
  app.post(path + "/request", { preHandler: available, bodyLimit: 1024 }, async (req, reply) => {
    const parsed = identity.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Check the username.");
    const { username } = parsed.data;
    const user = await app.users.findByUsername(username);
    const now = Date.now();
    const bytes = randomBytes(24);
    bytes.writeBigUInt64BE(BigInt(now));
    const nonce = bytes.toString("base64url");
    // Always issue the same opaque format, even for unknown or ineligible usernames.
    const challenge = (key?.pq ? "pq1." : "") + nonce + "." + bind(nonce, username, user);
    return { site, username, challenge, expires: now + ttl };
  });
  app.post(path + "/complete", { preHandler: available, bodyLimit: 8192 }, async (req, reply) => {
    const parsed = complete.safeParse(req.body);
    if (!parsed.success || !key || !site)
      return reply.badRequest("Check the codes and use 15 to 128 characters for your new password.");
    const { username, challenge, newPassword, approval } = parsed.data;
    const data = message(site, username, challenge);
    const audit = {
      username: "fleet-recovery",
      route: path + "/complete",
      method: "RESET",
      target: JSON.stringify({ site, username, ref: reference(data) }),
    };
    async function deny() {
      await db.auditEvent.create({ data: { ...audit, status: 403 } });
      return reply.forbidden(
        "Invalid or expired recovery. Start again with an active site administrator account.",
      );
    }
    if (
      !expiry(challenge) ||
      challenge.startsWith("pq1.") !== !!key.pq ||
      !authorized("controller-reset", data, approval, key.ed, key.pq)
    )
      return deny();
    const user = await app.users.findByUsername(username);
    if (
      !user?.active ||
      user.role !== "ADMINISTRATOR" ||
      !timingSafeEqual(
        Buffer.from(challenge.split(".").at(-1)!),
        Buffer.from(bind(nonceOf(challenge), username, user)),
      )
    )
      return deny();
    if (await verifyPassword(newPassword, user.passwordHash))
      return reply.badRequest("Choose a different password.");
    const passwordHash = await hashPassword(newPassword);
    const changed = await db.$transaction(async (tx) => {
      if (!expiry(challenge)) return false;
      // Atomic consumption also invalidates every other request for the previous credential.
      const result = await tx.user.updateMany({
        where: { id: user.id, username, passwordHash: user.passwordHash, active: true, role: "ADMINISTRATOR" },
        data: { passwordHash, failedLogins: 0, lockedUntil: null },
      });
      if (!result.count) return false;
      await tx.auditEvent.create({ data: { ...audit, status: 204 } });
      return true;
    });
    if (!changed) return deny();
    return reply.code(204).send();
  });
}
