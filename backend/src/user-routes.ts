import { factorVersion, protectedAccount, verifyFactor } from "./fleet/authority.js";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { credentialVersion, requirePermission, requireSignedIn, type SessionJwtPayload } from "./auth.js";
import { hashPassword, passwordProblem, verifyPassword } from "./passwords.js";
import { assignment, fleetAccess } from "./fleet/access.js";
import { ROLES } from "./permissions.js";
import { DuplicateUsernameError, normalizeUsername, toPublicUser, type UserRecord } from "./users.js";
import { zodMessage } from "./zod-message.js";

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

const loginBody = z.object({ otp: z.string().max(6).optional(), username: z.string().min(1), password: z.string().min(1) });
const passwordChangeBody = z.object({ currentPassword: z.string(), newPassword: z.string() });
const createBody = z.object({
  fleetAccess: fleetAccess.optional(),
  username: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9._-]+$/, "Use letters, numbers, dots, dashes or underscores"),
  displayName: z.string().trim().min(1).max(80),
  role: z.enum(ROLES),
  password: z.string(),
});
const patchBody = z
  .object({
    displayName: z.string().trim().min(1).max(80),
    role: z.enum(ROLES),
    active: z.boolean(),
    fleetAccess: fleetAccess.optional(),
  })
  .partial();
const resetBody = z.object({ password: z.string() });

// Verified against when the username doesn't exist, so both failures take the same time.
let dummyHash: Promise<string> | undefined;

export function registerUserRoutes(app: FastifyInstance, { fleet = false } = {}) {
  const users = () => app.users;

  const audit = (username: string, status: number) =>
    users()
      .addAudit({ username, method: "POST", route: "/api/auth/login", target: null, status })
      .catch((error) => app.log.error({ error }, "could not write audit event"));

  const fail = async (reply: FastifyReply, username: string, status: number, message: string) => {
    await audit(username, status);
    const error = { 401: "Unauthorized", 403: "Forbidden", 423: "Locked" }[status] ?? "Error";
    return reply.code(status).send({ statusCode: status, error, message });
  };

  app.post("/api/auth/login", async (req, reply) => {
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
    const second = fleet && protectedAccount(user.id);
    const correct = await verifyPassword(parsed.data.password, user.passwordHash);
    if (correct && second && !parsed.data.otp) return fail(reply,username,403,"Enter your six-digit authenticator code.");
    if (!correct || (second && !(await verifyFactor(app,user,parsed.data.otp)))) {
      const failedLogins = user.failedLogins + 1;
      await users().update(user.id, {
        failedLogins,
        lockedUntil: failedLogins >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil,
      });
      return fail(reply, username, 401, "Invalid credentials");
    }

    const updated = await users().update(user.id, { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() });
    await audit(username, 200);
    const token = app.jwt.sign(
      { sub: user.id, username: user.username, role: user.role, version: credentialVersion(user), ...(second && {mfa:factorVersion(user.id)}) } satisfies SessionJwtPayload,
      { expiresIn: "12h" },
    );
    return { token, user: toPublicUser(updated) };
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
    const problem = passwordProblem(parsed.data.password);
    if (problem) return reply.badRequest(problem);
    const scope = assignment(fleet, parsed.data.role, parsed.data.fleetAccess);
    if (!scope) return reply.badRequest("Choose a valid role and hotel access.");
    try {
      const user = await users().create({
        ...scope,
        username: parsed.data.username,
        displayName: parsed.data.displayName,
        role: parsed.data.role,
        passwordHash: await hashPassword(parsed.data.password),
      });
      return reply.code(201).send(toPublicUser(user));
    } catch (error) {
      if (error instanceof DuplicateUsernameError) return reply.conflict("That username is taken.");
      throw error;
    }
  });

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

    const { fleetAccess: access, ...changes } = parsed.data;
    const scope = assignment(fleet, changes.role, access);
    if (!scope) return reply.badRequest("Choose a valid role and hotel access.");
    const losesAdmin =
      target.role === "ADMINISTRATOR" &&
      target.active &&
      ((parsed.data.role !== undefined && parsed.data.role !== "ADMINISTRATOR") || parsed.data.active === false);
    if (losesAdmin) {
      const otherAdmins = (await users().list()).filter((u) => u.id !== target.id && u.role === "ADMINISTRATOR" && u.active);
      if (otherAdmins.length === 0) return reply.conflict("At least one active Administrator is required.");
    }
    return toPublicUser(await users().update(target.id, { ...changes, ...scope }));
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

  app.get("/api/audit", manage, async (req) => {
    const limit = Math.min(Math.max(Number((req.query as { limit?: string }).limit) || 200, 1), 1000);
    return users().listAudit(limit);
  });
}
