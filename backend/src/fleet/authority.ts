import { PrismaUserStore } from "../users.js";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import type { UserRecord } from "../users.js";

declare module "fastify" {
  interface FastifyInstance {
    fleetDb?: PrismaClient;
  }
}

const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function protectedAccount(id: string) {
  return !!id && (id === process.env.FLEET_RECOVERY_ADMIN_ID || id === process.env.FLEET_REVIEWER_ID);
}
function factor(id: string) {
  const {
    FLEET_RECOVERY_ADMIN_ID: primary,
    FLEET_REVIEWER_ID: second,
    FLEET_ADMIN_TOTP: first,
    FLEET_REVIEWER_TOTP: other,
  } = process.env;
  if (
    !primary ||
    !second ||
    primary === second ||
    !first ||
    !other ||
    first === other ||
    ![first, other].every((v) => /^[A-Z2-7]{32}$/.test(v))
  )
    return;
  return id === primary ? first : id === second ? other : undefined;
}
export function authority(u: UserRecord) {
  if (!factor(process.env.FLEET_RECOVERY_ADMIN_ID || "")) return "unconfigured";
  if (!u.active || u.role !== "ADMINISTRATOR" || (u.lockedUntil && +u.lockedUntil > Date.now()))
    return "restricted";
  if (u.id === process.env.FLEET_RECOVERY_ADMIN_ID) return "ready";
  return u.id === process.env.FLEET_REVIEWER_ID ? "review" : "restricted";
}

// RFC 6238, SHA-1, six digits, 30 seconds. The seed is exactly 160 bits.
export function codeAt(seed: string, counter: number) {
  const bits = [...seed].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", key).update(msg).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
}
export function factorVersion(id: string) {
  const secret = factor(id);
  return (
    secret &&
    digest(["fleet-auth-v1", id, secret, process.env.FLEET_RECOVERY_ADMIN_ID, process.env.FLEET_REVIEWER_ID])
  );
}
export async function verifyFactor(app: FastifyInstance, user: UserRecord, code?: string) {
  const db = app.fleetDb,
    seed = factor(user.id);
  if (!db || !seed || !code || !/^\d{6}$/.test(code) || user.role !== "ADMINISTRATOR") return false;
  const step = Math.floor(Date.now() / 30000);
  const n = [step, step - 1, step + 1].find((i) =>
    timingSafeEqual(Buffer.from(codeAt(seed, i)), Buffer.from(code)),
  );
  if (n === undefined) return false;
  // A unique audit key reserves the time step across concurrent workers and restarts.
  const used = await db.auditEvent.createMany({
    data: [
      {
        id: "otp-" + digest([user.id, n]),
        username: user.username,
        route: "/fleet/mfa",
        method: "VERIFY",
        status: 200,
      },
    ],
    skipDuplicates: true,
  });
  return used.count === 1;
}

type Action = "ssh" | "recovery" | "transfer" | "privilege";
const active = (u: UserRecord | null) => !!u && (authority(u) === "review" || authority(u) === "ready");
async function binding(
  app: FastifyInstance,
  tx: Prisma.TransactionClient,
  site: string,
  action: Action,
  fields: unknown,
  registration: string,
) {
  const [primary, reviewer] = await Promise.all(
    [process.env.FLEET_RECOVERY_ADMIN_ID, process.env.FLEET_REVIEWER_ID].map((id) =>
      id
        ? app.users instanceof PrismaUserStore
          ? (tx.user.findUnique({ where: { id } }) as Promise<UserRecord | null>)
          : app.users.findById(id)
        : null,
    ),
  );
  if (!primary || !reviewer || !active(primary) || !active(reviewer)) return;
  const ref = digest([
    site,
    action,
    fields,
    registration,
    ...[primary, reviewer].map((u) => [u.id, u.passwordHash, u.privilegeRevision, factorVersion(u.id)]),
  ]);
  return { id: "consent:" + ref, reviewer, ref: ref.slice(0, 16) };
}

// Only a digest of the exact proposal is persisted. Both operators independently
// enter the details. Consumption and the privileged write share a transaction.
export async function consent(
  app: FastifyInstance,
  tx: Prisma.TransactionClient,
  actor: UserRecord,
  site: string,
  action: Action,
  fields: unknown,
  registration: string,
  summary: string,
) {
  const role = authority(actor);
  if (role !== "ready" && role !== "review") return "denied";
  const bound = await binding(app, tx, site, action, fields, registration);
  if (!bound) return "denied";
  const { id, reviewer, ref } = bound;
  const cutoff = new Date(Date.now() - 300000);
  const review = role === "review";
  if (review) {
    await tx.siteConfig.deleteMany({ where: { id: { startsWith: "consent:" }, updatedAt: { lte: cutoff } } });
    await tx.siteConfig.upsert({
      where: { id },
      create: { id, payload: { reviewer: actor.id } },
      update: { updatedAt: new Date() },
    });
  } else {
    const consumed = await tx.siteConfig.deleteMany({ where: { id, updatedAt: { gt: cutoff } } });
    if (!consumed.count) return "denied";
  }
  await tx.auditEvent.create({
    data: {
      username: actor.username,
      method: review ? "REVIEW" : "AUTHORIZE",
      route: "/fleet/consent/" + action,
      target: JSON.stringify({ site, summary, reviewer: reviewer.username, ref }),
      status: 200,
    },
  });
  return review ? "reviewed" : "allowed";
}
