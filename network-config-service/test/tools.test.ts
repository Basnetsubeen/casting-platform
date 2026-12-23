import { afterEach, expect, it } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildApp } from "../src/app.js";
import type { CommandRunner } from "../src/apply.js";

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

it("captures packet headers only, from one port, for a limited time", async () => {
  const app = await setup(quiet, { capture: 'echo "$@" >&2; printf "pcap:%s" "$*"' });
  const res = await post(app, "/capture", { portId: "port2", seconds: 5 });
  expect(res.statusCode).toBe(200);
  const args = Buffer.from(res.json().dataBase64, "base64").toString();
  expect(args).toBe("pcap:-i port2 -n -p -s 54 -c 20000 -U -w - not port 22");
  const one = await post(app, "/capture", { portId: "port2", seconds: 5, address: "10.10.20.9" });
  expect(Buffer.from(one.json().dataBase64, "base64").toString()).toContain("(host 10.10.20.9 and not port 22) or (vlan and host 10.10.20.9)");
});

it("stops the capture when the time is up and keeps what it has", async () => {
  const app = await setup(quiet, { capture: 'printf "start"; trap "exit 0" INT TERM; while :; do sleep 0.05; done' });
  const start = Date.now();
  const res = await post(app, "/capture", { portId: "port1", seconds: 1 });
  expect(Buffer.from(res.json().dataBase64, "base64").toString()).toBe("start");
  expect(Date.now() - start).toBeLessThan(4000);
});

it("runs one capture at a time and refuses bad input", async () => {
  const app = await setup(quiet, { capture: "sleep 0.3" });
  const [a, b] = await Promise.all([post(app, "/capture", { portId: "port1", seconds: 1 }), post(app, "/capture", { portId: "port1", seconds: 1 })]);
  expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
  for (const bad of [{ portId: "eth0", seconds: 5 }, { portId: "port1", seconds: 600 }, { portId: "port1", seconds: 5, address: "1.2.3.4 or port 80" }])
    expect((await post(app, "/capture", bad)).statusCode).toBe(400);
});

it("says so when the capture tool fails, and when there is no real network", async () => {
  expect((await post(await setup(quiet, { capture: "exit 1" }), "/capture", { portId: "port1", seconds: 1 })).statusCode).toBe(500);
  expect((await post(await setup(quiet, { simulation: true }), "/capture", { portId: "port1", seconds: 1 })).statusCode).toBe(409);
});
