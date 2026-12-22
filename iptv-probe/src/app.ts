import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { z } from "zod";
import { parseSource, type Prober } from "./probe.js";

const body = z.object({
  interfaceName: z.string().min(1).max(64).nullable(),
  sources: z.array(z.string().refine((s) => parseSource(s) !== null)).max(2000),
});

export function buildApp(prober: Prober) {
  const app = Fastify();
  void app.register(sensible);
  app.put("/targets", async (req, reply) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("invalid targets");
    prober.setTargets(parsed.data);
    return reply.code(204).send();
  });
  app.post("/recheck", async (req, reply) => {
    const sources = body.shape.sources.max(128).safeParse(req.body);
    if (!sources.success) return reply.badRequest("invalid sources");
    prober.recheck(sources.data);
    return reply.code(204).send();
  });
  app.post("/focus", async (req, reply) => {
    const sources = body.shape.sources.max(128).safeParse(req.body);
    if (!sources.success) return reply.badRequest("invalid sources");
    return { results: prober.focus(sources.data), ...prober.info() };
  });
  app.get("/results", async () => ({ results: prober.results(), ...prober.info() }));
  return app;
}
