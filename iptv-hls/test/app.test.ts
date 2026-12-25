import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Recorder } from "../src/recorder.js";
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
      .toEqual({ running: 1, max: 4, encoder: "software", converting: 0, maxConversions: Math.max(1, Math.floor(os.availableParallelism() / 2)), autoMaxConversions: Math.max(1, Math.floor(os.availableParallelism() / 2)),
        channels: [{ id: "c1", state: "starting", source: "udp://239.1.1.5:1234", converted: false }] });
    await runner.stopAll();
  });

  it("PUT accepts maxConversions and video, and defaults both", async () => {
    const { app, runner, procs } = setup();
    expect((await app.inject({ method: "PUT", url: "/channels/c1", payload: body })).json()).toEqual({ result: "started" });
    expect(procs[0].args).toContain("copy");
    expect(runner.status().maxConversions).toBe(Math.max(1, Math.floor(os.availableParallelism() / 2)));
    const conv = { ...body, maxConversions: 3, sources: [{ url: "udp://239.1.1.6:1234", audioIsAac: false, video: "convert" }] };
    expect((await app.inject({ method: "PUT", url: "/channels/c2", payload: conv })).json()).toEqual({ result: "started" });
    expect(procs[1].args).toContain("libx264");
    expect(runner.status()).toMatchObject({ maxConversions: 3, converting: 1 });
    expect((await app.inject({ method: "PUT", url: "/channels/c3", payload: { ...conv, maxConversions: 0 } })).json()).toEqual({ result: "busy" });
    expect((await app.inject({ method: "PUT", url: "/channels/c3", payload: { ...conv, maxConversions: "auto" } })).statusCode).toBe(200);
    await runner.stopAll();
  });

  it("PUT rejects maxConversions 33 and video \"x\" with 400", async () => {
    const { app } = setup();
    for (const payload of [{ ...body, maxConversions: 33 }, { ...body, maxConversions: -1 }, { ...body, maxConversions: "max" },
      { ...body, sources: [{ url: "udp://239.1.1.5:1234", audioIsAac: true, video: "x" }] }])
      expect((await app.inject({ method: "PUT", url: "/channels/c1", payload })).statusCode).toBe(400);
  });

  it("/status carries encoder, converting and maxConversions", async () => {
    const { app, runner } = setup();
    await app.inject({ method: "PUT", url: "/channels/c1", payload: { ...body, maxConversions: 2, sources: [{ url: "udp://239.1.1.5:1234", audioIsAac: true, video: "convert" }] } });
    expect((await app.inject({ method: "GET", url: "/status" })).json())
      .toMatchObject({ encoder: "software", converting: 1, maxConversions: 2, channels: [{ id: "c1", converted: true }] });
    await runner.stopAll();
  });
});

it("serves the latest complete standby snapshot and clears it on stop", async () => {
  const { app, runner, procs } = setup();
  const sources = [...body.sources, { ...body.sources[0], url: "udp://239.1.1.6:1234" }];
  const url = "/channels/live/index.m3u8";
  try {
    await app.inject({ method: "PUT", url: "/channels/live", payload: { ...body, sources } });
    const dir = path.dirname(procs[0].args.at(-1)!);
    for (let n = 0; n < 3; n++) {
      writeFileSync(path.join(dir, "seg" + n + ".ts"), Buffer.from([71]));
      writeFileSync(path.join(dir, "index.m3u8"), "#EXTM3U\n#EXTINF:1,\nseg" + n + ".ts\n");
      if (n === 0) {
        await until(() => !!runner.file("live", "seg0.ts"));
        continue;
      }
      await until(() => runner.playlist("live")?.includes("seg" + n + ".ts") ?? false);
      const response = await app.inject({ method: "GET", url });
      expect(response.body).toBe(runner.playlist("live")!.toString());
      expect(response.headers["cache-control"]).toBe("no-cache");
    }
    await runner.stop("live");
    expect(runner.playlist("live")).toBeUndefined();
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
  } finally { await runner.stopAll(); await app.close(); }
});

describe("earlier programmes", () => {
  it("records a chosen channel without viewers, serves one programme, and stops when it is turned off", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "iptv-hls-past-")), recorder = new Recorder(path.join(root, "past"), { disk: () => ({ free: 1e12, size: 2e12 }) });
    const outs: string[] = [];
    const runner = new Runner({ root: path.join(root, "out"), maxChannels: 4, ifaceAddress: () => "10.0.0.2", idleMs: 100, recorder,
      spawn: (args) => { outs.push(path.dirname(args[args.length - 1])); const p = Object.assign(new EventEmitter(), { kill: () => { queueMicrotask(() => p.emit("exit", null, "SIGTERM")); return true; } }); return p; } });
    const app = buildApp(runner, recorder), { maxChannels: _, ...one } = body;
    const put = (hours: number) => app.inject({ method: "PUT", url: "/recording", payload: { hours, maxGb: 100, maxChannels: 4, channels: [{ id: "c1", ...one }] } });
    expect((await put(24)).json()).toMatchObject({ hours: 24, results: [{ id: "c1", result: "started" }] });
    writeFileSync(path.join(outs[0], "seg0.ts"), "one"); writeFileSync(path.join(outs[0], "seg1.ts"), "two");
    writeFileSync(path.join(outs[0], "index.m3u8"), "#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n#EXTINF:6.0,\nseg1.ts\n");
    await until(() => recorder.status().channels.length > 0);
    expect((await app.inject({ method: "DELETE", url: "/channels/c1" })).statusCode).toBe(204);
    await new Promise((r) => setTimeout(r, 250));
    expect(runner.state("c1")).toBe("ready");
    const { from, to } = recorder.status().channels[0], list = await app.inject({ url: `/channels/c1/past?from=${from}&to=${to}` });
    expect(list.statusCode).toBe(200);
    expect((await app.inject({ url: `/channels/c1/past/${/^\d+.*ts$/m.exec(list.body)![0]}` })).body).toBe("onetwo");
    for (const url of ["/channels/c1/past?from=1&to=2", `/channels/c1/past?from=${to}&to=${from}`]) expect((await app.inject({ url })).statusCode).toBe(400);
    expect((await app.inject({ url: `/channels/c2/past?from=${from}&to=${to}` })).statusCode).toBe(404);
    expect((await app.inject({ url: "/channels/c1/past/open" })).statusCode).toBe(404);
    expect((await put(0)).json()).toMatchObject({ channels: [], results: [] });
    await until(() => runner.state("c1") === "stopped");
    expect(runner.state("c1")).toBe("stopped");
    await runner.stopAll();
  });
});
