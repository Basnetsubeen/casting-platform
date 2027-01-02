import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Pictures } from "../src/picture.js";
import { Runner } from "../src/runner.js";

const dir = mkdtempSync(path.join(tmpdir(), "pictures-"));
const runner = new Runner({ root: path.join(dir, "out"), maxChannels: 1, ifaceAddress: () => null, encoder: { encoder: "software" } as never });
const ask = (pictures: Pictures, query: string, body: Buffer | Readable) => buildApp(runner, undefined, pictures).inject({ method: "POST", url: "/pictures?" + query, headers: { "content-type": "application/octet-stream" }, payload: body });

describe("pictures for a Chromecast", () => {
  it("refuses what it does not know before it reads a file", async () => {
    let ran = 0;
    const p = new Pictures(dir, async () => { ran++; });
    for (const q of ["kind=VIDEO&width=500", "kind=PDF&width=960", "width=960", "kind=IMAGE&width=960&x=1"]) expect((await ask(p, q, Buffer.from("x"))).statusCode).toBe(400);
    expect(ran).toBe(0);
  });
  it("stops at its limit, says when a file can’t be read, and leaves nothing behind", async () => {
    expect((await ask(new Pictures(dir, async () => undefined, 10), "kind=IMAGE&width=960", Buffer.alloc(11))).statusCode).toBe(413);
    expect((await ask(new Pictures(dir, async () => { throw new Error("bad"); }), "kind=IMAGE&width=960", Buffer.from("x"))).statusCode).toBe(422);
    expect(readdirSync(dir).filter((f) => f.startsWith("picture-"))).toEqual([]);
  });
  it("does one at a time, so live TV keeps its power", async () => {
    let go = () => {};
    const p = new Pictures(dir, () => new Promise((done) => { go = () => done(); }));
    const first = p.make(Readable.from([Buffer.from("x")]), "IMAGE", 960);
    await new Promise((r) => setTimeout(r, 50));
    expect(await p.make(Readable.from([Buffer.from("x")]), "IMAGE", 960)).toBe("busy");
    go(); expect(await first).toBe("unreadable"); // the pretend tool wrote nothing
  });
  it.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("makes a moving picture of a film and a small one of a photo", async () => {
    const film = path.join(dir, "film.mp4"), photo = path.join(dir, "photo.png");
    spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", film]);
    spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=3000x2000", "-frames:v", "1", photo]);
    const p = new Pictures(dir), moving = await ask(p, "kind=VIDEO&width=960", readFileSync(film)), still = await ask(p, "kind=IMAGE&width=1920", readFileSync(photo)), logo = await ask(p, "kind=LOGO&width=960", readFileSync(photo));
    expect([moving.statusCode, still.statusCode, logo.statusCode]).toEqual([200, 200, 200]);
    expect(moving.rawPayload.toString("latin1", 8, 12)).toBe("WEBP");
    expect(moving.rawPayload.toString("latin1").split("ANMF").length - 1).toBeGreaterThan(10);
    expect(still.rawPayload.readUInt16BE(0)).toBe(0xffd8);
    expect(logo.rawPayload.toString("latin1", 1, 4)).toBe("PNG");
  }, 30_000);
});
