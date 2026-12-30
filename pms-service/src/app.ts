import { chmodSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { testFias, type FiasConfig } from "./fias/adapter.js";
import { testOhip, type OhipConfig } from "./ohip/adapter.js";
import type { Outbox } from "./outbox.js";
import type { Adapter, Emit } from "./types.js";

const fiasSchema = z.object({
  mode: z.enum(["connect", "listen"]),
  host: z.string().max(255),
  port: z.number().int().min(1).max(65535),
  keepAliveSec: z.number().int().min(1).max(3600),
  charset: z.enum(["utf-8", "windows-1252"]),
  guestBill: z.boolean().optional(),
  roomStatus: z.boolean().optional(),
});
const ohipSchema = z.object({
  gatewayUrl: z.string().url().max(500),
  clientId: z.string().min(1).max(500),
  clientSecret: z.string().min(1).max(500),
  appKey: z.string().min(1).max(500),
  hotelId: z.string().min(1).max(100),
  pollSec: z.number().int().min(5).max(86_400),
  transactionCode: z.string().max(20).optional(),
  cashierId: z.string().max(20).optional(),
});
const configSchema = z.discriminatedUnion("adapter", [
  z.object({ adapter: z.literal("none") }),
  z.object({ adapter: z.literal("fias"), fias: fiasSchema }),
  z.object({ adapter: z.literal("ohip"), ohip: ohipSchema }),
]);

const chargeSchema = z.object({
  number: z.number().int().min(1).max(99_999_999),
  room: z.string().trim().min(1).max(20),
  reservationId: z.string().max(100).nullable(),
  amountCents: z.number().int().min(1).max(1_000_000),
  currency: z.string().regex(/^[A-Z]{3}$/),
  text: z.string().max(40),
});

const staySchema = z.object({ room: z.string().trim().min(1).max(20), reservationId: z.string().min(1).max(100) });
const leaveSchema = staySchema.extend({ balanceCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000) });

export type PmsConfig = { adapter: "none" } | { adapter: "fias"; fias: FiasConfig } | { adapter: "ohip"; ohip: OhipConfig };
type TestResult = { ok: boolean; message: string };
export type Tester = (cfg: Exclude<PmsConfig, { adapter: "none" }>) => Promise<TestResult>;

const defaultTester: Tester = (cfg) =>
  cfg.adapter === "ohip" ? testOhip(cfg.ohip) : testFias(cfg.fias, cfg.fias.mode === "listen" ? 30_000 : 10_000);

