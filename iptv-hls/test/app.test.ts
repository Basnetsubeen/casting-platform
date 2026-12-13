import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Runner } from "../src/runner.js";

function setup(opts: { firstSegmentMs?: number; idleMs?: number } = {}) {
  const procs: { args: string[]; produce: () => void }[] = [];
  const runner = new Runner({
    root: mkdtempSync(path.join(os.tmpdir(), "iptv-hls-app-")), maxChannels: 4, ifaceAddress: () => "10.0.0.2", ...opts,
    spawn: (args) => {
      const out = path.dirname(args[args.length - 1]);
      const p = Object.assign(new EventEmitter(), {
        args,
        kill: () => { queueMicrotask(() => p.emit("exit", null, "SIGTERM")); return true; },
        produce: () => { writeFileSync(path.join(out, "seg1.ts"), Buffer.from([0x47])); writeFileSync(path.join(out, "index.m3u8"), "#EXTM3U\nseg1.ts\n"); },
      });
      procs.push(p);
      return p;
    },
  });
  return { app: buildApp(runner), runner, procs };
}
const body = { kind: "TV", interfaceName: "eth1", maxChannels: 4, sources: [{ url: "udp://239.1.1.5:1234", audioIsAac: true }] };
const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };

describe("app", () => {
  it("PUT starts a channel and answers running the second time", async () => {
    const { app, runner } = setup();
    const put = await app.inject({ method: "PUT", url: "/channels/c1", payload: body });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ result: "started" });
    expect((await app.inject({ method: "PUT", url: "/channels/c1", payload: { ...body, maxChannels: 1 } })).json()).toEqual({ result: "running" });
    expect(runner.status().max).toBe(1);
    await runner.stopAll();
  });

  it("503 plus Retry-After while starting", async () => {
    const { app, runner } = setup();
    await app.inject({ method: "PUT", url: "/channels/c1", payload: body });
    const res = await app.inject({ method: "GET", url: "/channels/c1/index.m3u8" });
    expect(res.statusCode).toBe(503);
    expect(res.headers["retry-after"]).toBe("1");
    await runner.stopAll();
  });

  it("a fetch while starting also resets the idle timer", async () => {
    const { app, runner } = setup({ idleMs: 300 });
    await app.inject({ method: "PUT", url: "/channels/c1", payload: body });
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 100));
      expect((await app.inject({ method: "GET", url: "/channels/c1/index.m3u8" })).statusCode).toBe(503);
    }
    expect(runner.state("c1")).toBe("starting");
    await runner.stopAll();
  });

  it("only index.m3u8 and segN.ts are served", async () => {
    const { app, runner, procs } = setup();
    await app.inject({ method: "PUT", url: "/channels/c1", payload: body });
    procs[0].produce();
    await until(() => runner.state("c1") === "ready");
    const pl = await app.inject({ method: "GET", url: "/channels/c1/index.m3u8" });
    expect(pl.statusCode).toBe(200);
    expect(pl.headers["content-type"]).toBe("application/vnd.apple.mpegurl");
    expect(pl.body).toContain("seg1.ts");
    const seg = await app.inject({ method: "GET", url: "/channels/c1/seg1.ts" });
    expect(seg.statusCode).toBe(200);
    expect(seg.headers["content-type"]).toBe("video/mp2t");
    expect(seg.rawPayload[0]).toBe(0x47);
    for (const url of ["/channels/c1/..%2Fx", "/channels/c1/../x", "/channels/c1/seg1.ts.bak", "/channels/c1/index.m3u8%00", "/channels/c1/seg9.ts"])
      expect((await app.inject({ method: "GET", url })).statusCode, url).toBe(404);
    await runner.stopAll();
  });

  it("410 when every source failed, 404 when stopped", async () => {
    const { app, runner } = setup({ firstSegmentMs: 50 });
    await app.inject({ method: "PUT", url: "/channels/c1", payload: body });
    await until(() => runner.state("c1") === "failed");
    expect((await app.inject({ method: "GET", url: "/channels/c1/index.m3u8" })).statusCode).toBe(410);
    expect((await app.inject({ method: "DELETE", url: "/channels/c1" })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/channels/c1/index.m3u8" })).statusCode).toBe(404);
  });

  it("400 for a bad id or body", async () => {
    const { app } = setup();
    for (const [method, url] of [["PUT", "/channels/a.b"], ["GET", "/channels/a%20b/index.m3u8"], ["DELETE", `/channels/${"x".repeat(65)}`]] as const)
      expect((await app.inject({ method, url, payload: method === "PUT" ? body : undefined })).statusCode, url).toBe(400);
    for (const payload of [{}, { ...body, kind: "X" }, { ...body, sources: [] }, { ...body, sources: [{ url: "udp://10.0.0.1:1", audioIsAac: true }] }, { ...body, maxChannels: 0 }, { ...body, maxChannels: 65 }, { ...body, maxChannels: 1.5 }])
      expect((await app.inject({ method: "PUT", url: "/channels/c1", payload })).statusCode).toBe(400);
  });

  it("status shape", async () => {
    const { app, runner } = setup();
    await app.inject({ method: "PUT", url: "/channels/c1", payload: body });
    expect((await app.inject({ method: "GET", url: "/status" })).json())
      .toEqual({ running: 1, max: 4, channels: [{ id: "c1", state: "starting", source: "udp://239.1.1.5:1234" }] });
    await runner.stopAll();
  });
});
