import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readdir, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Uploads, UploadError } from "../src/media/uploads.js";

const MB = 1024 ** 2;
const GB = 1024 ** 3;
let dir: string;
let now = 1_000_000;
let free = 100 * GB;
const make = (d = dir) => new Uploads(d, { now: () => now, freeBytes: async () => free });
const fail = async (p: Promise<unknown>) => p.then(() => null, (e) => e as UploadError);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "uploads-"));
  now = 1_000_000;
  free = 100 * GB;
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("uploads", () => {
  it("starts and appends in order", async () => {
    const u = make();
    const o = await u.start("a.mp4", 8 * MB + 5);
    expect(o.received).toBe(0);
    expect(await u.append(o.id, 0, Buffer.alloc(8 * MB))).toBe(8 * MB);
    expect(await u.append(o.id, 8 * MB, Buffer.alloc(5))).toBe(8 * MB + 5);
    const f = await u.finish(o.id, async file => file);
    expect(f).toMatchObject({ name: "a.mp4", size: 8 * MB + 5 });
    expect(f.path).toMatch(/\.part$/);
    expect(await u.list()).toEqual([]);
  });
  it("stale offset gives 409 with received", async () => {
    const u = make();
    const o = await u.start("a", 9 * MB);
    await u.append(o.id, 0, Buffer.alloc(8 * MB));
    const e = await fail(u.append(o.id, 0, Buffer.alloc(10)));
    expect(e).toMatchObject({ status: 409, received: 8 * MB });
  });
  it("refuses extra bytes", async () => {
    const u = make();
    const o = await u.start("a", 10);
    expect(await fail(u.append(o.id, 0, Buffer.alloc(11)))).toMatchObject({ status: 400, message: "More data than the declared size" });
  });
  it("refuses a chunk over 8 MB", async () => {
    const u = make();
    const o = await u.start("a", 20 * MB);
    expect(await fail(u.append(o.id, 0, Buffer.alloc(8 * MB + 1)))).toMatchObject({ status: 400 });
  });
  it("refuses over 4 GB and non-positive sizes", async () => {
    const u = make();
    expect(await fail(u.start("a", 4 * GB + 1))).toMatchObject({ status: 400, message: "Files can be up to 4 GiB." });
    expect(await fail(u.start("a", 0))).toMatchObject({ status: 400 });
    expect((await u.start("a", 4 * GB)).size).toBe(4 * GB);
  });
  it("reserves declared size", async () => {
    free = 7 * GB;
    const u = make();
    await u.start("a", 3 * GB);
    expect(await fail(u.start("b", 3 * GB))).toMatchObject({ status: 507, message: "Not enough free space on the server for this file." });
  });
  it("margin applies to images", async () => {
    free = 2 * GB + 100;
    expect(await fail(make().start("a", 1024))).toMatchObject({ status: 507 });
  });
  it("re-checks free space on append", async () => {
    const u = make();
    const o = await u.start("a", 1000);
    free = 2 * GB + 500;
    expect(await fail(u.append(o.id, 0, Buffer.alloc(10)))).toMatchObject({ status: 507 });
  });
  it("survives restart", async () => {
    const o = await make().start("a", 100);
    await make().append(o.id, 0, Buffer.alloc(40));
    expect(await make().status(o.id)).toMatchObject({ id: o.id, name: "a", size: 100, received: 40 });
  });
  it("finish before complete gives 400", async () => {
    const u = make();
    const o = await u.start("a", 10);
    expect(await fail(u.finish(o.id, async () => {}))).toMatchObject({ status: 400 });
  });
  it("unknown and malformed ids give 404", async () => {
    const u = make();
    expect(await fail(u.status("../x"))).toMatchObject({ status: 404 });
    expect(await fail(u.append("00000000-0000-4000-8000-000000000000", 0, Buffer.alloc(1)))).toMatchObject({ status: 404 });
  });
  it("sweep after 24 h", async () => {
    const u = make();
    await u.start("a", 10);
    now += 24 * 3600_000 - 1;
    expect(await u.sweep()).toBe(0);
    now += 2;
    expect(await u.sweep()).toBe(1);
    expect(await u.list()).toEqual([]);
  });
  it("cancel removes both files", async () => {
    const u = make();
    const o = await u.start("a", 10);
    await u.append(o.id, 0, Buffer.alloc(5));
    await u.cancel(o.id);
    expect(await readdir(join(dir, ".uploads"))).toEqual([]);
  });

  it("serializes competing reservations so they cannot both spend the same space", async () => {
    free = 7 * GB;
    const u = make();
    const results = await Promise.allSettled([u.start("alpha", 3 * GB), u.start("beta", 3 * GB)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(await u.list()).toHaveLength(1);
  });

  it("keeps a complete upload retryable if the library transaction fails", async () => {
    const u = make();
    const o = await u.start("clip", 4);
    await u.append(o.id, 0, Buffer.from("test"));
    await expect(u.finish(o.id, async () => { throw new Error("database down"); })).rejects.toThrow("database down");
    expect((await u.verify(o.id)).sha256).toBe("9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08");
    await expect(u.finish(o.id, async file => file.name)).resolves.toBe("clip");
  });
  it("cancel during a pending append leaves no files behind", async () => {
    const u = make();
    const o = await u.start("a", 100);
    const a = fail(u.append(o.id, 0, Buffer.alloc(10)));
    await u.cancel(o.id);
    await a;
    expect(await readdir(join(dir, ".uploads"))).toEqual([]);
  });
  it("sweeps orphan .part files and corrupt .json older than 24 h", async () => {
    const u = make();
    const good = await u.start("keep", 10);
    const up = join(dir, ".uploads");
    const orphan = "11111111-1111-4111-8111-111111111111";
    const bad = "22222222-2222-4222-8222-222222222222";
    await writeFile(join(up, `${orphan}.part`), "x");
    await writeFile(join(up, `${bad}.part`), "x");
    await writeFile(join(up, `${bad}.json`), '{"name":1}');
    const old = new Date(now - 25 * 3600_000);
    for (const f of [`${orphan}.part`, `${bad}.part`, `${bad}.json`]) await utimes(join(up, f), old, old);
    expect(await u.list()).toHaveLength(1);
    expect(await u.sweep()).toBe(2);
    expect(await readdir(up).then((f) => f.sort())).toEqual([`${good.id}.json`, `${good.id}.part`].sort());
  });
  it("keeps a fresh orphan .part", async () => {
    const u = make();
    await u.start("a", 10);
    await writeFile(join(dir, ".uploads", "11111111-1111-4111-8111-111111111111.part"), "x");
    expect(await u.sweep()).toBe(0);
  });
});
