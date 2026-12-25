import { createReadStream } from "node:fs";
import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { z } from "zod";
import { parseSource } from "./ffmpeg.js";
import type { Recorder } from "./recorder.js";
import type { Runner } from "./runner.js";

const ID = /^[\w-]{1,64}$/;
const FILE = /^(index\.m3u8|seg\d{1,9}\.ts)$/;

const station = z.object({
  kind: z.enum(["TV", "RADIO"]),
  sources: z.array(z.object({ url: z.string().refine((s) => parseSource(s) !== null), /** Only play what these addresses send. */ from: z.array(z.ipv4()).max(8).optional(), audioIsAac: z.boolean(), video: z.enum(["copy", "convert"]).default("copy") })).min(1).max(16),
  interfaceName: z.string().min(1).max(64).nullable(),
});
const body = station.extend({
  maxChannels: z.number().int().min(1).max(64),
  // Optional so an older backend that doesn't send it still works.
  maxConversions: z.union([z.literal("auto"), z.number().int().min(0).max(32)]).default("auto"),
  rewindMinutes: z.number().int().min(0).max(30).default(0),
});

const recording = z.object({ hours: z.number().int().min(0).max(168), maxGb: z.number().int().min(1).max(20_000), maxChannels: z.number().int().min(1).max(64),
  channels: z.array(station.extend({ id: z.string().regex(ID) })).max(64) }).strict();

export function buildApp(runner: Runner, recorder?: Recorder) {
  const app = Fastify();
  void app.register(sensible);
  app.addHook("preHandler", async (req, reply) => {
    const id = (req.params as { id?: string }).id;
    if (id !== undefined && !ID.test(id)) return reply.badRequest("invalid id");
  });
  app.put<{ Params: { id: string } }>("/channels/:id", async (req, reply) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("invalid channel");
    const { maxChannels, maxConversions, rewindMinutes, ...start } = parsed.data;
    runner.setMax(maxChannels);
    runner.setMaxConversions(maxConversions);
    runner.setRewind(rewindMinutes);
    return { result: runner.start(req.params.id, start) };
  });
  const source = z.string().refine(s => parseSource(s) !== null);
  app.post<{ Params: { id: string } }>("/channels/:id/prefer", async (req, reply) => {
    const input = z.object({ from: source, to: source }).strict().safeParse(req.body);
    if (!input.success) return reply.badRequest("invalid preference");
    return { accepted: runner.prefer(req.params.id, input.data.from, input.data.to) };
  });
  app.get<{ Params: { id: string; file: string } }>("/channels/:id/:file", async (req, reply) => {
    const { id, file } = req.params;
    const state = runner.state(id);
    if (!FILE.test(file) || state === "stopped") return reply.notFound();
    runner.touch(id); // any fetch, including a 503 while starting, keeps the channel alive
    if (state === "failed") return reply.code(410).send();
    if (state === "starting") return reply.code(503).header("Retry-After", "1").send();
    if (file === "index.m3u8") {
      const snapshot = runner.playlist(id);
      if (snapshot) return reply.type("application/vnd.apple.mpegurl").header("Cache-Control", "no-cache").send(snapshot);
    }
    const p = runner.file(id, file);
    if (!p) return reply.notFound();
    return reply.type(file.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp2t").send(createReadStream(p));
  });
  app.delete<{ Params: { id: string } }>("/channels/:id", async (req, reply) => {
    await runner.leave(req.params.id);
    return reply.code(204).send();
  });
  app.get("/status", async () => runner.status());
  if (recorder) {
    // Sent again and again by the backend, so a channel that failed gets another try.
    app.put("/recording", async (req, reply) => {
      const parsed = recording.safeParse(req.body);
      if (!parsed.success) return reply.badRequest("invalid recording");
      const { hours, maxGb, maxChannels, channels } = parsed.data;
      runner.setMax(maxChannels);
      recorder.configure(hours, maxGb * 1024 ** 3, channels.map((c) => c.id));
      const results = hours ? channels.map(({ id, ...start }) => ({ id, result: runner.start(id, start) })) : [];
      return { ...recorder.status(), results };
    });
    const time = z.coerce.number().int().min(1e12).max(1e13);
    app.get<{ Params: { id: string } }>("/channels/:id/past", async (req, reply) => {
      const q = z.object({ from: time, to: time }).safeParse(req.query);
      if (!q.success || q.data.to <= q.data.from || q.data.to - q.data.from > 6 * 3_600_000) return reply.badRequest("invalid time");
      const text = recorder.playlist(req.params.id, q.data.from, q.data.to);
      return text ? reply.type("application/vnd.apple.mpegurl").header("Cache-Control", "no-cache").send(text) : reply.notFound();
    });
    app.get<{ Params: { id: string; file: string } }>("/channels/:id/past/:file", async (req, reply) => {
      const p = recorder.file(req.params.id, req.params.file);
      return p ? reply.type("video/mp2t").send(createReadStream(p)) : reply.notFound();
    });
  }
  return app;
}
