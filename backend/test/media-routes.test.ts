import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildTestApp, bearer } from "./helpers.js";
import { registerAudit } from "../src/audit.js";
import { registerMediaRoutes } from "../src/media/routes.js";
import { MemoryMediaStore } from "../src/media/store.js";
import { Uploads } from "../src/media/uploads.js";
import { UNSUPPORTED } from "../src/media/sniff.js";
import { MemoryTvStore } from "../src/tv/store.js";
import type { ClassJson } from "../src/tv/schema.js";

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const box = (type: string, ...kids: Buffer[]) => { const body = Buffer.concat(kids); return Buffer.concat([u32(8 + body.length), Buffer.from(type, "latin1"), body]); };
const tkhd = Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.alloc(8), u32(1), u32(0), Buffer.alloc(4), Buffer.alloc(52), u32(1280 * 65536), u32(720 * 65536)]);
const trak = (handler: string, entry: string) => box("trak", box("tkhd", tkhd), box("mdia", box("hdlr", Buffer.concat([u32(0), u32(0), Buffer.from(handler, "latin1"), Buffer.alloc(13)])), box("minf", box("stbl", box("stsd", Buffer.concat([u32(0), u32(1), box(entry, Buffer.alloc(8))]))))));
const ftyp = box("ftyp", Buffer.from("isom", "latin1"), u32(0), Buffer.from("isomavc1", "latin1"));
const mdat = Buffer.from(box("mdat", Buffer.from(Array.from({ length: 2000 }, (_, i) => i % 251))));
const VIDEO = Buffer.concat([ftyp, box("moov", trak("vide", "avc1")), mdat]);
const AUDIO = Buffer.concat([ftyp, box("moov", trak("soun", "mp4a")), mdat]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "media-routes-"));
  dirs.push(dir);
  const media = new MemoryMediaStore();
  const tv = new MemoryTvStore();
  const uploads = new Uploads(dir, { freeBytes: async () => 100 * 1024 ** 3 });
  const { app, tokenFor } = await buildTestApp((a) => {
    a.decorate("media", media);
    a.decorate("uploads", uploads);
    a.decorate("tv", tv);
    registerAudit(a);
    registerMediaRoutes(a, { dir });
  });
  const h = bearer((await tokenFor("CONTENT_EDITOR")).token);
  const put = (id: string, offset: number, body: Buffer) =>
    app.inject({ method: "PUT", url: `/api/library/uploads/${id}?offset=${offset}`, headers: { ...h, "content-type": "application/octet-stream" }, payload: body });
  async function upload(bytes: Buffer, name: string, title?: string) {
    const start = await app.inject({ method: "POST", url: "/api/library/uploads", headers: h, payload: { name, size: bytes.length } });
    expect(start.statusCode).toBe(201);
    const id = start.json().id;
    expect((await put(id, 0, bytes)).json()).toEqual({ received: bytes.length });
    return app.inject({ method: "POST", url: `/api/library/uploads/${id}/finish`, headers: h, payload: title ? { title } : {} });
  }
  return { app, h, dir, media, tv, put, upload, tokenFor, uploads };
}

