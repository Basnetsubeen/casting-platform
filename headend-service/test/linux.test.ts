// The whole service with the real engine: generated TV over real multicast between two network ports.
// Needs Linux, dvblast, ffmpeg and two spare ports: HEADEND_TEST=1 sh test/linux.sh
import { spawn, type ChildProcess } from "node:child_process";
import dgram from "node:dgram";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const socketPath = "/run/headend-service/headend.sock";
const children: ChildProcess[] = [];
const wait = async <T>(f: () => Promise<T | false | null | undefined> | T | false | null | undefined, ms: number): Promise<T> => {
  const end = Date.now() + ms; let last: unknown;
  while (Date.now() < end) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } await new Promise((r) => setTimeout(r, 250)); }
  throw new Error("Timed out: " + f.toString().slice(0, 160) + (last ? " " + last : ""));
};
const call = (method: string, url: string, body?: unknown) => new Promise<{ status: number; body: any }>((done, fail) => {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const req = http.request({ socketPath, method, path: url, headers: text ? { "content-type": "application/json", "content-length": Buffer.byteLength(text) } : {} }, (res) => {
    let out = ""; res.on("data", (c) => (out += c)).on("end", () => done({ status: res.statusCode!, body: out ? JSON.parse(out) : null }));
  });
  req.on("error", fail); req.end(text);
});

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n << 24; for (let i = 0; i < 8; i++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; return c >>> 0; });
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = ((c << 8) ^ crcTable[((c >>> 24) ^ x) & 255]) >>> 0; const o = Buffer.alloc(4); o.writeUInt32BE(c); return o; };
/** A broadcast guide entry for one service, as one 188-byte packet on the guide's own channel. */
function guidePacket(sid: number, at: Date, title: string, counter: number) {
  const bcd = (n: number) => ((n / 10) << 4) | n % 10;
  const start = Buffer.alloc(5); start.writeUInt16BE(Math.floor(at.getTime() / 86_400_000) + 40587); [at.getUTCHours(), at.getUTCMinutes(), 0].forEach((n, i) => (start[2 + i] = bcd(n)));
  const name = Buffer.from(title), short = Buffer.concat([Buffer.from([0x4d, 5 + name.length]), Buffer.from("eng"), Buffer.from([name.length]), name, Buffer.from([0])]);
  const event = Buffer.concat([Buffer.from([0, 1]), start, Buffer.from([0x01, 0, 0, 0x80, short.length]), short]);
  const head = Buffer.from([0x4e, 0xf0, 0, sid >> 8, sid & 255, 0xc1, 0, 0, 0, 0x20, 0x10, 0x10, 0, 0x4e]);
  head.writeUInt16BE(0xf000 | (head.length - 3 + event.length + 4), 1);
  const section = Buffer.concat([head, event]);
  return Buffer.concat([Buffer.from([0x47, 0x40, 0x12, 0x10 | (counter & 15), 0]), section, crc(section)], 188).fill(0xff, 5 + section.length + 4);
}
/** Three made-up services sent to a multicast address from the network side. */
function mux(address: string, first: number, names: string[]) {
  const ff = spawn("ffmpeg", ["-v", "error", "-re", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-f", "lavfi", "-i", "sine=440",
    ...names.flatMap(() => ["-map", "0:v", "-map", "1:a"]), "-c:v", "libx264", "-preset", "ultrafast", "-g", "25", "-c:a", "mp2",
    ...names.flatMap((n, i) => ["-program", `title=${n}:program_num=${first + i}:st=${i * 2}:st=${i * 2 + 1}`]),
    "-mpegts_transport_stream_id", "32", "-mpegts_original_network_id", "4112", "-mpegts_service_type", "digital_tv", "-f", "mpegts", "pipe:1"], { stdio: ["ignore", "pipe", "inherit"] });
  children.push(ff);
  const socket = dgram.createSocket("udp4"); let pending = Buffer.alloc(0), n = 0, last = 0;
  const ready = new Promise<void>((r) => socket.bind(0, "10.8.8.1", r)).then(() => { socket.setMulticastInterface("10.8.8.1"); socket.setMulticastLoopback(true); });
  ff.stdout.on("data", async (b: Buffer) => {
    await ready; pending = Buffer.concat([pending, b]);
    if (Date.now() - last > 500) { last = Date.now(); socket.send(guidePacket(first, new Date(Math.floor(Date.now() / 60_000) * 60_000), "Harbour news", n++), 5000, address); }
    while (pending.length >= 1316) { socket.send(pending.subarray(0, 1316), 5000, address); pending = pending.subarray(1316); }
  });
  return { stop: () => ff.kill("SIGKILL") };
}
/** Joins a channel on the TV port, like a TV would, and notes the longest gap. */
function tv(address: string, port: string) {
  const s = dgram.createSocket({ type: "udp4", reuseAddr: true }); let count = 0, last = 0, gap = 0; const sids = new Set<number>();
  s.bind(5000, address, () => s.addMembership(address, port));
  s.on("message", (m) => {
    const now = Date.now(); if (last) gap = Math.max(gap, now - last); last = now; count++;
    for (let i = 0; i + 188 <= m.length; i += 188) if (m[i + 1] === 0x40 && m[i + 2] === 0)
      for (let o = i + 13; o < i + 8 + (m.readUInt16BE(i + 6) & 0xfff) - 4; o += 4) if (m.readUInt16BE(o)) sids.add(m.readUInt16BE(o));
  });
  return { get count() { return count; }, get gap() { return gap; }, sids, close: () => s.close() };
}

