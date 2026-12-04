import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import type { Role } from "../src/permissions.js";
import { MemoryUserStore, type UserRecord } from "../src/users.js";

let seq = 0;

/** Fastify with sensible, jwt ("test-secret") and an in-memory user store as `app.users`. */
export async function buildTestApp(register: (app: FastifyInstance) => void) {
  const app = Fastify();
  app.register(sensible);
  app.register(jwt, { secret: "test-secret" });
  const store = new MemoryUserStore();
  app.decorate("users", store);
  register(app);
  await app.ready();

  async function tokenFor(role: Role, opts: { active?: boolean } = {}): Promise<{ token: string; user: UserRecord }> {
    let user = await store.create({ username: `${role.toLowerCase()}-${++seq}`, displayName: role, passwordHash: "x", role });
    if (opts.active === false) user = await store.update(user.id, { active: false });
    return { token: app.jwt.sign({ sub: user.id, username: user.username, role }), user };
  }

  return { app, store, tokenFor };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
