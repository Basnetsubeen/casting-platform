import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { z } from "zod";
import { readMenu } from "./cam.js";
import { config, tuning, type Config, type Tuning } from "./config.js";
import type { Asked } from "./ctl.js";
import type { Engine } from "./engine.js";
import { PLANS, planned, scan, type Plan, type ScanState } from "./scan.js";
import type { Mux } from "./tables.js";
import type { Tuner } from "./tuners.js";

export type Host = {
  engine: Engine;
  tuners: () => Promise<Tuner[]>;
  version: () => string | null;
  save: (c: Config) => Promise<void>;
  /** Gives the tuner back within a moment once `stopped` says so. */
  look: (tuner: { adapter: number; frontend: number }, t: Tuning, stopped: () => boolean) => Promise<Mux | null>;
  ctl: (socket: string, ...command: string[]) => Promise<Asked>;
};

const scanBody = z.object({
  adapter: z.number().int().min(0).max(63), frontend: z.number().int().min(0).max(7).default(0),
  plan: z.enum(Object.keys(PLANS) as [Plan, ...Plan[]]).optional(), systems: z.array(z.enum(["DVBT", "DVBT2"])).min(1).max(2).default(["DVBT", "DVBT2"]),
  /** Start from this one and follow the frequencies the network lists. */
  from: tuning.optional(),
}).refine((b) => !!b.plan !== !!b.from, "Choose a country list or a starting frequency");
const camBody = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["open", "read", "close"]) }),
  z.object({ action: z.literal("choose"), choice: z.number().int().min(0).max(100) }),
  // Digits and plain letters only: it is handed to the card, and never kept or logged.
  z.object({ action: z.literal("answer"), text: z.string().regex(/^[A-Za-z0-9 ]{0,40}$/) }),
]);

export function buildApp(host: Host) {
  const app = Fastify({ bodyLimit: 2 * 1024 * 1024 });
  void app.register(sensible);
  const { engine } = host;
  let saving = false;
  let search: ScanState | null = null;
  const message = (e: z.ZodError) => e.issues[0]?.message ?? "Check the settings";

  app.get("/status", async () => ({ engine: host.version(), tuners: await host.tuners(), scan: search, ...engine.status() }));
  app.put("/config", async (req, reply) => {
    const parsed = config.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(message(parsed.error));
    const busy = search?.running ? search.tuner : null;
    if (busy && parsed.data.inputs.some((i) => i.enabled && i.source.type === "tuner" && i.source.adapter === busy.adapter && i.source.frontend === busy.frontend)) return reply.conflict("A channel search is using that tuner. Stop it first.");
    // The storage helper uses a single staging file. Never overlap two writes.
    if (saving) return reply.conflict("Another headend change is being saved. Retry shortly.");
    saving = true;
    try {
      await host.save(parsed.data);
      await engine.apply(parsed.data);
      return { config: parsed.data };
    } finally {
      saving = false;
    }
  });
  app.get<{ Params: { id: string } }>("/inputs/:id/history", async (req, reply) => engine.history(req.params.id) ?? reply.notFound());
  app.get("/guide", async () => engine.guide());

  app.post("/scan", async (req, reply) => {
    const parsed = scanBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(message(parsed.error));
    const { adapter, frontend, plan, from, systems } = parsed.data;
    if (search?.running) return reply.conflict("A channel search is already running.");
    const tuner = (await host.tuners()).find((t) => t.adapter === adapter && t.frontend === frontend);
    if (!tuner) return reply.notFound("That tuner isn't connected.");
    // Searching never takes a tuner away from guests who are watching.
    if (engine.config.inputs.some((i) => i.enabled && i.source.type === "tuner" && i.source.adapter === adapter && i.source.frontend === frontend)) return reply.conflict("That tuner is in use. Choose a free one, or switch its input off first.");
    const able = systems.filter((s) => !tuner.systems.length || tuner.systems.includes(s));
    const list = from ? [from] : planned(plan!, able).map((t) => tuning.parse(t));
    if (!list.length) return reply.badRequest("That tuner can't receive this kind of signal.");
    const state: ScanState = { running: true, tuner: { adapter, frontend }, done: 0, total: list.length, found: [], startedAt: new Date().toISOString(), stopped: false };
    search = state;
    void scan(state, list, !!from, (t) => host.look({ adapter, frontend }, t, () => state.stopped)).catch(() => { state.running = false; state.stopped = true; });
    return reply.code(202).send(state);
  });
  app.delete("/scan", async () => {
    if (search) search.stopped = true;
    // Answer once the tuner is free, so it can be used straight away.
    for (let i = 0; search?.running && i < 30; i++) await new Promise((r) => setTimeout(r, 100));
    return { stopping: !!search?.running };
  });

  app.post<{ Params: { id: string } }>("/inputs/:id/cam", async (req, reply) => {
    const parsed = camBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("The card can't take that answer.");
    const socket = engine.camSocket(req.params.id);
    if (!socket) return reply.conflict("Start this input first.");
    const b = parsed.data;
    const sent = b.action === "open" || b.action === "close" ? await host.ctl(socket, "mmi_" + b.action, "0")
      : b.action === "choose" ? await host.ctl(socket, "mmi_send_choice", "0", String(b.choice))
      : b.action === "answer" ? await host.ctl(socket, "mmi_send_text", "0", b.text) : null;
    if (sent && sent.code !== 0) return reply.serviceUnavailable("No card is answering in this tuner's slot.");
    if (b.action === "close") return { kind: "closed" };
    const answer = await host.ctl(socket, "mmi_get", "0");
    return /<ERROR/.test(answer.text) ? { kind: "waiting" } : readMenu(answer);
  });
  return app;
}
