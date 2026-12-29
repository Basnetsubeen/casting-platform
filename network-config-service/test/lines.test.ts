import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LineLog, type LineOptions, type Tally } from "../src/lines.js";
import { measure, speedTest } from "../src/speed.js";
import type { PortsConfig } from "../src/types.js";

const config = { version: 2, ports: [{ portId: "port1", interfaceName: "port1", role: "WAN", mode: "ACCESS", vlanIds: [], staticWan: { address: "192.0.2.2/24", gateway: "192.0.2.1", dns: [] } }, { portId: "port2", interfaceName: "port2", role: "HOTSPOT", mode: "ACCESS", vlanIds: [] }] } as unknown as PortsConfig;
let dir = "", now = 0, counters: [number, number] | null, tally: Tally, held: (string | null)[], tested: unknown[], result: () => Promise<{ down: number; up: number }>;
const log = (over: Partial<LineOptions> = {}) => new LineLog({ file: path.join(dir, "lines.json"), counters: async () => counters, take: () => { const t = tally; tally = new Map(); return t; }, hold: (v) => held.push(v), test: (a) => { tested.push(a); return result(); }, now: () => now, ...over });
const line = async (l: LineLog) => (await l.read(config)).lines[0];
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "lines-")); now = new Date(2026, 5, 30, 23, 50).getTime(); counters = [1000, 100]; tally = new Map(); held = []; tested = []; result = async () => ({ down: 90, up: 20 }); });
afterEach(() => rm(dir, { recursive: true }));

describe("line history", () => {
  it("keeps the last saved schedule on a disk error and serializes rapid changes", async () => {
    const l = log();
    await l.nightly(true);
    const blocked = path.join(dir, "lines.json.new");
    await mkdir(blocked);
    await expect(l.nightly(false)).rejects.toThrow();
    expect((await l.read(config)).nightly).toBe(true);
    expect((await log().read(config)).nightly).toBe(true);
    await rm(blocked, { recursive: true });
    await Promise.all([l.nightly(false), l.nightly(true), l.nightly(false)]);
    expect((await log().read(config)).nightly).toBe(false);
  });
  it("adds up use by month, through a restart of the server and of this service", async () => {
    let l = log();
    await l.record(config); // the first reading only sets the start
    now += 60_000; counters = [5000, 600]; await l.record(config);
    expect((await line(l)).months).toEqual({ "2026-06": [4000, 500] });
    now += 10 * 60_000; counters = [300, 30]; // July, and counting from zero again
    await l.record(config);
    l = log(); // reads what was saved
    now += 5 * 60_000; counters = [1300, 130]; await l.record(config);
    expect((await line(l)).months).toEqual({ "2026-06": [4000, 500], "2026-07": [1300, 130] });
    expect((await l.read(config)).lines.map((x) => x.id)).toEqual(["port1"]);
  });
  it("shows delay and loss, and nothing when nothing was checked", async () => {
    const l = log();
    now = Math.ceil(now / 300_000) * 300_000 + 60_000;
    tally.set("port1", { checks: 200, lost: 0, total: 200 * 10 }); await l.record(config);
    now += 60_000; tally.set("port1", { checks: 200, lost: 100, total: 100 * 30 }); await l.record(config);
    now += 300_000; await l.record(config);
    now += 300_000; tally.set("port1", { checks: 10, lost: 10, total: 0 }); await l.record(config);
    expect((await line(l)).day.map((b) => b.slice(1, 3))).toEqual([[20, 25], [null, null], [null, 100]]);
  });
  it("keeps one day and thirteen months", async () => {
    const l = log();
    for (let i = 0; i < 400; i++) { await l.record(config); now += 2 * 24 * 3600_000; }
    const { day, months } = await line(l);
    expect(day).toHaveLength(1);
    expect(Object.keys(months)).toHaveLength(13);
    expect((await readFile(path.join(dir, "lines.json"), "utf8")).length).toBeLessThan(2000);
  }, 20_000);
});

describe("speed tests", () => {
  it("holds the line steady, saves the result, and waits before the next", async () => {
    const l = log();
    expect(await l.refusal(config, "port2")).toContain("not an internet line");
    let done = () => {}; result = () => new Promise((r) => { done = () => r({ down: 90, up: 20 }); });
    const running = l.run(config, "port1");
    await expect.poll(async () => (await l.read(config)).testing).toBe("port1");
    expect(await l.refusal(config, "port1")).toContain("already running");
    await expect.poll(() => tested.length).toBe(1);
    done(); await running;
    expect(held).toEqual(["port1", null]);
    expect(tested).toEqual(["192.0.2.2"]);
    expect((await line(l)).tests).toEqual([{ at: now, down: 90, up: 20 }]);
    expect(await l.refusal(config, "port1")).toContain("10 min");
    now += 11 * 60_000;
    expect(await l.refusal(config, "port1")).toBe(null);
  });
  it("lets go of the line when a test fails", async () => {
    const l = log(); result = async () => { throw new Error("The test server could not be reached."); };
    await l.run(config, "port1");
    expect(held).toEqual(["port1", null]);
    expect((await line(l)).tests[0]).toMatchObject({ down: null, error: "The test server could not be reached." });
  });
  it("runs once a night when asked, and never by day", async () => {
    const l = log(); await l.nightly(true);
    now = new Date(2026, 5, 1, 0, 0).getTime();
    for (let i = 0; i < 48 * 6; i++) { await l.record(config); await new Promise((r) => setImmediate(r)); now += 600_000; }
    const tests = (await line(l)).tests.map((t) => new Date(t.at).getHours());
    expect(tests).toHaveLength(2);
    expect(tests.every((h) => h >= 2 && h <= 5)).toBe(true);
  });
  it("measures what really came through, both ways", async () => {
    // Sends and takes 2 MB a second on each connection, so six make about 96 Mbps.
    const server = createServer((req, res) => {
      if (req.method === "GET") { const t = setInterval(() => res.write(Buffer.alloc(40_000)), 20); return void res.on("close", () => clearInterval(t)); }
      req.on("data", (d: Buffer) => { req.pause(); setTimeout(() => req.resume(), d.length / 2000); }).on("end", () => res.end());
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const { down, up } = await speedTest({ base, address: "127.0.0.1", ms: 2500, warmup: 1000 });
    expect(down).toBeGreaterThan(70); expect(down).toBeLessThan(110);
    expect(up).toBeGreaterThan(60); expect(up).toBeLessThan(140);
    server.closeAllConnections(); server.close();
  }, 15_000);
  it("says why when there is no answer or a refusal", async () => {
    const server = createServer((_, res) => res.writeHead(429).end());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    await expect(measure("down", { base: "http://127.0.0.1:" + port })).rejects.toThrow("answered 429");
    server.closeAllConnections(); await new Promise((r) => server.close(r));
    await expect(measure("down", { base: "http://127.0.0.1:" + port })).rejects.toThrow("could not be reached");
  });
});
