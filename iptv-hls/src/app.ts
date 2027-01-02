import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import sensible from "@fastify/sensible";
import Fastify, { type FastifyReply } from "fastify";
import { z } from "zod";
import { parseSource } from "./ffmpeg.js";
import { KINDS, TYPE, WIDTHS, type Pictures } from "./picture.js";
import type { Recorder } from "./recorder.js";
import type { Runner } from "./runner.js";
import { oneSound } from "./sound.js";

/** A piece of the picture with one sound track. The rest of the tracks never leave this service. */
const piece = (file: string, query: unknown) => {
  const sound = (query as { sound?: unknown }).sound, from = createReadStream(file), to = oneSound(typeof sound === "string" ? sound : undefined);
  from.on("error", (error) => to.destroy(error));
  to.on("close", () => from.destroy());
  return from.pipe(to);
};
const ID = /^[\w-]{1,64}$/;
const FILE = /^(index\.m3u8|seg\d{1,9}\.(ts|json))$/;
const page = z.number().int().min(0).max(0xffff);
const subtitle = z.object({ id: z.string().regex(/^[a-z]{3}(-h)?$/), pid: z.number().int().min(1).max(0x1ffe), kind: z.enum(["teletext", "dvb"]), page, extra: page });
/** The subtitles of a piece of the picture. A piece without any says so, because asking for it was right. */
const words = (reply: FastifyReply, file: string | null, picture: string | null) =>
  file ? reply.type("application/json").send(createReadStream(file)) : picture ? { start: 0, tracks: [], units: [] } : reply.notFound();

const station = z.object({
  kind: z.enum(["TV", "RADIO"]),
  sources: z.array(z.object({ url: z.string().refine((s) => parseSource(s) !== null), /** Only play what these addresses send. */ from: z.array(z.ipv4()).max(8).optional(), audioIsAac: z.boolean(), sounds: z.array(z.number().int().min(1).max(0x1ffe)).max(4).optional(), subtitles: z.array(subtitle).max(8).optional(), video: z.enum(["copy", "convert"]).default("copy") })).min(1).max(16),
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

const picture = z.strictObject({ kind: z.enum(KINDS), width: z.coerce.number().refine((n) => (WIDTHS as readonly number[]).includes(n)) });

export function buildApp(runner: Runner, recorder?: Recorder, pictures?: Pictures) {
  const app = Fastify();
  void app.register(sensible);
  // A file goes to disk as it arrives. It is never held in memory.
  app.addContentTypeParser("application/octet-stream", (_req, body, done) => done(null, body));
  app.post("/pictures", async (req, reply) => {
    const q = picture.safeParse(req.query);
    if (!q.success || !pictures || !(req.body instanceof Readable)) { req.raw.resume(); return reply.badRequest("invalid picture"); }
    const made = await pictures.make(req.body, q.data.kind, q.data.width);
    return typeof made === "string" ? reply.code({ busy: 429, big: 413, unreadable: 422 }[made]).send({ message: made }) : reply.type(TYPE[q.data.kind]).send(made);
  });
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
    if (file === "index.m3u8") await runner.waitForPlaylist(id);
    const state = runner.state(id);
    if (!FILE.test(file) || state === "stopped") return reply.notFound();
    runner.touch(id); // any fetch, including a 503 while starting, keeps the channel alive
    if (state === "failed") return reply.code(410).send();
    if (state === "starting") return reply.code(503).header("Retry-After", "1").send();
    if (file === "index.m3u8") {
      const snapshot = runner.playlist(id);
      if (snapshot) return reply.type("application/vnd.apple.mpegurl").header("Cache-Control", "no-cache").send(snapshot);
    }
    if (file.endsWith(".json")) return words(reply, runner.file(id, file), runner.file(id, file.replace(/json$/, "ts")));
    const p = runner.file(id, file);
    if (!p) return reply.notFound();
    return file.endsWith(".m3u8") ? reply.type("application/vnd.apple.mpegurl").send(createReadStream(p)) : reply.type("video/mp2t").send(piece(p, req.query));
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
      const { id, file } = req.params;
      if (file.endsWith(".json")) return words(reply, recorder.file(id, file), recorder.file(id, file.replace(/json$/, "ts")));
      const p = recorder.file(id, file);
      return p ? reply.type("video/mp2t").send(piece(p, req.query)) : reply.notFound();
    });
  }
  return app;
}
