import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Prisma, PrismaClient, User } from "@prisma/client";
import { z } from "zod";
import { requirePermission, credentialVersion } from "../auth.js";
import { base32, newSecret, seal, unseal, verifyTotp, newRecoveryCodes } from "../mfa.js";
import { hashPassword } from "../passwords.js";
import { protectedAccount } from "./authority.js";

const id = "fleet-second-admin-v1",
  route = "/api/fleet/second-admin";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const random = () => randomBytes(32).toString("hex");
const token = z.string().regex(/^[a-f0-9]{64}$/),
  otp = z.string().regex(/^\d{6}$/);
const claim = z.strictObject({
  token,
  password: z
    .string()
    .min(16)
    .max(128)
    .refine((v) => v.trim().length >= 16),
});
const confirm = z.strictObject({ token, code: otp });
const decision = z.discriminatedUnion("action", [
  z.strictObject({ id: z.guid(), action: z.literal("cancel") }),
  z.strictObject({
    id: z.guid(),
    action: z.literal("approve"),
    receipt: z.string().regex(/^[A-F0-9]{12}$/),
    code: otp,
  }),
]);
type Invite = {
  username: string;
  uid: string;
  binding: string;
  expires: number;
  stage: "invited" | "claimed" | "verified";
  attempts: number;
  proof: string;
  sealed?: string;
  passwordHash?: string;
  step?: number;
  recovery?: string[];
};
type Tx = Prisma.TransactionClient;
const binding = (u: User) =>
  digest(JSON.stringify([u.id, u.username, u.passwordHash, u.privilegeRevision, u.mfaSecret, u.passkeyOnly]));
