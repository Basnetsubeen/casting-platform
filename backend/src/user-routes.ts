import { manageFleetUser } from "./fleet/privilege.js";
import { authority, factorVersion, protectedAccount, verifyFactor } from "./fleet/authority.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { credentialVersion, requirePermission, requireSignedIn, type MfaTicket, type SessionJwtPayload } from "./auth.js";
import { base32, hashRecovery, newRecoveryCodes, newSecret, otpauthUri, seal, unseal, verifyTotp } from "./mfa.js";
import { acceptKey, MAX_PASSKEYS, madeKey, usedKey, useKey } from "./passkeys.js";
import { hashPassword, passwordProblem, verifyPassword } from "./passwords.js";
import { assignment, fleetAccess, siteAccess } from "./fleet/access.js";
import { ROLES } from "./permissions.js";
import { DuplicateUsernameError, normalizeUsername, PasskeysChangedError, toPublicUser, type UserPatch, type UserRecord } from "./users.js";
import { zodMessage } from "./zod-message.js";
import { AttemptLimiter } from "./attempt-limiter.js";
import { clientAddress } from "./shield.js";
import { browserKey, type SignIns } from "./sign-ins.js";

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

declare module "fastify" {
  interface FastifyInstance {
    /** Whether this is someone's current sign-in code. Each code works once. Only where sign-in asks for one. */
    provesCode?: (user: UserRecord, code: string) => Promise<boolean>;
    /** The same with one of their passkeys. Whoever asked makes sure that each question is answered once. */
    provesKey?: (user: UserRecord, used: z.infer<typeof usedKey>, challenge: string) => Promise<boolean>;
  }
}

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
const code = z.string().trim().min(6).max(24);
const mfaBody = z.union([z.object({ ticket: z.string().min(1).max(4000), code }), z.object({ ticket: z.string().min(1).max(4000), passkey: usedKey })]);
const addKeyBody = z.object({ ticket: z.string().min(1).max(4000), name: z.string().trim().min(1).max(60), made: madeKey }).strict();
const onlyBody = z.discriminatedUnion("only", [z.object({ only: z.literal(true) }), z.object({ only: z.literal(false), code })]);
const CHANGED = "Your passkeys just changed. Try again.";
/** Only adds the passkey it was given out for. */
type NewKeyTicket = { sub: string; purpose: "passkey"; challenge: string; origin: string };
const ticketBody = z.object({ ticket: z.string().min(1).max(4000) });

// Verified against when the username doesn't exist, so both failures take the same time.
let dummyHash: Promise<string> | undefined;

