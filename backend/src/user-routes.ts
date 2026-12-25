import { factorVersion, protectedAccount, verifyFactor } from "./fleet/authority.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { credentialVersion, requirePermission, requireSignedIn, type MfaTicket, type SessionJwtPayload } from "./auth.js";
import { base32, hashRecovery, newRecoveryCodes, newSecret, otpauthUri, seal, unseal, verifyTotp } from "./mfa.js";
import { hashPassword, passwordProblem, verifyPassword } from "./passwords.js";
import { assignment, fleetAccess, siteAccess } from "./fleet/access.js";
import { ROLES } from "./permissions.js";
import { DuplicateUsernameError, normalizeUsername, toPublicUser, type UserPatch, type UserRecord } from "./users.js";
import { zodMessage } from "./zod-message.js";
import { AttemptLimiter } from "./attempt-limiter.js";
import { clientAddress } from "./shield.js";
import { browserKey, type SignIns } from "./sign-ins.js";

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

const loginBody = z.object({ username: z.string().min(1), password: z.string().min(1), browser: browserKey.optional() });
/** Only asks whether a colleague allowed this sign-in yet. */
type BrowserTicket = { sub: string; purpose: "browser"; asked: string; passwordOf: string };
const passwordChangeBody = z.object({ currentPassword: z.string(), newPassword: z.string() });
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const createBody = z.object({
  fleetAccess: fleetAccess.optional(),
  siteAccess: siteAccess.optional(),
  email: email.optional(),
  passwordLogin: z.boolean().optional(),
  username: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9._-]+$/, "Use letters, numbers, dots, dashes or underscores"),
  displayName: z.string().trim().min(1).max(80),
  role: z.enum(ROLES),
  password: z.string().optional(),
});
const patchBody = z
  .object({
    displayName: z.string().trim().min(1).max(80),
    role: z.enum(ROLES),
    active: z.boolean(),
    fleetAccess: fleetAccess.optional(),
    siteAccess: siteAccess.optional(),
    email: email.nullable(),
    passwordLogin: z.boolean(),
  })
  .partial();
const resetBody = z.object({ password: z.string() });
const mfaBody = z.object({ ticket: z.string().min(1).max(4000), code: z.string().trim().min(6).max(24) });
const ticketBody = z.object({ ticket: z.string().min(1).max(4000) });

// Verified against when the username doesn't exist, so both failures take the same time.
let dummyHash: Promise<string> | undefined;

/**
 * `mfaKey` turns on authenticator codes for every sign-in (the hub passes it).
 * `sso` means Microsoft or Google sign-in is configured, so accounts may turn password sign-in off.
 */