async function event(tx: Tx, username: string, action: string, i: Invite, status = 200) {
  await tx.auditEvent.create({
    data: { username, route: "/fleet/second-admin/" + action, method: "ENROL", target: i.username, status },
  });
}
async function locked<T>(
  db: PrismaClient,
  work: (tx: Tx, admin: User | undefined, i: Invite | undefined) => Promise<T>,
) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(813382562)`;
    const row = await tx.siteConfig.findUnique({ where: { id } });
    let i = row?.payload as Invite | undefined;
    const admins = await tx.user.findMany({ where: { role: "ADMINISTRATOR" }, take: 2, select: { id: true } });
    if (admins.length === 1) await tx.$queryRaw`SELECT id FROM "User" WHERE id=${admins[0].id} FOR UPDATE`;
    const a = admins.length === 1 ? await tx.user.findUnique({ where: { id: admins[0].id } }) : null;
    const admin =
      a?.active && a.role === "ADMINISTRATOR" && a.mfaSecret && !a.passkeyOnly && !protectedAccount(a.id)
        ? a
        : undefined;
    if (i && (i.expires <= Date.now() || !admin || binding(admin) !== i.binding)) {
      await tx.siteConfig.delete({ where: { id } });
      await event(tx, "system", "expired", i);
      i = undefined;
    }
    return work(tx, admin, i);
  });
}
// No HTTP route can mint invitations. The Fleet host operator verifies the recipient.
export function inviteSecond(db: PrismaClient, name: string) {
  const username = z
    .string()
    .regex(/^[a-z][a-z0-9_.-]{2,39}$/)
    .parse(name);
  return locked(db, async (tx, a, current) => {
    if (
      (await tx.siteConfig.count({ where: { id: id + "-completed" } })) ||
      !a ||
      current ||
      (a.lockedUntil && +a.lockedUntil > Date.now()) ||
      (await tx.user.count({ where: { username } }))
    )
      return null;
    const secret = random();
    const i: Invite = {
      username,
      uid: randomUUID(),
      binding: binding(a),
      expires: Date.now() + 900000,
      attempts: 0,
      stage: "invited",
      proof: digest(secret),
    };
    await tx.siteConfig.create({ data: { id, payload: i } });
    await event(tx, "host-console", "invite", i);
    return secret;
  });
}
async function wrong(tx: Tx, i: Invite, who: string) {
  if (++i.attempts >= 5) await tx.siteConfig.delete({ where: { id } });
  else await tx.siteConfig.update({ where: { id }, data: { payload: i } });
  await event(tx, who, i.attempts >= 5 ? "locked" : "invalid", i, 403);
  return null;
}
export function registerSecond(app: FastifyInstance, db: PrismaClient, key: Buffer, origin: string) {
  const manage = { preHandler: requirePermission("users.manage") };
  const deny = "Invitation unavailable. Check the one-time details or ask the host operator.";
  app.get(route, manage, async (req) =>
    locked(db, async (_tx, a, i) => ({
      eligible: a?.id === req.account!.id,
      pending:
        i && a?.id === req.account!.id
          ? { id: i.uid, username: i.username, expires: i.expires, stage: i.stage }
          : null,
    })),
  );
  app.post(route + "/claim", { bodyLimit: 1024 }, async (req, reply) => {
    const parsed = claim.safeParse(req.body);
    if (!parsed.success || !origin || req.headers.origin !== origin) return reply.forbidden(deny);
    const { token, password } = parsed.data;
    if (!(await db.siteConfig.count({ where: { id, payload: { path: ["proof"], equals: digest(token) } } })))
      return reply.forbidden(deny);
    const data = await locked(db, async (tx, a, i) => {
      if (!a || !i || i.stage !== "invited" || i.proof !== digest(token)) return null;
      const secret = newSecret(),
        next = random();
      i.stage = "claimed";
      i.proof = digest(next);
      i.passwordHash = await hashPassword(password);
      i.sealed = seal(key, i.uid, secret);
      await tx.siteConfig.update({ where: { id }, data: { payload: i } });
      await event(tx, i.username, "claim", i);
      return { username: i.username, token: next, key: base32(secret) };
    });
    return data ?? reply.forbidden(deny);
  });
  app.post(route + "/verify", { bodyLimit: 1024 }, async (req, reply) => {
    const parsed = confirm.safeParse(req.body);
    if (!parsed.success || !origin || req.headers.origin !== origin) return reply.forbidden(deny);
    if (
      !(await db.siteConfig.count({
        where: { id, payload: { path: ["proof"], equals: digest(parsed.data.token) } },
      }))
    )
      return reply.forbidden(deny);
    const data = await locked(db, async (tx, a, i) => {
      if (!a || !i?.sealed || i.stage !== "claimed" || i.proof !== digest(parsed.data.token)) return null;
      const step = verifyTotp(unseal(key, i.uid, i.sealed), parsed.data.code, Date.now(), null);
      if (step === null) return wrong(tx, i, i.username);
      const receipt = randomBytes(6).toString("hex").toUpperCase(),
        recovery = newRecoveryCodes();
      i.stage = "verified";
      i.step = step;
      i.recovery = recovery.hashes;
      i.proof = digest(receipt);
      await tx.siteConfig.update({ where: { id }, data: { payload: i } });
      await event(tx, i.username, "verified", i);
      return { receipt, codes: recovery.codes };
    });
    return data ?? reply.forbidden(deny);
  });
  app.post(route, manage, async (req, reply) => {
    const parsed = decision.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Check the confirmation details.");
    const d = parsed.data;
    const saved = await locked(db, async (tx, a, i) => {
      if (
        !a?.mfaSecret ||
        !i ||
        i.uid !== d.id ||
        a.id !== req.account!.id ||
        credentialVersion(a) !== credentialVersion(req.account!) ||
        (a.lockedUntil && +a.lockedUntil > Date.now())
      )
        return null;
      if (d.action === "approve") {
        if (i.stage !== "verified" || !i.sealed || !i.recovery || !i.step || !i.passwordHash) return null;
        const step = verifyTotp(unseal(key, a.id, a.mfaSecret), d.code, Date.now(), a.mfaLastStep);
        if (step === null || digest(d.receipt) !== i.proof) return wrong(tx, i, a.username);
        await tx.user.update({ where: { id: a.id }, data: { mfaLastStep: step } });
        const created = await tx.user.createMany({
          skipDuplicates: true,
          data: [
            {
              id: i.uid,
              username: i.username,
              displayName: i.username,
              role: "ADMINISTRATOR",
              passwordHash: i.passwordHash,
              mfaSecret: i.sealed,
              mfaLastStep: i.step,
              mfaRecovery: i.recovery,
            },
          ],
        });
        if (created.count !== 1) return null;
        await tx.siteConfig.create({ data: { id: id + "-completed", payload: { user: i.uid } } });
      }
      await tx.siteConfig.delete({ where: { id } });
      await event(tx, a.username, d.action, i);
      return { state: d.action };
    });
    return (
      saved ??
      reply.conflict(
        "Check the receipt and use a fresh authenticator code. Five failed attempts cancel the invitation.",
      )
    );
  });
  const cleanup = setInterval(() => {
    void db.siteConfig
      .findUnique({ where: { id }, select: { updatedAt: true } })
      .then((row) => {
        if (row && Date.now() - row.updatedAt.getTime() > 900000) return locked(db, async () => {});
      })
      .catch(() => app.log.warn("Unable to expire the second administrator invitation."));
  }, 60000);
  cleanup.unref();
  app.addHook("onClose", async () => {
    clearInterval(cleanup);
  });
}
