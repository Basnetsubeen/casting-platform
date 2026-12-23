import { afterEach, expect, it } from "vitest";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildApp } from "../src/app.js";
import type { CommandRunner } from "../src/apply.js";
import { headersOnly } from "../src/tools.js";

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

async function setup(run: CommandRunner["run"], options: { capture?: string; simulation?: boolean; resolve?: (name: string) => Promise<string[]> } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "ncs-tools-"));
  const captureCommand = dir + "/capture";
  await writeFile(captureCommand, "#!/bin/sh\n" + (options.capture ?? "exit 1"));
  await chmod(captureCommand, 0o755);
  const app = buildApp({
    paths: { networkdDir: dir, nftablesConfPath: dir + "/nft.conf", portsConfigPath: dir + "/ports.json" },
    runner: { run }, captureCommand, resolve: options.resolve,
    ...(options.simulation && { gateway: { simulation: true, guestPath: dir + "/guest.json" } }),
  });
  closers.push(() => app.close(), () => rm(dir, { recursive: true, force: true }));
  return app;
}
const quiet: CommandRunner["run"] = async () => ({ stdout: "[]", stderr: "" });
const post = (app: Awaited<ReturnType<typeof setup>>, url: string, payload: object) => app.inject({ method: "POST", url, payload });

it("lists connected devices and routes, without failed lookups", async () => {
  const app = await setup(async (_, args) => ({ stderr: "", stdout: JSON.stringify(args.includes("neigh")
    ? [{ dst: "10.10.40.7", dev: "port5", lladdr: "aa:bb:cc:00:00:01", state: ["REACHABLE"] }, { dst: "10.10.40.8", dev: "port5", state: ["FAILED"] },
       { dst: "172.18.0.2", dev: "br-1", lladdr: "aa:bb:cc:00:00:02", state: ["STALE"] }]
    : [{ dst: "default", gateway: "192.0.2.1", dev: "port1", protocol: "dhcp", metric: 100 }, { dst: "10.10.40.0/24", dev: "port5", protocol: "kernel" }]) }));
  const res = await app.inject({ url: "/tables" });
  expect(res.json()).toEqual({
    neighbours: [{ address: "10.10.40.7", mac: "aa:bb:cc:00:00:01", port: "port5", active: true }],
    routes: [{ destination: "default", gateway: "192.0.2.1", port: "port1", metric: 100 }, { destination: "10.10.40.0/24", gateway: null, port: "port5", metric: 0 }],
  });
});

it("looks a name up the way the gateway does", async () => {
  const app = await setup(quiet, { resolve: async (name) => { if (name !== "example.com") throw Error("ENOTFOUND"); return ["192.0.2.9"]; } });
  expect((await post(app, "/lookup", { name: "example.com" })).json()).toMatchObject({ addresses: ["192.0.2.9"], ms: expect.any(Number) });
  expect((await post(app, "/lookup", { name: "missing.example.com" })).json()).toMatchObject({ addresses: [] });
  expect((await post(app, "/lookup", { name: "bad name; reboot" })).statusCode).toBe(400);
});

const head = Buffer.from("d4c3b2a1" + "02000400" + "00000000" + "00000000" + "36000000" + "01000000", "hex");
const eth = (type: string) => "ffffffffffff020000000001" + type;
const ip4 = (protocol: string) => "4500003c000000004000".slice(0, 18) + protocol + "0000" + "0a0a1409" + "0a0a1401";
/** One saved packet: 16 bytes of record header, then the frame. */
const packet = (hex: string, text = "") => {
  const frame = Buffer.concat([Buffer.from(hex, "hex"), Buffer.from(text)]), h = Buffer.alloc(16);
  h.writeUInt32LE(frame.length, 8); h.writeUInt32LE(900, 12);
  return Buffer.concat([h, frame]);
};
const frames = (pcap: Buffer) => { const out: Buffer[] = []; for (let o = 24; o < pcap.length; ) { const n = pcap.readUInt32LE(o + 8); out.push(pcap.subarray(o + 16, o + 16 + n)); o += 16 + n; } return out; };

