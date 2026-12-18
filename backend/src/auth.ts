import { protectedAccount, factorVersion } from "./fleet/authority.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { permissionsFor, type Permission, type Role } from "./permissions.js";
import type { UserRecord, UserStore } from "./users.js";

declare module "fastify" {
  interface FastifyInstance {
    users: UserStore;
  }
  interface FastifyRequest {
    /** The signed-in console user, set by `requireSignedIn` / `requirePermission`. */
    account?: UserRecord;
  }
}

export type SessionJwtPayload = { sub: string; username: string; role: Role; version: string; mfa?: string };

// Every password write generates a fresh, public scrypt salt. Never include the derived key.
export const credentialVersion = (user: UserRecord) => user.passwordHash.split("$")[1] ?? "";

/**
 * Verifies the token and reloads the user, so disabling an account or changing its role takes
 * effect on the next request instead of when the token expires.
 */
export async function requireSignedIn(req: FastifyRequest, reply: FastifyReply) {
  let payload: SessionJwtPayload;
  try {
    payload = await req.jwtVerify<SessionJwtPayload>();
  } catch {
    return reply.unauthorized("Invalid or missing token");
  }
  const user = typeof payload.sub === "string" ? await req.server.users.findById(payload.sub) : null;
  if (!user || !user.active || !payload.version || payload.version !== credentialVersion(user)) return reply.unauthorized("Invalid or missing token");
  if (req.server.fleetDb && (protectedAccount(user.id) || payload.mfa) &&
    (!payload.mfa || payload.mfa !== factorVersion(user.id) || user.role !== "ADMINISTRATOR" ||
     (user.lockedUntil && +user.lockedUntil > Date.now()))) return reply.unauthorized("Sign in again with your authenticator.");
  req.account = user;
}

export function requirePermission(p: Permission | ((req: FastifyRequest) => Permission)) {
  return async function permissionGuard(req: FastifyRequest, reply: FastifyReply) {
    await requireSignedIn(req, reply);
    if (reply.sent || !req.account) return;
    const needed = typeof p === "function" ? p(req) : p;
    if (!permissionsFor(req.account.role).includes(needed)) return reply.forbidden("Your role doesn't include this");
  };
}

/** Like requirePermission, but any one of `ps` is enough. */
export function requireAnyPermission(...ps: Permission[]) {
  return async function anyPermissionGuard(req: FastifyRequest, reply: FastifyReply) {
    await requireSignedIn(req, reply);
    if (reply.sent || !req.account) return;
    const mine = permissionsFor(req.account.role);
    if (!ps.some((p) => mine.includes(p))) return reply.forbidden("Your role doesn't include this");
  };
}
