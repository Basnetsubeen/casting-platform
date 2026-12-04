import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
});
const ohipSchema = z.object({
  gatewayUrl: z.string().url().max(500),
  clientId: z.string().min(1).max(500),
  clientSecret: z.string().min(1).max(500),
  appKey: z.string().min(1).max(500),
  hotelId: z.string().min(1).max(100),
  pollSec: z.number().int().min(5).max(86_400),
});
const configSchema = z.discriminatedUnion("adapter", [
  z.object({ adapter: z.literal("none") }),
  z.object({ adapter: z.literal("fias"), fias: fiasSchema }),
  z.object({ adapter: z.literal("ohip"), ohip: ohipSchema }),
]);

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
    config = c;
    adapter = c.adapter === "none" ? null : makeAdapter(c, (e) => void outbox.push(e));
    adapter?.start();
  };

  if (existsSync(configFile)) {
    const saved = configSchema.safeParse(safeJson(readFileSync(configFile, "utf8")));
    if (saved.success) run(saved.data as PmsConfig);
    else console.error("pms-service: ignoring unreadable saved config");
  }

  // Replies carry only a short fixed message, never the offending body.
  app.setErrorHandler((err, _req, reply) => {
    const code = (err as { statusCode?: number }).statusCode ?? 500;
    return reply.code(code).send({ message: code < 500 ? "Invalid request" : "Internal error" });
  });
  const bad = (reply: { code(n: number): { send(b: unknown): unknown } }, message: string) => reply.code(400).send({ message });

  app.put("/config", async (req, reply) => {
    const parsed = configSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, "Invalid PMS configuration");
    const next = parsed.data as PmsConfig;
    if (JSON.stringify(next) === JSON.stringify(config)) return reply.code(204).send(); // zod fixes key order
    const tmp = configFile + ".tmp";
    writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, configFile);
    await adapter?.stop();
    run(next);
    return reply.code(204).send();
  });

  app.get("/status", async () =>
    adapter
      ? { adapter: config.adapter, ...adapter.status() }
      : { adapter: "none", state: "off", message: null, lastEventAt: null, lastResyncAt: null },
  );

  app.get("/events", async (req, reply) => {
    const q = z.object({ after: z.coerce.number().int().min(0).default(0) }).safeParse(req.query);
    if (!q.success) return bad(reply, "Invalid after");
    return { events: outbox.after(q.data.after) };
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
