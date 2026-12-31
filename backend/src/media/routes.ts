import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { rename, rm, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { zodMessage } from "../zod-message.js";
import { NotFound } from "../tv/store.js";
import { checkFile } from "./sniff.js";
import type { MediaStore, Playlist } from "./store.js";
import { syncDirectory, UploadError, type Uploads } from "./uploads.js";
import { mediaUsage } from "./usage.js";

declare module "fastify" {
  interface FastifyInstance {
    media: MediaStore;
    uploads: Uploads;
  }
}

const CHUNK_SIZE = 8 * 1024 ** 2;
// The stored mime picks the extension, so a path never comes from the request or the uploaded name.
const EXT: Record<string, string> = {
  "video/mp4": "mp4", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/aac": "aac",
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf",
};

const startBody = z.object({ name: z.string().min(1).max(200), size: z.number().int() });
const offsetQuery = z.object({ offset: z.string().regex(/^\d{1,16}$/, "Invalid offset").transform(Number) });
const finishBody = z.object({ title: z.string().trim().min(1).max(120).optional() });
const itemPatch = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  posterId: z.string().min(1).nullable().optional(),
  groupOnly: z.boolean().optional(),
});
const itemIds = z.array(z.string().min(1)).max(1000);
const playlistName = z.string().trim().min(1).max(60);
const playlistCreate = z.object({ name: playlistName, kind: z.enum(["VIDEO", "AUDIO"]), itemIds });
const playlistUpdate = z.object({ name: playlistName.optional(), itemIds: itemIds.optional() });

/** One byte range. null: ignore the header (malformed or several ranges) and send the whole file. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    const n = Number(m[2]);
    return n === 0 ? "unsatisfiable" : { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : size - 1;
  if (m[2] && end < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

/** Sends an uploaded file, whole or the part a player asks for. */
export async function sendFile(req: FastifyRequest, reply: FastifyReply, dir: string, item: { id: string; mime: string }, cache: string) {
  const path = join(dir, `${item.id}.${EXT[item.mime]}`);
  const size = await stat(path).then((s) => s.size, () => null);
  if (size === null) throw new NotFound("Not found");
  reply.headers({
    "Content-Type": item.mime,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox",
    "Cache-Control": cache,
  });
  const range = parseRange(req.headers.range, size);
  if (range === "unsatisfiable") return reply.code(416).header("Content-Range", `bytes */${size}`).send();
  const { start, end } = range ?? { start: 0, end: size - 1 };
  if (range) reply.code(206).header("Content-Range", `bytes ${start}-${end}/${size}`);
  return reply.header("Content-Length", end - start + 1).send(createReadStream(path, { start, end }));
}

