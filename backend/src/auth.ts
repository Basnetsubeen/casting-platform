import { protectedAccount, factorVersion } from "./fleet/authority.js";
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

/** `factor` binds a recovery operator's session to the secret on the fleet host (fleet/authority.ts). */
export type SessionJwtPayload = { sub: string; username: string; role: Role; version: string; mfa?: true; factor?: string; sid?: string; relay?: string };
/** Live single-request tokens for actions relayed from the hub (fleet/delegate.ts). Never leave this process. */
export const relayTokens = new Set<string>();
/** Only completes the authenticator step. `setup` carries a new secret for first-time setup. */
export type MfaTicket = { sub: string; purpose: "mfa"; version: string; setup?: string; /** What a passkey has to sign. */ passkey?: string };

// Every password write generates a fresh, public scrypt salt. Never include the derived key.
export const credentialVersion = (user: Pick<UserRecord, "passwordHash" | "privilegeRevision">) => (user.passwordHash.split("$")[1] ?? "") + (user.privilegeRevision ? "." + user.privilegeRevision : "");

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
      mfaSecret: null, mfaLastStep: null, mfaRecovery: [], passkeys: [], passkeyOnly: false, email: null, passwordLogin: false, ssoProvider: null, ssoSubject: null,
      fleetUnits: [], fleetGroups: [], fleetSites: [], fleetBrands: [], fleetRegions: [], fleetHotels: [], siteRights: [],
    };
    return;
  }
  const user = typeof payload.sub === "string" ? await req.server.users.findById(payload.sub) : null;
  if (!user || !user.active || !payload.version || payload.version !== credentialVersion(user)) return reply.unauthorized("Invalid or missing token");
  const operator = !!req.server.fleetDb && protectedAccount(user.id);
  // Sessions from before MFA, or from before an administrator reset it, stop working.
  if (req.server.mfaRequired && (payload.mfa !== true || !(user.mfaSecret || operator))) return reply.unauthorized("Invalid or missing token");
  if (req.server.fleetDb && (operator || payload.factor) &&
    (!payload.factor || payload.factor !== factorVersion(user.id) || user.role !== "ADMINISTRATOR" ||
     (user.lockedUntil && +user.lockedUntil > Date.now()))) return reply.unauthorized("Sign in again with your authenticator.");
  if(req.server.staffSessions){
    if(!await req.server.staffSessions.active(payload.sid,user))return reply.unauthorized("Session expired or revoked.");
    req.staffSessionId=payload.sid;
  }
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