export function registerUserRoutes(
  app: FastifyInstance,
  { fleet = false, mfaKey, sso = false, signIns }: { fleet?: boolean; mfaKey?: Buffer; sso?: boolean; signIns?: SignIns } = {},
) {
  const users = () => app.users;
  if (mfaKey) app.decorate("mfaRequired", true);

  const audit = (username: string, status: number, route = "/api/auth/login") =>
    users()
      .addAudit({ username, method: "POST", route, target: null, status })
      .catch((error) => app.log.error({ error }, "could not write audit event"));

  // One account locks after five misses. This stops one device trying a few passwords on every account.
  const sources = new AttemptLimiter(20, 10 * 60_000);
  const tooMany = (req: FastifyRequest) => {
    const from = clientAddress(req);
    return from !== null && sources.blocked(from);
  };
  const WAIT = "Too many failed sign-ins from this device. Try again in 10 minutes.";

  const fail = async (reply: FastifyReply, username: string, status: number, message: string, route?: string) => {
    const from = clientAddress(reply.request);
    if (status === 401 && from) sources.fail(from);
    await audit(username, status, route);
    const error = { 401: "Unauthorized", 403: "Forbidden", 423: "Locked" }[status] ?? "Error";
    return reply.code(status).send({ statusCode: status, error, message });
  };

  app.post("/api/auth/login", async (req, reply) => {
    if (tooMany(req)) return reply.tooManyRequests(WAIT);
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const username = normalizeUsername(parsed.data.username);
    const user = await users().findByUsername(username);

    if (!user) {
      dummyHash ??= hashPassword("not-a-real-password");
      await verifyPassword(parsed.data.password, await dummyHash);
      return fail(reply, username, 401, "Invalid credentials");
    }
    if (!user.active) return fail(reply, username, 403, "This account is disabled.");
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
      return fail(reply, username, 423, `Too many failed sign-ins. Try again in ${minutes} minutes.`);
    }
    if (!(await verifyPassword(parsed.data.password, user.passwordHash))) {
      const failedLogins = user.failedLogins + 1;
      await users().update(user.id, {
        failedLogins,
        lockedUntil: failedLogins >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil,
      });
      return fail(reply, username, 401, "Invalid credentials");
    }
    if (!user.passwordLogin) return fail(reply, username, 403, "Sign in with Microsoft or Google.");

    // The failure count is only cleared after the code, so a known password can't reset code guessing.
    if (mfaKey) return challenge(user);

    const gate = await signIns?.gate(user, parsed.data.browser, clientAddress(req), req.headers["user-agent"]);
    if (gate?.state === "refused") return fail(reply, username, 403, gate.message);
    if (gate?.state === "wait") {
      await audit(username, 202);
      // Not a session: `purpose` keeps every other route from accepting it. The version ends it when the password changes.
      const ticket = app.jwt.sign({ sub: user.id, purpose: "browser", asked: gate.id, passwordOf: credentialVersion(user) } satisfies BrowserTicket, { expiresIn: "30m" });
      return reply.code(202).send({ waiting: { ticket, until: gate.until } });
    }
    return open(user);
  });

  async function open(user: UserRecord) {
    const updated = await users().update(user.id, { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() });
    await audit(user.username, 200);
    const token = app.jwt.sign(
      { sub: user.id, username: user.username, role: user.role, version: credentialVersion(user) } satisfies SessionJwtPayload,
      { expiresIn: "12h" },
    );
    return { token, user: toPublicUser(updated) };
  }

  // A sign-in from a new browser asks here until a colleague decides.
  if (signIns) app.post("/api/auth/waiting", async (req, reply) => {
    const parsed = ticketBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    let ticket: BrowserTicket;
    try { ticket = app.jwt.verify<BrowserTicket>(parsed.data.ticket); } catch { return reply.unauthorized("Sign in again."); }
    const user = ticket.purpose === "browser" && typeof ticket.sub === "string" ? await users().findById(ticket.sub) : null;
    if (!user || !user.active || ticket.passwordOf !== credentialVersion(user)) return reply.unauthorized("Sign in again.");
    const outcome = await signIns.outcome(ticket.asked, user.id);
    if (outcome === "waiting") return reply.code(202).send({ waiting: true });
    if (outcome === "refused") return fail(reply, user.username, 403, "This sign-in was refused, or nobody answered in time.");
    return open(user);
  });

  // The next step after a password or Microsoft/Google sign-in: a code, or first-time setup.
  // Recovery operators never set one up here: their secret lives on the fleet host.
  function challenge(user: UserRecord) {
    const secret = user.mfaSecret || protectedAccount(user.id) ? undefined : newSecret();
    const ticket = app.jwt.sign(
      { sub: user.id, purpose: "mfa", ...(secret ? { setup: secret.toString("base64url") } : {}) } satisfies MfaTicket,
      { expiresIn: "5m" },
    );
    return secret
      ? { mfa: "setup", ticket, setup: { key: base32(secret), uri: otpauthUri(secret, user.username) } }
      : { mfa: "code", ticket };
  }

  const readTicket = (raw: string): MfaTicket | null => {
    try {
      const t = app.jwt.verify<MfaTicket>(raw);
      return t.purpose === "mfa" && typeof t.sub === "string" ? t : null;
    } catch {
      return null;
    }
  };

  // Microsoft and Google sign-in end with a bare ticket; this turns it into the code or setup step.
  if (mfaKey) app.post("/api/auth/mfa/challenge", async (req, reply) => {
    const parsed = ticketBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const ticket = readTicket(parsed.data.ticket);
    const user = ticket && (await users().findById(ticket.sub));
    if (!user || !user.active) return reply.unauthorized("Sign in again.");
    return challenge(user);
  });

  if (mfaKey) app.post("/api/auth/mfa", async (req, reply) => {
    if (tooMany(req)) return reply.tooManyRequests(WAIT);
    const parsed = mfaBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const ticket = readTicket(parsed.data.ticket);
    if (!ticket) return reply.unauthorized("Sign in again.");
    const user = await users().findById(ticket.sub);
    if (!user || !user.active) return reply.unauthorized("Sign in again.");
    const route = "/api/auth/mfa";
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
      return fail(reply, user.username, 423, `Too many failed sign-ins. Try again in ${minutes} minutes.`, route);
    }

    // shortcut: two requests with the same code in the same instant can both pass; needs a conditional update to close.
    const code = parsed.data.code;
    let patch: UserPatch | null = null;
    let recoveryCodes: string[] | undefined;
    const operator = protectedAccount(user.id);
    if (operator) {
      if (await verifyFactor(app, user, code)) patch = {};
    } else if (user.mfaSecret) {
      const step = verifyTotp(unseal(mfaKey, user.id, user.mfaSecret), code, Date.now(), user.mfaLastStep);
      const hash = hashRecovery(code);
      if (step !== null) patch = { mfaLastStep: step };
      else if (user.mfaRecovery.includes(hash)) patch = { mfaRecovery: user.mfaRecovery.filter((h) => h !== hash) };
    } else if (ticket.setup) {
      const secret = Buffer.from(ticket.setup, "base64url");
      const step = verifyTotp(secret, code, Date.now(), null);
      if (step !== null) {
        const fresh = newRecoveryCodes();
        recoveryCodes = fresh.codes;
        patch = { mfaSecret: seal(mfaKey, user.id, secret), mfaLastStep: step, mfaRecovery: fresh.hashes };
      }
    }
    if (!patch) {
      const failedLogins = user.failedLogins + 1;
      await users().update(user.id, {
        failedLogins,
        lockedUntil: failedLogins >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil,
      });
      return fail(reply, user.username, 401, "That code didn't work.", route);
    }

    const updated = await users().update(user.id, { ...patch, failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() });
    await audit(user.username, 200, route);
    const token = app.jwt.sign(
      { sub: user.id, username: user.username, role: user.role, version: credentialVersion(user), mfa: true, ...(operator && { factor: factorVersion(user.id) }) } satisfies SessionJwtPayload,
      { expiresIn: "12h" },
    );
    return { token, user: toPublicUser(updated), ...(recoveryCodes ? { recoveryCodes } : {}) };
  });

  app.get("/api/auth/me", { preHandler: requireSignedIn }, async (req) => toPublicUser(req.account!));

  app.post("/api/auth/password", { preHandler: requireSignedIn }, async (req, reply) => {
    const parsed = passwordChangeBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const me = req.account!;
    if (!(await verifyPassword(parsed.data.currentPassword, me.passwordHash))) {
      return reply.badRequest("Current password is wrong.");
    }
    const problem = passwordProblem(parsed.data.newPassword);
    if (problem) return reply.badRequest(problem);
    await users().update(me.id, { passwordHash: await hashPassword(parsed.data.newPassword) });
    return reply.code(204).send();
  });

  const manage = { preHandler: requirePermission("users.manage") };

  app.get("/api/users", manage, async () =>
    (await users().list()).sort((a, b) => a.username.localeCompare(b.username)).map(toPublicUser),
  );

  app.post("/api/users", manage, async (req, reply) => {
    const parsed = createBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const { email: mail, passwordLogin = true } = parsed.data;
    const signInProblem = signInRules(mail ?? null, passwordLogin);
    if (signInProblem) return reply.badRequest(signInProblem);
    // An account without password sign-in still gets an unusable random hash.
    const password = passwordLogin ? parsed.data.password ?? "" : randomBytes(24).toString("base64url");
    const problem = passwordProblem(password);
    if (problem) return reply.badRequest(problem);
    const scope = assignment(fleet, parsed.data.role, parsed.data.fleetAccess, parsed.data.siteAccess);
    if (!scope) return reply.badRequest("Choose a valid role and hotel access.");
    try {
      const user = await users().create({
        ...scope,
        ...(fleet ? { email: mail ?? null, passwordLogin } : {}),
        username: parsed.data.username,
        displayName: parsed.data.displayName,
        role: parsed.data.role,
        passwordHash: await hashPassword(password),
      });
      return reply.code(201).send(toPublicUser(user));
    } catch (error) {
      if (error instanceof DuplicateUsernameError) return reply.conflict(mail ? "That username or email is taken." : "That username is taken.");
      throw error;
    }
  });

  // Email and password-off accounts are for the hub, and password-off needs somewhere else to sign in.
  function signInRules(mail: string | null, passwordLogin: boolean) {
    if (!fleet && (mail || !passwordLogin)) return "Email sign-in is only available on the fleet hub.";
    if (!passwordLogin && !sso) return "Configure Microsoft or Google sign-in before turning passwords off.";
    if (!passwordLogin && !mail) return "Add an email before turning password sign-in off.";
    return null;
  }

  const findTarget = async (id: string, reply: FastifyReply): Promise<UserRecord | null> => {
    if (fleet && protectedAccount(id)) {
      reply.forbidden("This account is protected. Use your own password settings or the fleet host console.");
      return null;
    }
    const user = await users().findById(id);
    if (!user) reply.notFound("User not found");
    return user;
  };

  app.patch("/api/users/:id", manage, async (req, reply) => {
    const parsed = patchBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const target = await findTarget((req.params as { id: string }).id, reply);
    if (!target) return;

    const { fleetAccess: access, siteAccess: site, ...changes } = parsed.data;
    const scope = assignment(fleet, changes.role, access, site);
    if (!scope) return reply.badRequest("Choose a valid role and hotel access.");
    if (changes.email !== undefined || changes.passwordLogin !== undefined) {
      const signInProblem = signInRules(
        changes.email === undefined ? target.email : changes.email,
        changes.passwordLogin ?? target.passwordLogin,
      );
      if (signInProblem) return reply.badRequest(signInProblem);
    }
    // A new email is a new invitation: the old Microsoft or Google link no longer applies.
    const relink = changes.email !== undefined && changes.email !== target.email ? { ssoProvider: null, ssoSubject: null } : {};
    const losesAdmin =
      target.role === "ADMINISTRATOR" &&
      target.active &&
      ((parsed.data.role !== undefined && parsed.data.role !== "ADMINISTRATOR") || parsed.data.active === false);
    if (losesAdmin) {
      const otherAdmins = (await users().list()).filter((u) => u.id !== target.id && u.role === "ADMINISTRATOR" && u.active);
      if (otherAdmins.length === 0) return reply.conflict("At least one active Administrator is required.");
    }
    try {
      return toPublicUser(await users().update(target.id, { ...changes, ...scope, ...relink }));
    } catch (error) {
      if (error instanceof DuplicateUsernameError) return reply.conflict("That email is already used by another account.");
      throw error;
    }
  });

  app.post("/api/users/:id/password", manage, async (req, reply) => {
    const parsed = resetBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const problem = passwordProblem(parsed.data.password);
    if (problem) return reply.badRequest(problem);
    const target = await findTarget((req.params as { id: string }).id, reply);
    if (!target) return;
    await users().update(target.id, {
      passwordHash: await hashPassword(parsed.data.password),
      failedLogins: 0,
      lockedUntil: null,
    });
    return reply.code(204).send();
  });

  app.post("/api/users/:id/unlock", manage, async (req, reply) => {
    const target = await findTarget((req.params as { id: string }).id, reply);
    if (!target) return;
    await users().update(target.id, { failedLogins: 0, lockedUntil: null });
    return reply.code(204).send();
  });

  // Forces setup at the next sign-in and ends that account's sessions.
  if (mfaKey) app.post("/api/users/:id/mfa/reset", manage, async (req, reply) => {
    const target = await findTarget((req.params as { id: string }).id, reply);
    if (!target) return;
    if (target.id === req.account!.id) return reply.forbidden("Ask another administrator to reset your authenticator.");
    await users().update(target.id, { mfaSecret: null, mfaLastStep: null, mfaRecovery: [] });
    return reply.code(204).send();
  });

  app.get("/api/audit", manage, async (req) => {
    const limit = Math.min(Math.max(Number((req.query as { limit?: string }).limit) || 200, 1), 1000);
    return users().listAudit(limit);
  });
}