describe.skipIf(process.env.HEADEND_TEST !== "1")("the real engine", () => {
  const state = mkdtempSync(path.join(os.tmpdir(), "headend-"));
  const start = () => { const p = spawn("node", ["--import", "tsx", "src/index.ts"], { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, STATE_DIRECTORY: state } }); children.push(p); return p; };
  let service: ChildProcess;
  const services = [{ id: "news", name: "Harbour News", inputId: "roof", sid: 11, address: "239.255.32.1", port: 5000, backup: { inputId: "line", sid: 21 } }, { id: "kids", name: "Kids", inputId: "roof", sid: 12, address: "239.255.32.2", port: 5000 }];
  const settings = { revision: "one", output: { interfaceName: "tv0", networkName: "Test hotel" }, services, inputs: [["roof", "239.1.1.1"], ["line", "239.1.1.2"]].map(([id, address]) => ({ id, name: id, enabled: true, source: { type: "ip", address, port: 5000, interfaceName: "wan0" } })) };
  let roof: ReturnType<typeof mux>;
  beforeAll(async () => { roof = mux("239.1.1.1", 11, ["Harbour One", "Harbour Two", "Harbour Three"]); mux("239.1.1.2", 21, ["Line One"]); service = start(); await wait(async () => (await call("GET", "/status")).status === 200, 15_000); }, 20_000);
  afterAll(() => children.forEach((c) => c.kill("SIGKILL")));

  it("lists what an input carries, and sends channels out of the TV port only", async () => {
    expect((await call("PUT", "/config", settings)).status).toBe(200);
    const seen = await wait(async () => { const s = (await call("GET", "/status")).body; return s.services.every((x: any) => x.state === "ok") && s.inputs[0].services.length === 3 && s; }, 20_000);
    expect(seen).toMatchObject({ engine: "3.4", sending: true, revision: "one" });
    expect(seen.inputs[0].services[0]).toMatchObject({ sid: 11, name: "Harbour One", kind: "TV", video: "h264", audio: ["MPEG"], scrambled: false, state: "ok" });
    expect(seen.inputs[0].services[0].bitrate).toBeGreaterThan(100_000);
    const right = tv("239.255.32.1", "10.9.9.1"), wrong = tv("239.255.32.2", "10.8.8.1");
    await wait(() => right.count > 100, 8_000);
    expect([...right.sids]).toEqual([11]); expect(wrong.count).toBe(0);
    right.close(); wrong.close();
    expect((await wait(async () => { const c = (await call("GET", "/status")).body.inputs[0].checks; return c.every((x: any) => x.ok) && c; }, 10_000)).length).toBe(6);
  }, 60_000);

  it("runs the engine without root", async () => {
    const pids = (await import("node:fs")).readdirSync("/proc").filter((p) => /^\d+$/.test(p) && (() => { try { return readFileSync(`/proc/${p}/comm`, "utf8").trim() === "dvblast"; } catch { return false; } })());
    expect(pids).toHaveLength(2);
    for (const p of pids) expect(readFileSync(`/proc/${p}/status`, "utf8")).toMatch(/Uid:\t65534\t65534\t65534\t65534/);
  });

  it("adds a channel without a break in the ones already playing", async () => {
    const watching = tv("239.255.32.1", "10.9.9.1"); await wait(() => watching.count > 50, 5_000);
    await call("PUT", "/config", { ...settings, revision: "two", services: [...services, { id: "three", name: "Three", inputId: "roof", sid: 13, address: "239.255.32.3", port: 5000 }] });
    const added = tv("239.255.32.3", "10.9.9.1"); await wait(() => added.count > 50, 8_000);
    expect(watching.gap).toBeLessThan(500); expect([...added.sids]).toEqual([13]);
    watching.close(); added.close();
  }, 30_000);

  it("reads the broadcast guide", async () => {
    const rows = await wait(async () => (await call("GET", "/guide")).body.news, 30_000);
    expect(rows[0]).toMatchObject({ title: "Harbour news" });
  }, 40_000);

  it("keeps the channel on the same address and number when its signal is cut", async () => {
    const watching = tv("239.255.32.1", "10.9.9.1"); await wait(() => watching.count > 50, 5_000);
    roof.stop(); const cut = Date.now();
    const moved = await wait(async () => (await call("GET", "/status")).body.services.find((s: any) => s.on === "backup" && s.state === "ok"), 25_000);
    expect(moved.id).toBe("news");
    const before = watching.count; await wait(() => watching.count > before + 50, 5_000);
    console.log(`backup playing ${watching.gap} ms after the cut (noticed after ${Date.now() - cut} ms)`);
    expect([...watching.sids]).toEqual([11]); expect(watching.gap).toBeLessThan(6_000);
    expect((await call("GET", "/status")).body.services.find((s: any) => s.id === "kids").state).toBe("no-signal");
    watching.close();
  }, 45_000);

  it("brings channels back after a restart without being told again", async () => {
    service.kill("SIGTERM"); await new Promise((r) => service.once("exit", r));
    mux("239.1.1.1", 11, ["Harbour One", "Harbour Two", "Harbour Three"]); service = start();
    const s = await wait(async () => { const b = (await call("GET", "/status")).body; return b.services.length === 3 && b.services.every((x: any) => x.state === "ok") && b; }, 25_000);
    expect(s.revision).toBe("two");
  }, 40_000);

  it("refuses to search on a tuner that isn't there", async () => {
    expect((await call("POST", "/scan", { adapter: 0, plan: "europe" })).status).toBe(404);
    expect((await call("POST", "/inputs/roof/cam", { action: "answer", text: "1; reboot" })).status).toBe(400);
  });
});
