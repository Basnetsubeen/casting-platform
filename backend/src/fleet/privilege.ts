import { Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { credentialVersion } from "../auth.js";
import { normalizeUsername, PrismaUserStore, toPublicUser, type UserCreate, type UserPatch, type UserRecord } from "../users.js";
import { authority, consent, protectedAccount } from "./authority.js";

type Mutation = { operation: "create"; data: UserCreate; target?: undefined } |
  { operation: "edit" | "unlock" | "password" | "authenticator"; data: UserPatch; target: UserRecord };

// Both operators enter the account and permissions. Only the executor sets a
// password. The reviewer never needs to know it, even for new accounts.
export async function manageFleetUser(app: FastifyInstance, req: FastifyRequest, reply: FastifyReply, change: Mutation) {
  const actor = req.account!, db = app.fleetDb;
  const { operation, target, data } = change;
  const privileged = target?.role === "ADMINISTRATOR" || data.role === "ADMINISTRATOR";
  if (privileged && (!db || !["review", "ready"].includes(authority(actor))))
    return reply.forbidden("Administrator changes require the two designated MFA operators.");
  if (target && (protectedAccount(target.id) || (privileged && actor.id === target.id)))
    return reply.forbidden("The account cannot participate in its own approval.");
  if (!(app.users instanceof PrismaUserStore)) {
    if (privileged) return reply.conflict("Administrator review requires the fleet database.");
    const saved = operation === "create" ? await app.users.create(change.data) : await app.users.update(target.id, data);
    return respond(reply, operation, saved);
  }
  if (!db) return reply.conflict("Fleet account management requires the fleet database.");
  try {
    const result = await db.$transaction(async tx => {
      // An ordinary edit racing a promotion must never become an unreviewed admin edit.
      const ids = [actor.id, ...(target ? [target.id] : [])];
      await tx.$queryRaw`SELECT id FROM "User" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
      const live = await tx.user.findUnique({ where: { id: actor.id } });
      if (!live?.active || live.role !== "ADMINISTRATOR" || credentialVersion(live) !== credentialVersion(actor) ||
          (live.lockedUntil && +live.lockedUntil > Date.now())) return "stale";
      const before = target && await tx.user.findUnique({ where: { id: target.id } });
      if (target && (!before || before.role !== target.role || credentialVersion(before) !== credentialVersion(target) ||
          before.active !== target.active || before.email !== target.email || before.passwordLogin !== target.passwordLogin))
        return "stale";
      if (privileged) {
        const username = operation === "create" ? normalizeUsername(change.data.username) : target.username;
        const { passwordHash: _omit, ...fields } = data;
        const active = operation === "create" ? undefined : change.data.active;
        const summary = [operation, username, before?.role, data.role, active === false ? "disable" :
          active === true ? "enable" : undefined].filter(Boolean).join(" ");
        const decision = await consent(app, tx, actor, "fleet", "privilege", [operation, username,
          before?.id, before?.updatedAt, before?.privilegeRevision, before?.role, before?.email, before?.active, fields], "admin-v1", summary);
        if (decision !== "allowed") return decision;
        if (before) {
          const revoked = await tx.supportPeer.updateMany({ where: { engineer: before.id, revoked: false },
            data: { revoked: true } });
          await tx.auditEvent.create({ data: { method: "CHANGE", route: "/fleet/privilege/apply",
            username: actor.username, status: 200, target: JSON.stringify({ account: before.username,
              operation, role: data.role ?? before.role, revoked: revoked.count }) } });
        }
      }
      if (operation === "create") return tx.user.create({ data: { ...change.data, username: normalizeUsername(change.data.username) } });
      return tx.user.update({ where: { id: target.id }, data: {
        ...change.data, ...(privileged && { privilegeRevision: { increment: 1 } }),
      } });
    });
    if (result === "stale") return reply.conflict("The account changed. Refresh and review again.");
    if (result === "denied") return reply.conflict("Ask the independent reviewer to submit the same change first. Reviews expire after five minutes.");
    if (result === "reviewed") return reply.code(202).send({ reviewed: true });
    return respond(reply, operation, result as unknown as UserRecord);
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return reply.conflict("Username or email already in use.");
    throw e;
  }
}

function respond(reply: FastifyReply, operation: Mutation["operation"], user: UserRecord) {
  if (operation === "create") return reply.code(201).send(toPublicUser(user));
  if (operation === "edit") return reply.send(toPublicUser(user));
  return reply.code(204).send();
}