describe("library routes", () => {
  it("upload a video end to end", async () => {
    const { app, h, dir, put } = await setup();
    const start = await app.inject({ method: "POST", url: "/api/library/uploads", headers: h, payload: { name: "Lobby tour.mp4", size: VIDEO.length } });
    expect(start.statusCode).toBe(201);
    expect(start.json()).toEqual({ id: expect.any(String), chunkSize: 8388608 });
    const id = start.json().id;
    const half = 100;
    expect((await put(id, 0, VIDEO.subarray(0, half))).json()).toEqual({ received: half });
    expect((await app.inject({ method: "GET", url: `/api/library/uploads/${id}`, headers: h })).json()).toEqual({ received: half, size: VIDEO.length });
    expect((await app.inject({ method: "GET", url: "/api/library/uploads", headers: h })).json()).toHaveLength(1);
    expect((await put(id, half, VIDEO.subarray(half))).json()).toEqual({ received: VIDEO.length });
    const fin = await app.inject({ method: "POST", url: `/api/library/uploads/${id}/finish`, headers: h, payload: {} });
    expect(fin.statusCode).toBe(201);
    const { item, warnings } = fin.json();
    expect(warnings).toEqual([]);
    expect(item).toMatchObject({ type: "VIDEO", title: "Lobby tour", mime: "video/mp4", bytes: VIDEO.length, uploaded: true, fileName: "Lobby tour.mp4" });
    expect(existsSync(join(dir, `${item.id}.mp4`))).toBe(true);
    expect(await readdir(join(dir, ".uploads"))).toEqual([]);
    const lib = (await app.inject({ method: "GET", url: "/api/library", headers: h })).json();
    expect(lib.items).toHaveLength(1);
    expect(lib.playlists).toEqual([]);
    expect(lib.storage.usedBytes).toBe(VIDEO.length);
    expect(lib.storage.freeBytes).toBeGreaterThan(0);
  });

  it("refused file is removed", async () => {
    const { upload, dir } = await setup();
    const res = await upload(Buffer.from("<html><script>alert(1)</script></html>"), "x.mp4");
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe(UNSUPPORTED);
    expect((await readdir(dir)).filter((f) => f !== ".uploads")).toEqual([]);
    expect(await readdir(join(dir, ".uploads"))).toEqual([]);
  });

  it("stale chunk", async () => {
    const { app, h, put } = await setup();
    const id = (await app.inject({ method: "POST", url: "/api/library/uploads", headers: h, payload: { name: "a.mp4", size: VIDEO.length } })).json().id;
    await put(id, 0, VIDEO.subarray(0, 50));
    const res = await put(id, 0, VIDEO.subarray(0, 50));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ received: 50 });
    expect((await app.inject({ method: "DELETE", url: `/api/library/uploads/${id}`, headers: h })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/api/library/uploads/${id}`, headers: h })).statusCode).toBe(404);
  });

  it("does not change body parsing for other routes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "media-routes-"));
    dirs.push(dir);
    const { app } = await buildTestApp((a) => {
      a.decorate("media", new MemoryMediaStore());
      a.decorate("uploads", new Uploads(dir));
      a.decorate("tv", new MemoryTvStore());
      registerMediaRoutes(a, { dir });
      a.post("/other", async () => ({ ok: true }));
    });
    const res = await app.inject({ method: "POST", url: "/other", headers: { "content-type": "application/octet-stream" }, payload: Buffer.from("x") });
    expect(res.statusCode).toBe(415);
  });

  describe("file serving", () => {
    async function served() {
      const s = await setup();
      const item = (await s.upload(VIDEO, "v.mp4")).json().item;
      return { ...s, url: `/media/files/${item.id}`, item, size: VIDEO.length };
    }

    it("range", async () => {
      const { app, url, size } = await served();
      const full = await app.inject({ method: "GET", url });
      expect(full.statusCode).toBe(200);
      expect(full.rawPayload.equals(VIDEO)).toBe(true);
      expect(full.headers["accept-ranges"]).toBe("bytes");

      const first = await app.inject({ method: "GET", url, headers: { range: "bytes=0-9" } });
      expect(first.statusCode).toBe(206);
      expect(first.rawPayload.equals(VIDEO.subarray(0, 10))).toBe(true);
      expect(first.headers["content-range"]).toBe(`bytes 0-9/${size}`);

      const tail = await app.inject({ method: "GET", url, headers: { range: "bytes=-500" } });
      expect(tail.statusCode).toBe(206);
      expect(tail.rawPayload.equals(VIDEO.subarray(size - 500))).toBe(true);
      expect(tail.headers["content-range"]).toBe(`bytes ${size - 500}-${size - 1}/${size}`);

      const open = await app.inject({ method: "GET", url, headers: { range: "bytes=100-" } });
      expect(open.statusCode).toBe(206);
      expect(open.rawPayload.equals(VIDEO.subarray(100))).toBe(true);

      const past = await app.inject({ method: "GET", url, headers: { range: `bytes=${size}-` } });
      expect(past.statusCode).toBe(416);
      expect(past.headers["content-range"]).toBe(`bytes */${size}`);
    });

    it("ignores a malformed or multi-part range", async () => {
      const { app, url } = await served();
      for (const range of ["bytes=0-1,5-9", "items=0-9", "bytes=9-0", "bytes=-", "bytes=abc"]) {
        const res = await app.inject({ method: "GET", url, headers: { range } });
        expect(res.statusCode, range).toBe(200);
        expect(res.rawPayload.equals(VIDEO), range).toBe(true);
      }
    });

    it("headers", async () => {
      const { app, url } = await served();
      const res = await app.inject({ method: "GET", url });
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-security-policy"]).toBe("sandbox");
      expect(res.headers["content-type"]).toBe("video/mp4");
      expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    });

    it("inactive or link item not served", async () => {
      const { app, url, media, item } = await served();
      await media.updateItem(item.id, { isActive: false } as never);
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
      await media.updateItem(item.id, { isActive: true, uploaded: false } as never);
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
      expect((await app.inject({ method: "GET", url: "/media/files/..%2F..%2Fetc%2Fpasswd" })).statusCode).toBe(404);
    });
  });

  it("delete in use", async () => {
    const { app, h, upload, tv, dir } = await setup();
    const video = (await upload(VIDEO, "v.mp4")).json().item;
    const pl = await app.inject({ method: "POST", url: "/api/library/playlists", headers: h, payload: { name: "Welcome", kind: "VIDEO", itemIds: [video.id] } });
    expect(pl.statusCode).toBe(201);
    const playlist = pl.json();
    const cls: ClassJson = { themeId: "t", showWelcome: true, showClock: true, showWeather: true, showAnnouncements: false, tiles: [{ id: "v", type: "videos", label: "Films", icon: "film", items: [playlist.id] }] };
    await tv.createClass("Suite", cls);

    const res = await app.inject({ method: "DELETE", url: `/api/library/playlists/${playlist.id}`, headers: h });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ message: 'Still in use: Tile "Films" in class "Suite"', usedBy: ['Tile "Films" in class "Suite"'] });

    const item = await app.inject({ method: "DELETE", url: `/api/library/items/${video.id}`, headers: h });
    expect(item.statusCode).toBe(409);
    expect(item.json().usedBy).toEqual(['Playlist "Welcome"']);

    const emptied = await app.inject({ method: "PUT", url: `/api/library/playlists/${playlist.id}`, headers: h, payload: { itemIds: [] } });
    expect(emptied.json()).toMatchObject({ name: "Welcome", itemIds: [] });
    expect((await app.inject({ method: "DELETE", url: `/api/library/items/${video.id}`, headers: h })).statusCode).toBe(204);
    expect(existsSync(join(dir, `${video.id}.mp4`))).toBe(false);
    expect((await app.inject({ method: "DELETE", url: `/api/library/items/${video.id}`, headers: h })).statusCode).toBe(404);
  });

  it("deletes an item whose file is already gone", async () => {
    const { app, h, upload, dir } = await setup();
    const img = (await upload(PNG, "p.png")).json().item;
    await rm(join(dir, `${img.id}.png`));
    expect((await app.inject({ method: "DELETE", url: `/api/library/items/${img.id}`, headers: h })).statusCode).toBe(204);
  });

  it("playlist rejects duplicates and wrong kind", async () => {
    const { app, h, upload } = await setup();
    const video = (await upload(VIDEO, "v.mp4")).json().item;
    const song = (await upload(AUDIO, "s.m4a")).json().item;
    const post = (payload: object) => app.inject({ method: "POST", url: "/api/library/playlists", headers: h, payload });
    const dup = await post({ name: "A", kind: "VIDEO", itemIds: [video.id, video.id] });
    expect(dup.statusCode).toBe(400);
    expect(dup.json().message).toBe("Each item can be in a playlist only once");
    expect((await post({ name: "A", kind: "VIDEO", itemIds: [song.id] })).json().message).toBe("Only uploaded videos can go in a video playlist");
    expect((await post({ name: "A", kind: "AUDIO", itemIds: [video.id] })).json().message).toBe("Only uploaded music can go in a music playlist");
    expect((await post({ name: "A", kind: "AUDIO", itemIds: ["nope"] })).statusCode).toBe(400);
    const ok = await post({ name: "Jazz", kind: "AUDIO", itemIds: [song.id] });
    expect(ok.statusCode).toBe(201);
    const put = await app.inject({ method: "PUT", url: `/api/library/playlists/${ok.json().id}`, headers: h, payload: { itemIds: [video.id] } });
    expect(put.statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/library/playlists/nope", headers: h, payload: { name: "x" } })).statusCode).toBe(404);
  });

  it("poster must be an uploaded image", async () => {
    const { app, h, upload } = await setup();
    const video = (await upload(VIDEO, "v.mp4")).json().item;
    const img = (await upload(PNG, "p.png", "Poster")).json().item;
    expect(img.title).toBe("Poster");
    const patch = (payload: object) => app.inject({ method: "PATCH", url: `/api/library/items/${video.id}`, headers: h, payload });
    const bad = await patch({ posterId: video.id });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toBe("Pick an uploaded image as the poster");
    expect((await patch({ posterId: "nope" })).json().message).toBe("Pick an uploaded image as the poster");
    expect((await patch({ posterId: img.id, title: "Lobby" })).json()).toMatchObject({ posterId: img.id, title: "Lobby" });
    expect((await patch({ posterId: null })).json().posterId).toBeNull();
    expect((await app.inject({ method: "PATCH", url: "/api/library/items/nope", headers: h, payload: { title: "x" } })).statusCode).toBe(404);
    const self = await patch({ posterId: video.id });
    expect(self.json().message).toBe("Pick an uploaded image as the poster");
    const onImage = await app.inject({ method: "PATCH", url: `/api/library/items/${img.id}`, headers: h, payload: { posterId: img.id } });
    expect(onImage.statusCode).toBe(400);
    expect(onImage.json().message).toBe("Only videos have a poster");
    const other = (await upload(PNG, "q.png")).json().item;
    const onOther = await app.inject({ method: "PATCH", url: `/api/library/items/${other.id}`, headers: h, payload: { posterId: img.id } });
    expect(onOther.json().message).toBe("Only videos have a poster");
  });

  it("staff routes need content.manage", async () => {
    const { app, tokenFor } = await setup();
    const h = bearer((await tokenFor("VIEWER")).token);
    const routes: [string, string][] = [
      ["POST", "/api/library/uploads"], ["GET", "/api/library/uploads"], ["GET", "/api/library/uploads/x"], ["PUT", "/api/library/uploads/x?offset=0"],
      ["POST", "/api/library/uploads/x/finish"], ["DELETE", "/api/library/uploads/x"], ["GET", "/api/library"], ["PATCH", "/api/library/items/x"],
      ["DELETE", "/api/library/items/x"], ["POST", "/api/library/playlists"], ["PUT", "/api/library/playlists/x"], ["DELETE", "/api/library/playlists/x"],
    ];
    for (const [method, url] of routes) {
      const res = await app.inject({ method: method as "GET", url, headers: h});
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    expect((await app.inject({ method: "GET", url: "/api/library" })).statusCode).toBe(401);
  });

  it("rejects an anonymous chunk before the body is read or the handler runs", async () => {
    const { app, uploads } = await setup();
    const append = vi.spyOn(uploads, "append");
    // Larger than the chunk body limit: a 413 would mean Fastify read the body before the guard ran.
    const res = await app.inject({ method: "PUT", url: "/api/library/uploads/x?offset=0", headers: { "content-type": "application/octet-stream" }, payload: Buffer.alloc(8 * 1024 ** 2 + 2048) });
    expect(res.statusCode).toBe(401);
    expect(append).not.toHaveBeenCalled();
  });

  it("audits start and finish but not every chunk", async () => {
    const { app, upload } = await setup();
    const done = await upload(VIDEO, "a.mp4");
    expect(done.statusCode).toBe(201);
    const routes = (await app.users.listAudit(50)).map((r) => `${r.method} ${r.route}`);
    expect(routes).toContain("POST /api/library/uploads");
    expect(routes).toContain("POST /api/library/uploads/:id/finish");
    expect(routes).not.toContain("PUT /api/library/uploads/:id");
  });
});