export function registerMediaRoutes(app: FastifyInstance, opts: { dir: string; castSlides?:()=>Promise<{url:string}[]>; screens?: () => Promise<{ name: string; ids: string[] }[]>; films?: () => Promise<{ title: string; mediaId: string; posterId: string | null }[]> }) {
  // Own plugin scope, so the octet-stream parser and error handler don't reach other routes.
  app.register(async (app) => {
    const { dir } = opts;
    const fileOf = (id: string, mime: string) => join(dir, `${id}.${EXT[mime]}`);
    const id = (req: { params: unknown }) => (req.params as { id: string }).id;
    const usage = async (target: { kind: "item" | "playlist"; id: string }) => {
      const [items, playlists, classes, themes] = await Promise.all([app.media.items(), app.media.playlists(), app.tv.classes(), app.tv.themes()]);
      const lines=mediaUsage(target, { items, playlists, classes, themes });
      if(target.kind==="item" && opts.castSlides && (await opts.castSlides()).some(s=>s.url==="/media/files/"+target.id))
        lines.push("Casting page");
      if (target.kind === "item") for (const s of (await opts.screens?.()) ?? []) if (s.ids.includes(target.id)) lines.push(`Lobby show "${s.name}"`);
      if (target.kind === "item") for (const f of (await opts.films?.()) ?? []) if (f.mediaId === target.id || f.posterId === target.id) lines.push(`Film "${f.title}"`);
      return lines;
    };
    const inUse = (reply: FastifyReply, lines: string[]) => reply.code(409).send({ message: "Still in use: " + lines.join("; "), usedBy: lines });
    const playlistError = async (kind: Playlist["kind"], ids: string[]) => {
      if (new Set(ids).size !== ids.length) return "Each item can be in a playlist only once";
      const items = new Map((await app.media.items()).map((i) => [i.id, i]));
      const fits = ids.every((i) => items.get(i)?.uploaded && items.get(i)?.type === kind);
      if (!fits) return kind === "VIDEO" ? "Only uploaded videos can go in a video playlist" : "Only uploaded music can go in a music playlist";
      const film = (await opts.films?.())?.find((f) => ids.includes(f.mediaId));
      if (film) return `“${film.title}” is a film guests rent, so it can’t be in a free playlist`;
      return null;
    };

    app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof UploadError) return reply.code(error.status).send(error.received === undefined ? { message: error.message } : { message: error.message, received: error.received });
      if (error instanceof NotFound) return reply.code(404).send({ message: "Not found" });
      throw error;
    });

    app.post("/api/library/uploads", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
      const parsed = startBody.safeParse(req.body);
      if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
      const u = await app.uploads.start(parsed.data.name, parsed.data.size);
      return reply.code(201).send({ id: u.id, chunkSize: CHUNK_SIZE });
    });

    app.get("/api/library/uploads", { preHandler: requirePermission("content.manage") }, async () => app.uploads.list());

    app.get("/api/library/uploads/:id", { preHandler: requirePermission("content.manage") }, async (req) => {
      const u = await app.uploads.status(id(req));
      return { received: u.received, size: u.size };
    });

    app.put("/api/library/uploads/:id", {
      preHandler: requirePermission("content.manage"),
      // Also checked before Fastify buffers the 8 MB body, so anonymous clients can't make us read it.
      onRequest: requirePermission("content.manage"),
      bodyLimit: CHUNK_SIZE + 1024,
    }, async (req, reply) => {
      const q = offsetQuery.safeParse(req.query);
      if (!q.success) return reply.badRequest(zodMessage(q.error));
      if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ message: "Send the chunk as application/octet-stream" });
      return { received: await app.uploads.append(id(req), q.data.offset, req.body) };
    });

    app.post("/api/library/uploads/:id/finish", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
      const parsed = finishBody.safeParse(req.body ?? {});
      if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
      const done = await app.uploads.finish(id(req));
      const check = await checkFile(done.path);
      if (!check.ok) {
        await rm(done.path, { force: true });
        return reply.code(400).send({ message: check.message });
      }
      const itemId = randomUUID();
      const path = fileOf(itemId, check.mime);
      await rename(done.path, path);
      const title = parsed.data.title ?? (done.name.replace(/\.[^.]*$/, "").trim() || done.name).slice(0, 120);
      try {
        // Do not commit a library row until its final filename is durable.
        await syncDirectory(dir);
        const item = await app.media.createUploaded({ id: itemId, title, type: check.kind, fileName: done.name, mime: check.mime, bytes: done.size });
        return reply.code(201).send({ item, warnings: check.warnings });
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      }
    });

    app.delete("/api/library/uploads/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
      await app.uploads.cancel(id(req));
      return reply.code(204).send();
    });

    app.get("/api/library", { preHandler: requirePermission("content.manage") }, async () => {
      const [items, playlists, fs] = await Promise.all([app.media.items(), app.media.playlists(), statfs(dir)]);
      const usedBytes = items.reduce((n, i) => n + (i.uploaded ? (i.bytes ?? 0) : 0), 0);
      return { items, playlists, storage: { usedBytes, freeBytes: fs.bavail * fs.bsize } };
    });

    app.patch("/api/library/items/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
      const parsed = itemPatch.safeParse(req.body);
      if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
      const item = await app.media.item(id(req));
      if (!item) throw new NotFound("Not found");
      const { posterId } = parsed.data;
      if (posterId) {
        if (item.type !== "VIDEO") return reply.badRequest("Only videos have a poster");
        const poster = posterId === item.id ? null : await app.media.item(posterId);
        if (!poster?.uploaded || poster.type !== "IMAGE") return reply.badRequest("Pick an uploaded image as the poster");
      }
      return app.media.updateItem(item.id, parsed.data);
    });

    app.delete("/api/library/items/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
      const item = await app.media.item(id(req));
      if (!item) throw new NotFound("Not found");
      const lines = await usage({ kind: "item", id: item.id });
      if (lines.length) return inUse(reply, lines);
      await app.media.removeItem(item.id);
      if (item.uploaded && item.mime && EXT[item.mime]) await rm(fileOf(item.id, item.mime), { force: true });
      return reply.code(204).send();
    });

    app.post("/api/library/playlists", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
      const parsed = playlistCreate.safeParse(req.body);
      if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
      const error = await playlistError(parsed.data.kind, parsed.data.itemIds);
      if (error) return reply.badRequest(error);
      return reply.code(201).send(await app.media.createPlaylist(parsed.data));
    });

    app.put("/api/library/playlists/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
      const parsed = playlistUpdate.safeParse(req.body);
      if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
      const current = (await app.media.playlists()).find((p) => p.id === id(req));
      if (!current) throw new NotFound("Not found");
      const error = parsed.data.itemIds && (await playlistError(current.kind, parsed.data.itemIds));
      if (error) return reply.badRequest(error);
      return app.media.updatePlaylist(current.id, parsed.data);
    });

    app.delete("/api/library/playlists/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
      const current = (await app.media.playlists()).find((p) => p.id === id(req));
      if (!current) throw new NotFound("Not found");
      const lines = await usage({ kind: "playlist", id: current.id });
      if (lines.length) return inUse(reply, lines);
      await app.media.removePlaylist(current.id);
      return reply.code(204).send();
    });

    // Public: room TVs play these. Only active uploaded items, looked up before any path is built.
    app.get("/media/files/:id", async (req, reply) => {
      const item = await app.media.item(id(req));
      if (!item?.isActive || !item.uploaded || !item.mime || !EXT[item.mime]) throw new NotFound("Not found");
      // A film for rent is only served to a TV that has rented it.
      if ((await opts.films?.())?.some((f) => f.mediaId === item.id)) throw new NotFound("Not found");
      return sendFile(req, reply, dir, { id: item.id, mime: item.mime }, "public, max-age=3600");
    });
  });
}
