import { credentialVersion } from "../src/auth.js";
import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import type { Role } from "../src/permissions.js";
import { MemoryUserStore, type UserRecord } from "../src/users.js";
import { PmsServiceError, type BillResult, type CheckOutResult, type Stay, type PmsClient, type PmsConfig, type PmsEvent, type PmsStatus } from "../src/pms/client.js";
import { wirePms } from "../src/pms/routes.js";
import type { MemoryPmsStore } from "../src/pms/store.js";

let seq = 0;

/**
 * Fastify with sensible, jwt ("test-secret") and an in-memory user store as `app.users`.
 * `pms` wires the PMS client, store, applier, sync and routes after `register` (which decorates wifi/reconciler).
 */
export async function buildTestApp(
  register: (app: FastifyInstance) => void,
  opts: { pms?: { client: PmsClient; store: MemoryPmsStore; rotatePairing?: (room: string) => Promise<void> } } = {},
) {
  const app = Fastify();
  app.register(sensible);
  app.register(jwt, { secret: "test-secret" });
  const store = new MemoryUserStore();
  app.decorate("users", store);
  register(app);
  if (opts.pms) wirePms(app, { rotatePairing: async () => {}, ...opts.pms });
  await app.ready();

  async function tokenFor(role: Role, opts: { active?: boolean } = {}): Promise<{ token: string; user: UserRecord }> {
    let user = await store.create({ username: `${role.toLowerCase()}-${++seq}`, displayName: role, passwordHash: "scrypt$00$00", role });
    if (opts.active === false) user = await store.update(user.id, { active: false });
    return { token: app.jwt.sign({ sub: user.id, username: user.username, role, version: credentialVersion(user) }), user };
  }

  return { app, store, tokenFor };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** pms-service stand-in: an outbox, what was pushed or tested, and a switch to take it down. */
export class FakePmsClient implements PmsClient {
  outbox: PmsEvent[] = [];
  acked: number[] = [];
  pushed: PmsConfig[] = [];
  tested: PmsConfig[] = [];
  down = false;
  running: PmsStatus["adapter"] = "none";
  resyncResult: "ok" | "conflict" = "ok";
  private up() {
    if (this.down) throw new TypeError("fetch failed");
  }
  async putConfig(c: PmsConfig) {
    this.up();
    this.pushed.push(c);
    this.running = c.adapter;
  }
  async status(): Promise<PmsStatus> {
    this.up();
    return { adapter: this.running, state: "connected", message: null, lastEventAt: null, lastResyncAt: null };
  }
  async events(after: number) {
    this.up();
    return { events: this.outbox.filter((e) => e.seq > after), hw: Math.max(0, ...this.outbox.map((e) => e.seq)) };
  }
  async ack(seq: number) {
    this.up();
    this.acked.push(seq);
  }
  async test(c: PmsConfig) {
    this.up();
    this.tested.push(c);
    return { ok: true, message: "Connected" };
  }
  told: { room: string; code: number; by: string }[] = [];
  async roomStatus(s: { room: string; code: number; by: string }) { this.up(); this.told.push(s); return true; }
  bills: BillResult[] = [];
  leaving: (Stay & { balanceCents: number })[] = [];
  leave: CheckOutResult | Promise<CheckOutResult> = { result: "accepted" };
  async bill(_s: Stay): Promise<BillResult> {
    this.up();
    return this.bills.shift() ?? { result: "unsent" };
  }
  async checkOut(s: Stay & { balanceCents: number }) {
    this.up();
    this.leaving.push(s);
    return this.leave;
  }
  async resync() {
    this.up();
    if (this.resyncResult === "conflict") {
      throw new PmsServiceError(409, "No PMS interface is running");
    }
  }
}