export function buildApp(opts: {
  outbox: Outbox;
  makeAdapter: (config: PmsConfig, emit: Emit) => Adapter;
  stateDir: string;
  tester?: Tester;
}): FastifyInstance {
  const { outbox, makeAdapter, stateDir } = opts;
  const tester = opts.tester ?? defaultTester;
  const configFile = path.join(stateDir, "config.json");
  const app = Fastify({ logger: false }); // never log: bodies hold the OHIP client secret

  let config: PmsConfig = { adapter: "none" };
  let adapter: Adapter | null = null;
  const run = (c: PmsConfig) => {
    const a = c.adapter === "none" ? null : makeAdapter(c, (e) => void outbox.push(e));
    try {
      a?.start(); // if this throws, nothing is recorded as running
    } catch (e) {
      void a?.stop().catch(() => undefined); // half-started: release sockets and timers
      throw e;
    }
    config = c;
    adapter = a;
  };
  const persist = (c: PmsConfig) => {
    const tmp = configFile + ".tmp";
    const fd = openSync(tmp, "w", 0o600);
    try { writeSync(fd, JSON.stringify(c)); fsyncSync(fd); } finally { closeSync(fd); }
    chmodSync(tmp, 0o600);
    renameSync(tmp, configFile);
  };

  try {
    if (existsSync(configFile)) run(configSchema.parse(safeJson(readFileSync(configFile, "utf8"))) as PmsConfig);
  } catch {
    console.error("pms-service: ignoring unreadable saved config");
  }

  // One PUT at a time: compare, stop, start and persist must not interleave.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const r = chain.then(fn);
    chain = r.catch(() => undefined);
    return r;
  };

  // Replies carry only a short fixed message, never the offending body.
  app.setErrorHandler((err, _req, reply) => {
    const code = (err as { statusCode?: number }).statusCode ?? 500;
    return reply.code(code).send({ message: code < 500 ? "Invalid request" : "Internal error" });
  });
  const bad = (reply: { code(n: number): { send(b: unknown): unknown } }, message: string) => reply.code(400).send({ message });

  app.put("/config", (req, reply) => {
    const parsed = configSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, "Invalid PMS configuration");
    const next = parsed.data as PmsConfig;
    return serial(async () => {
      if (JSON.stringify(next) === JSON.stringify(config)) return reply.code(204).send(); // zod fixes key order
      await adapter?.stop().catch(() => console.error("pms-service: stopping the old adapter failed"));
      adapter = null;
      config = { adapter: "none" };
      try {
        run(next);
        persist(next);
      } catch {
        await (adapter as Adapter | null)?.stop().catch(() => undefined); // set only if persist failed
        adapter = null;
        config = { adapter: "none" };
        try { persist(config); } catch { console.error("pms-service: could not persist the stopped state"); } // disk must match memory
        return reply.code(500).send({ message: "Could not start the PMS interface" });
      }
      return reply.code(204).send();
    });
  });

  app.get("/status", async () =>
    adapter
      ? { adapter: config.adapter, ...adapter.status() }
      : { adapter: "none", state: "off", message: null, lastEventAt: null, lastResyncAt: null },
  );

  app.get("/events", async (req, reply) => {
    const q = z.object({ after: z.coerce.number().int().min(0).default(0) }).safeParse(req.query);
    if (!q.success) return bad(reply, "Invalid after");
    return { events: outbox.after(q.data.after), hw: outbox.hw };
  });

  app.post("/ack", async (req, reply) => {
    const b = z.object({ seq: z.number().int().min(0) }).safeParse(req.body);
    if (!b.success) return bad(reply, "Invalid seq");
    await outbox.ack(b.data.seq);
    return reply.code(204).send();
  });

  app.post("/test", async (req, reply) => {
    const parsed = configSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, "Invalid PMS configuration");
    const cfg = parsed.data as PmsConfig;
    if (cfg.adapter === "none") return bad(reply, "Choose a PMS interface to test");
    // The running listener already owns the port: report its state instead of binding again.
    if (cfg.adapter === "fias" && cfg.fias.mode === "listen" && adapter && config.adapter === "fias" && config.fias.mode === "listen" && config.fias.port === cfg.fias.port) {
      const connected = adapter.status().state === "connected";
      return { ok: connected, message: connected ? "IFC is connected" : `Waiting for IFC on port ${cfg.fias.port}` };
    }
    return tester(cfg);
  });

  app.post("/charge", async (req, reply) => {
    const parsed = chargeSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, "Invalid charge");
    if (!adapter) return { result: "unsent", message: "No PMS interface is running" };
    return adapter.charge(parsed.data);
  });

  app.post("/bill", async (req, reply) => {
    const parsed = staySchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, "Invalid stay");
    return adapter ? adapter.bill(parsed.data) : { result: "unsent", message: "No PMS interface is running" };
  });

  app.post("/check-out", async (req, reply) => {
    const parsed = leaveSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, "Invalid check-out");
    return adapter ? adapter.checkOut(parsed.data) : { result: "unsent", message: "No PMS interface is running" };
  });

  app.post("/room-status", async (req, reply) => {
    const parsed = z.object({ room: z.string().trim().min(1).max(20), code: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]), by: z.string().max(20) }).safeParse(req.body);
    if (!parsed.success) return bad(reply, "Invalid room status");
    return { sent: (await adapter?.roomStatus(parsed.data)) ?? false };
  });

  app.post("/resync", async (_req, reply) => {
    if (!adapter) return reply.code(409).send({ message: "No PMS interface is running" });
    adapter.resync();
    return reply.code(202).send();
  });

  app.addHook("onClose", async () => {
    await adapter?.stop();
  });
  return app;
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}