/**
 * `mfaKey` turns on authenticator codes for every sign-in (the hub passes it).
 * `sso` means work directory sign-in is configured, so accounts may turn password sign-in off.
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
    if (!user.passwordLogin) return fail(reply, username, 403, "Sign in through your work identity provider.");

    // The failure count is only cleared after the code, so a known password can't reset code guessing.
    if (mfaKey) return challenge(user, req);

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

  // The next step after a password or work directory sign-in: a code, or first-time setup.
  // Recovery operators never set one up here: their secret lives on the fleet host.
  function challenge(user: UserRecord, req: FastifyRequest) {
    const secret = user.mfaSecret || protectedAccount(user.id) ? undefined : newSecret();
    // A passkey only works on the address it was made on.
    const passkey = randomBytes(32).toString("base64url"), ids = secret ? [] : user.passkeys.filter((k) => k.origin === req.headers.origin).map((k) => k.id);
    const ticket = app.jwt.sign(
      { sub: user.id, purpose: "mfa", version: credentialVersion(user), ...(secret ? { setup: secret.toString("base64url") } : {}), ...(ids.length && { passkey }) } satisfies MfaTicket,
      { expiresIn: "5m" },
    );
    return secret
      ? { mfa: "setup", ticket, setup: { key: base32(secret), uri: otpauthUri(secret, user.username) } }
      : { mfa: "code", ticket, ...(ids.length && { passkey: { challenge: passkey, ids } }), ...(user.passkeyOnly && { passkeyOnly: true }) };
  }

  const unlessChanged = (error: unknown) => { if (error instanceof PasskeysChangedError) return null; throw error; };
  // Each challenge signs in once. Tickets last five minutes, so an older one can be forgotten.
  const spent = new Map<string, number>();
  const spend = (challenge: string) => {
    for (const [c, at] of spent) if (Date.now() - at > 6 * 60_000) spent.delete(c);
    return !spent.has(challenge) && !!spent.set(challenge, Date.now());
  };

  const readTicket = (raw: string): MfaTicket | null => {
    try {
      const t = app.jwt.verify<MfaTicket>(raw);
      return t.purpose === "mfa" && typeof t.sub === "string" ? t : null;
    } catch {
      return null;
    }
  };

  // Work directory sign-in ends with a bare ticket; this turns it into the code or setup step.
  if (mfaKey) app.post("/api/auth/mfa/challenge", async (req, reply) => {
    const parsed = ticketBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const ticket = readTicket(parsed.data.ticket);
    const user = ticket && (await users().findById(ticket.sub));
    if (!user || !user.active || !ticket || ticket.version !== credentialVersion(user)) return reply.unauthorized("Sign in again.");
    return challenge(user, req);
  });

  if (mfaKey) app.post("/api/auth/mfa", async (req, reply) => {
    if (tooMany(req)) return reply.tooManyRequests(WAIT);
    const parsed = mfaBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const ticket = readTicket(parsed.data.ticket);
    if (!ticket) return reply.unauthorized("Sign in again.");
    const user = await users().findById(ticket.sub);
    if (!user || !user.active || ticket.version !== credentialVersion(user)) return reply.unauthorized("Sign in again.");
    const route = "/api/auth/mfa";
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
      return fail(reply, user.username, 423, `Too many failed sign-ins. Try again in ${minutes} minutes.`, route);
    }

    // The production Fleet session store consumes the factor in the issuance transaction.
    const code = "code" in parsed.data ? parsed.data.code : "";
    let patch: UserPatch | null = null;
    let recoveryCodes: string[] | undefined;
    const operator = protectedAccount(user.id);
    if ("passkey" in parsed.data) {
      const passkeys = ticket.passkey ? useKey(user.passkeys, parsed.data.passkey, ticket.passkey, new Date()) : null;
      if (passkeys && spend(ticket.passkey!)) patch = { passkeys };
    } else if (operator) {
      if (await verifyFactor(app, user, code)) patch = {};
    } else if (user.mfaSecret) {
      const step = user.passkeyOnly ? null : verifyTotp(unseal(mfaKey, user.id, user.mfaSecret), code, Date.now(), user.mfaLastStep);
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
      return fail(reply, user.username, 401, "passkey" in parsed.data ? "That passkey didn't work." : user.passkeyOnly ? "This account signs in with a passkey. A recovery code works too." : "That code didn't work.", route);
    }

    if(app.staffSessions){
      const issued=await app.staffSessions.issue(req,reply,user,patch);
      if(!issued)return fail(reply,user.username,401,"Sign in again.",route);
      await audit(user.username,200,route);
      return {...issued,...(recoveryCodes?{recoveryCodes}:{})};
    }
    const updated = await users().update(user.id, { ...patch, failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }, patch.passkeys && user.passkeys).catch(unlessChanged);
    if (!updated) return fail(reply, user.username, 401, "That passkey didn't work.", route);
    await audit(user.username, 200, route);
    const token = app.jwt.sign(
      { sub: user.id, username: user.username, role: user.role, version: credentialVersion(user), mfa: true, ...(operator && { factor: factorVersion(user.id) }) } satisfies SessionJwtPayload,
      { expiresIn: "12h" },
    );
    return { token, user: toPublicUser(updated), ...(recoveryCodes ? { recoveryCodes } : {}) };
  });

  if (mfaKey) {
    app.decorate("provesCode", async (user: UserRecord, code: string) => {
      if (protectedAccount(user.id)) return verifyFactor(app, user, code);
      const step = user.mfaSecret ? verifyTotp(unseal(mfaKey, user.id, user.mfaSecret), code, Date.now(), user.mfaLastStep) : null;
      if (step !== null) await users().update(user.id, { mfaLastStep: step });
      return step !== null;
    });
    app.decorate("provesKey", async (user: UserRecord, used: z.infer<typeof usedKey>, challenge: string) => {
      const passkeys = useKey(user.passkeys, used, challenge, new Date());
      return !!passkeys && !!await users().update(user.id, { passkeys }, user.passkeys).catch(unlessChanged);
    });
    const mine = (user: UserRecord) => ({ only: user.passkeyOnly, keys: user.passkeys.map(({ id, name, addedAt, usedAt, origin }) => ({ id, name, addedAt, usedAt, origin })) });
    /** An open session alone must not be enough to let someone else in for good. */
    const proves = async (req: FastifyRequest, reply: FastifyReply, code: string) => {
      if (await app.provesCode!(req.account!, code)) return true;
      const from = clientAddress(req);
      if (from) sources.fail(from);
      reply.badRequest("That code didn't work. Wait for the next one and try again.");
      return false;
    };
    const signedIn = { preHandler: requireSignedIn };

    app.get("/api/auth/passkeys", signedIn, async (req) => mine(req.account!));

    app.post("/api/auth/passkeys/start", signedIn, async (req, reply) => {
      if (tooMany(req)) return reply.tooManyRequests(WAIT);
      const parsed = z.object({ code }).safeParse(req.body), me = req.account!, origin = req.headers.origin;
      if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
      if (protectedAccount(me.id)) return reply.forbidden("This account's second step is kept on the fleet host.");
      if (!origin) return reply.badRequest("Add a passkey from the hub's own page.");
      if (me.passkeys.length >= MAX_PASSKEYS) return reply.conflict(`Remove a passkey first. An account can have ${MAX_PASSKEYS}.`);
      if (!(await proves(req, reply, parsed.data.code))) return reply;
      const challenge = randomBytes(32).toString("base64url");
      return { ticket: app.jwt.sign({ sub: me.id, purpose: "passkey", challenge, origin } satisfies NewKeyTicket, { expiresIn: "5m" }), challenge, user: { id: me.id, name: me.username, displayName: me.displayName }, have: me.passkeys.map((k) => k.id) };
    });

    app.post("/api/auth/passkeys", signedIn, async (req, reply) => {
      const parsed = addKeyBody.safeParse(req.body), me = req.account!;
      if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
      let t: NewKeyTicket | null = null;
      try { t = app.jwt.verify<NewKeyTicket>(parsed.data.ticket); } catch { /* expired */ }
      if (!t || t.purpose !== "passkey" || t.sub !== me.id || !spend(t.challenge)) return reply.badRequest("That took too long. Start again.");
      const key = acceptKey(parsed.data.made, t.challenge, t.origin, parsed.data.name, new Date());
      if (!key) return reply.badRequest("That passkey can't be used here.");
      if (me.passkeys.length >= MAX_PASSKEYS || me.passkeys.some((k) => k.id === key.id)) return reply.conflict("This passkey is already on your account.");
      const saved = await users().update(me.id, { passkeys: [...me.passkeys, key] }, me.passkeys).catch(unlessChanged);
      return saved ? reply.code(201).send(mine(saved)) : reply.conflict(CHANGED);
    });

    app.delete("/api/auth/passkeys/:id", signedIn, async (req, reply) => {
      const me = req.account!, passkeys = me.passkeys.filter((k) => k.id !== (req.params as { id: string }).id);
      if (passkeys.length === me.passkeys.length) return reply.notFound("That passkey is already gone.");
      if (me.passkeyOnly && !passkeys.length) return reply.conflict("Accept codes again before you remove your last passkey.");
      const saved = await users().update(me.id, { passkeys }, me.passkeys).catch(unlessChanged);
      return saved ? mine(saved) : reply.conflict(CHANGED);
    });

    app.put("/api/auth/passkeys/only", signedIn, async (req, reply) => {
      if (tooMany(req)) return reply.tooManyRequests(WAIT);
      const parsed = onlyBody.safeParse(req.body), me = req.account!;
      if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
      if (parsed.data.only && !me.passkeys.length) return reply.conflict("Add a passkey first.");
      if (!parsed.data.only && !(await proves(req, reply, parsed.data.code))) return reply;
      return mine(await users().update(me.id, { passkeyOnly: parsed.data.only }));
    });
  }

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

  if (fleet) app.get("/api/users/approval", manage, async req => ({ mode: authority(req.account!) }));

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
    const reviewOnly = fleet && parsed.data.role === "ADMINISTRATOR" && authority(req.account!) === "review";
    const password = passwordLogin && !reviewOnly ? parsed.data.password ?? "" : randomBytes(24).toString("base64url");
    const problem = passwordProblem(password);
    if (problem) return reply.badRequest(problem);
    const scope = assignment(fleet, parsed.data.role, parsed.data.fleetAccess, parsed.data.siteAccess);
    if (!scope) return reply.badRequest("Choose a valid role and hotel access.");
    try {
      const data = {
        ...scope,
        ...(fleet ? { email: mail ?? null, passwordLogin } : {}),
        username: parsed.data.username,
        displayName: parsed.data.displayName,
        role: parsed.data.role,
        passwordHash: await hashPassword(password),
      };
      if (fleet) return await manageFleetUser(app, req, reply, { operation: "create", data });
      return reply.code(201).send(toPublicUser(await users().create(data)));
    } catch (error) {
      if (error instanceof DuplicateUsernameError) return reply.conflict(mail ? "That username or email is taken." : "That username is taken.");
      throw error;
    }
  });

  // Email and password-off accounts are for the hub, and password-off needs somewhere else to sign in.
  function signInRules(mail: string | null, passwordLogin: boolean) {
    if (!fleet && (mail || !passwordLogin)) return "Email sign-in is only available on the fleet hub.";
    if (!passwordLogin && !sso) return "Configure work single sign-on before turning passwords off.";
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
    // A new email is a new invitation: the old work directory link no longer applies.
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
      const data = { ...changes, ...scope, ...relink };
      if (fleet) return await manageFleetUser(app, req, reply, { operation: "edit", target, data });
      return toPublicUser(await users().update(target.id, data));
    } catch (error) {
      if (error instanceof DuplicateUsernameError) return reply.conflict("That email is already used by another account.");
      throw error;
    }
  });

  app.post("/api/users/:id/password", manage, async (req, reply) => {
    const parsed = resetBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const target = await findTarget((req.params as { id: string }).id, reply);
    if (!target) return;
    const reviewOnly = fleet && target.role === "ADMINISTRATOR" && authority(req.account!) === "review";
    const problem = passwordProblem(parsed.data.password);
    if (!reviewOnly && problem) return reply.badRequest(problem);
    const data = { ...(reviewOnly ? {} : { passwordHash: await hashPassword(parsed.data.password) }), failedLogins: 0, lockedUntil: null };
    if (fleet) return await manageFleetUser(app, req, reply, { operation: "password", target, data });
    await users().update(target.id, data);
    return reply.code(204).send();
  });

  app.post("/api/users/:id/unlock", manage, async (req, reply) => {
    const target = await findTarget((req.params as { id: string }).id, reply);
    if (!target) return;
    if (fleet) return await manageFleetUser(app, req, reply, { operation: "unlock", target, data: { failedLogins: 0, lockedUntil: null } });
    await users().update(target.id, { failedLogins: 0, lockedUntil: null });
    return reply.code(204).send();
  });

  // Forces setup at the next sign-in and ends that account's sessions.
  if (mfaKey) app.post("/api/users/:id/mfa/reset", manage, async (req, reply) => {
    const target = await findTarget((req.params as { id: string }).id, reply);
    if (!target) return;
    if (target.id === req.account!.id) return reply.forbidden("Ask another administrator to reset your authenticator.");
    const data = { mfaSecret: null, mfaLastStep: null, mfaRecovery: [], passkeys: [], passkeyOnly: false };
    if (fleet) return await manageFleetUser(app, req, reply, { operation: "authenticator", target, data });
    await users().update(target.id, data);
    return reply.code(204).send();
  });

  app.get("/api/audit", manage, async (req) => {
    const limit = Math.min(Math.max(Number((req.query as { limit?: string }).limit) || 200, 1), 1000);
    return users().listAudit(limit);
  });
}
