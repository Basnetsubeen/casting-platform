import sensible from "@fastify/sensible";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { BadCertificate } from "./tls/x509.js";
import { Invalid, NotFound, TOLD, type Inspector } from "./inspector.js";

const mac = z.string().transform((m) => m.toLowerCase()).refine((m) => /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(m), "Invalid device address");
const isolation = z.strictObject({ ip: z.union([z.ipv4(), z.ipv6()]).optional(), mac: mac.optional(), /** Null: until staff let it back in. */ minutes: z.number().int().min(5).max(10_080).nullable(),
  /** Set by an automation, which leaves the decision to a person. */ automation: z.string().trim().min(1).max(120).optional() })
  .refine((b) => b.ip || b.mac, "Choose a device");

/** Control API on the root-only Unix socket; the backend is the only client. */
export function buildApp(inspector: Inspector): FastifyInstance {
  const app = Fastify({ logger: false });
  app.register(sensible);
  app.setErrorHandler((error, _req, reply) =>
    error instanceof NotFound ? reply.notFound(error.message) : error instanceof Invalid || error instanceof BadCertificate ? reply.badRequest(error.message) : reply.send(error));

  // The watchdog restarts this service from /health. The engine's own state is in /status.
  app.get("/health", async () => ({ ok: true }));
  const status = async () => {
    const { pem, ...certificate } = (await inspector.opener.certificate()) ?? { pem: null };
    return { ...inspector.status(), certificateAsked: await inspector.opener.asked(), certificate: pem ? certificate : null };
  };
  app.get("/status", status);
  // The certificate only. Its key never leaves this service.
  app.get("/certificate", async (_req, reply) => {
    const found = await inspector.opener.certificate();
    return found ? { pem: found.pem } : reply.notFound("Turn on SSL inspection first.");
  });
  app.post("/certificate", async () => { await inspector.newCertificate(); return status(); });
  // For the hotel's own certificate server. The key it belongs to never leaves this service either.
  app.post("/certificate/request", async () => ({ csr: await inspector.requestCertificate(), ...(await status()) }));
  app.put("/certificate", async (req) => {
    const body = z.strictObject({ pem: z.string().min(1).max(100_000) }).safeParse(req.body);
    if (!body.success) throw new Invalid("Choose a certificate file.");
    await inspector.installCertificate(body.data.pem);
    return status();
  });
  app.get("/events", async () => inspector.events());
  app.get("/incidents", async () => inspector.incidents());
  const caseChange = z.strictObject({ closed: z.boolean(), note: z.string().trim().max(500).default(""), by: z.string().trim().max(120) });
  app.put("/incidents/:id", async (req) => {
    const body = caseChange.safeParse(req.body);
    if (!body.success) throw new Invalid(body.error.issues[0].message);
    await inspector.setCase((req.params as { id: string }).id, body.data);
    return inspector.incidents();
  });
  app.delete("/held/:name", async (req) => { await inspector.letGo((req.params as { name: string }).name); return status(); });
  app.get("/programs", async () => inspector.programs());
  app.put("/programs/:sha256", async (req) => {
    const b = z.strictObject({ decision: z.enum(["ok", "block"]).nullable(), by: z.string().trim().min(1).max(120) }).safeParse(req.body), { sha256 } = req.params as { sha256: string };
    if (!b.success || !/^[0-9a-f]{64}$/.test(sha256)) throw new Invalid("Choose a program and what to do with it.");
    await inspector.decideProgram(sha256, b.data.decision, b.data.by);
    return inspector.programs();
  });
  app.get("/habits", async () => inspector.habitsOf());
  app.delete("/habits/:mac", async (req) => { await inspector.forgetHabits((req.params as { mac: string }).mac.toLowerCase()); return { ok: true }; });
  app.get("/traffic", async () => inspector.traffic());
  app.get("/traffic/hours", async (req) => inspector.trafficHours(Number((req.query as { after?: string }).after) || 0));
  const search = z.object({ q: z.string().max(100).optional(), category: z.string().max(20).optional(), action: z.enum(["off", "watch", "block", "changed"]).optional(), page: z.coerce.number().int().min(0).max(2000).optional() });
  app.get("/signatures", async (req) => {
    const find = search.safeParse(req.query);
    if (!find.success) throw new Invalid("Invalid search");
    return inspector.signatures(find.data);
  });
  app.put("/policy", async (req) => { await inspector.setPolicy(req.body); return status(); });
  app.put("/standard", async (req) => { await inspector.setStandard(req.body);
    const result = inspector.status();
    return { ok: true, firewallVersion: 1, applied: !result.applying && !result.error }; });
  app.post("/rules/update", async (_req, reply) => { void inspector.updateRules(); return reply.code(202).send({ ok: true }); });
  app.post("/isolate", async (req) => {
    const body = isolation.safeParse(req.body);
    if (!body.success) throw new Invalid(body.error.issues[0].message);
    await inspector.isolate(body.data, body.data.minutes, body.data.automation);
    return status();
  });
  app.delete("/isolate/:mac", async (req) => {
    const parsed = mac.safeParse((req.params as { mac: string }).mac);
    if (!parsed.success) throw new Invalid("Invalid device address");
    await inspector.release(parsed.data);
    return status();
  });
  const reading = <T,>(schema: z.ZodType<T>, input: unknown): T => { const r = schema.safeParse(input); if (!r.success) throw new Invalid(r.error.issues[0].message); return r.data; };
  const who = { by: z.string().trim().min(1).max(120), note: z.string().trim().max(500).default("") }, device = (req: { params: unknown }) => reading(mac, (req.params as { mac: string }).mac);
  app.post("/holds/:mac", async (req) => {
    const b = reading(z.strictObject({ decision: z.enum(["release", "trust", "keep"]), ...who }), req.body);
    await inspector.decide(device(req), b.decision, b.by, b.note);
    return status();
  });
  app.post("/waiting/:mac", async (req) => {
    const b = reading(z.strictObject({ id:z.uuid(), decision:z.enum(["admit","temporary","refuse"]), ...who }), req.body);
    await inspector.answer(device(req), b.id, b.decision, b.by, b.note);
    return status();
  });
  app.get("/approvals", async req => {
    const q = reading(z.strictObject({ q:z.string().trim().max(120).default(""), offset:z.coerce.number().int().min(0).max(20000).default(0) }),req.query);
    return inspector.approvals(q.q,q.offset);
  });
  app.post("/approvals/:id/revoke", async req => {
    const { by } = reading(z.strictObject({by:who.by}),req.body);
    await inspector.revoke(reading(z.uuid(),(req.params as {id:string}).id),by);
    return {ok:true};
  });
  app.delete("/banned/:ip", async (req) => { await inspector.unban((req.params as { ip: string }).ip); return status(); });
  app.post("/told", async (req) => { const b = reading(z.strictObject({ ip: z.ipv4(), kind: z.enum(Object.keys(TOLD) as [keyof typeof TOLD]) }), req.body); return inspector.told(b.ip, b.kind); });
  return app;
}
