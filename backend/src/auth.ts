import type { FastifyReply, FastifyRequest } from "fastify";
import { permissionsFor, type Permission, type Role } from "./permissions.js";
import type { UserRecord, UserStore } from "./users.js";

declare module "fastify" {
  interface FastifyInstance {
    users: UserStore;
    /** Set on the hub: every session must have passed an authenticator code. */
    mfaRequired?: boolean;
  }
  interface FastifyRequest {
    /** The signed-in console user, set by `requireSignedIn` / `requirePermission`. */
    account?: UserRecord;
  }
}

export type SessionJwtPayload = { sub: string; username: string; role: Role; mfa?: true; relay?: string };
/** Live single-request tokens for actions relayed from the hub (fleet/delegate.ts). Never leave this process. */
export const relayTokens = new Set<string>();
/** Only completes the authenticator step. `setup` carries a new secret for first-time setup. */
export type MfaTicket = { sub: string; purpose: "mfa"; setup?: string };

/**
 * Verifies the token and reloads the user, so disabling an account or changing its role takes
 * effect on the next request instead of when the token expires.
 */
export async function requireSignedIn(req: FastifyRequest, reply: FastifyReply) {
  let payload: SessionJwtPayload & { purpose?: unknown };
  try {
    payload = await req.jwtVerify<SessionJwtPayload & { purpose?: unknown }>();
  } catch {
    return reply.unauthorized("Invalid or missing token");
  }
  if (payload.purpose !== undefined) return reply.unauthorized("Invalid or missing token");
  if (payload.relay !== undefined) {
    if (typeof payload.relay !== "string" || !relayTokens.has(payload.relay)) return reply.unauthorized("Invalid or missing token");
    req.account = {
      id: "fleet-relay", username: payload.username, displayName: payload.username, passwordHash: "", role: payload.role,
      active: true, failedLogins: 0, lockedUntil: null, lastLoginAt: null, createdAt: new Date(0),
      mfaSecret: null, mfaLastStep: null, mfaRecovery: [], email: null, passwordLogin: false, ssoProvider: null, ssoSubject: null,
      fleetBrands: [], fleetRegions: [], fleetHotels: [], siteRights: [],
    };
    return;
  }
  const user = typeof payload.sub === "string" ? await req.server.users.findById(payload.sub) : null;
  if (!user || !user.active) return reply.unauthorized("Invalid or missing token");
  // Sessions from before MFA, or from before an administrator reset it, stop working.
  if (req.server.mfaRequired && (payload.mfa !== true || !user.mfaSecret)) return reply.unauthorized("Invalid or missing token");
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