it("records from one port, for a limited time", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ncs-cap-"));
  closers.push(() => rm(dir, { recursive: true, force: true }));
  await writeFile(dir + "/f.pcap", head);
  const app = await setup(quiet, { capture: `echo "$*" > ${dir}/args; cat ${dir}/f.pcap` });
  expect((await post(app, "/capture", { portId: "port2", seconds: 5 })).statusCode).toBe(200);
  expect(await readFile(dir + "/args", "utf8")).toBe("-i port2 -n -p -s 54 -c 20000 -U -w - not port 22\n");
  await post(app, "/capture", { portId: "port2", seconds: 5, address: "10.10.20.9" });
  expect(await readFile(dir + "/args", "utf8")).toContain("(host 10.10.20.9 and not port 22) or (vlan and host 10.10.20.9)");
});

it("keeps headers only, whatever the protocol", () => {
  const udp = eth("0800") + ip4("11") + "d43100500028abcd", tcp = eth("0800") + ip4("06") + "d4310050" + "0000000000000000" + "5018ffff00000000";
  const pcap = Buffer.concat([head, packet(udp, "GET /secretp"), packet(tcp, "SECRET"), packet(eth("8100") + "001e0800" + ip4("11") + "d43100500028abcd", "secretp"),
    packet(eth("0800") + ip4("01") + "0800f7ff00010001", "secret"), packet(eth("88cc"), "Lobby switch"), packet(eth("0806") + "0001080006040001", "arpfields"), packet(eth("86dd") + "60".padEnd(80, "0")), packet(eth("0800") + "45")]);
  const out = headersOnly(pcap);
  expect(frames(out).map((f) => f.length)).toEqual([42, 54, 46, 42, 14, 31, 54, 15]);
  expect(out.toString("latin1")).not.toMatch(/secret|lobby/i);
  expect(out.readUInt32LE(24 + 12)).toBe(900);
  expect(headersOnly(pcap.subarray(0, 24 + 16 + 20))).toEqual(head);
  expect(() => headersOnly(Buffer.from("not a recording at all"))).toThrow();
});

it("stops the capture when the time is up and keeps what it has", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ncs-cap-"));
  closers.push(() => rm(dir, { recursive: true, force: true }));
  await writeFile(dir + "/f.pcap", head);
  const app = await setup(quiet, { capture: `cat ${dir}/f.pcap; trap "exit 0" INT TERM; while :; do sleep 0.05; done` });
  const start = Date.now();
  const res = await post(app, "/capture", { portId: "port1", seconds: 1 });
  expect(Buffer.from(res.json().dataBase64, "base64")).toEqual(head);
  expect(Date.now() - start).toBeLessThan(4000);
});

it("runs one capture at a time and refuses bad input", async () => {
  const app = await setup(quiet, { capture: `sleep 0.3; printf "\\324\\303\\262\\241\\002\\000\\004\\000%016d" 0` });
  const [a, b] = await Promise.all([post(app, "/capture", { portId: "port1", seconds: 1 }), post(app, "/capture", { portId: "port1", seconds: 1 })]);
  expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
  for (const bad of [{ portId: "eth0", seconds: 5 }, { portId: "port1", seconds: 600 }, { portId: "port1", seconds: 5, address: "1.2.3.4 or port 80" }])
    expect((await post(app, "/capture", bad)).statusCode).toBe(400);
});

it("says so when the capture tool fails, and when there is no real network", async () => {
  expect((await post(await setup(quiet, { capture: "exit 1" }), "/capture", { portId: "port1", seconds: 1 })).statusCode).toBe(500);
  expect((await post(await setup(quiet, { simulation: true }), "/capture", { portId: "port1", seconds: 1 })).statusCode).toBe(409);
});
