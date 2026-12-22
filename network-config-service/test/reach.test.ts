import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildApp } from "../src/app.js";
import type { CommandRunner } from "../src/apply.js";

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});
const failed = (code: number, stdout: string, stderr = "") => Object.assign(Error("ping failed"), { code, stdout, stderr });

async function setup(run: CommandRunner["run"], simulation = false) {
  const dir = await mkdtemp(path.join(tmpdir(), "ncs-reach-"));
  const app = buildApp({
    paths: { networkdDir: dir, nftablesConfPath: dir + "/nft.conf", portsConfigPath: dir + "/ports.json" },
    // Everything but ping is the gateway starting up.
    runner: { run: (command, args) => (command === "ping" ? run(command, args) : Promise.resolve({ stdout: "", stderr: "" })) },
    ...(simulation && { gateway: { simulation, guestPath: dir + "/guest.json" } }),
  });
  closers.push(() => app.close(), () => rm(dir, { recursive: true, force: true }));
  return (target: unknown) => app.inject({ method: "POST", url: "/reach", payload: { target } });
}
const ttl = (args: string[]) => Number(args[args.indexOf("-t") + 1]);

it("reports replies and the route, stopping at the target", async () => {
  const test = await setup(async (_, args) => {
    if (!args.includes("-t"))
      return { stdout: "4 packets transmitted, 4 received, 0% packet loss, time 602ms\nrtt min/avg/max/mdev = 9.1/12.4/15.0/1.1 ms\n", stderr: "" };
    if (ttl(args) === 1) throw failed(1, "From 192.0.2.1 icmp_seq=1 Time to live exceeded\n");
    if (ttl(args) === 2) throw failed(1, "1 packets transmitted, 0 received, 100% packet loss\n");
    return { stdout: "64 bytes from 198.51.100.7: icmp_seq=1 ttl=60 time=12 ms\n", stderr: "" };
  });
  expect((await test("198.51.100.7")).json()).toEqual({
    address: "198.51.100.7", sent: 4, received: 4, averageMs: 12.4,
    hops: ["192.0.2.1", null, "198.51.100.7"],
  });
});

it("reports silence as no reply, without inventing hops", async () => {
  const test = await setup(async (_, args) => {
    if (args.includes("-t") && ttl(args) === 1) throw failed(1, "From 192.0.2.1 icmp_seq=1 Time to live exceeded\n");
    // The gateway's own "unreachable" notice is not a hop.
    throw failed(1, "From 192.0.2.9 icmp_seq=1 Destination Host Unreachable\n4 packets transmitted, 0 received, +4 errors, 100% packet loss\n");
  });
  expect((await test("198.51.100.7")).json()).toEqual({
    address: "198.51.100.7", sent: 4, received: 0, averageMs: null, hops: ["192.0.2.1"],
  });
});

it("says when there is no route, and never calls a broken ping an outage", async () => {
  const none = await setup(async () => { throw failed(2, "", "ping: connect: Network is unreachable\n"); });
  const res = await none("198.51.100.7");
  expect(res.statusCode).toBe(409);
  expect(res.json().message).toMatch(/no route/i);
  const broken = await setup(async () => { throw Object.assign(Error("spawn ping ENOENT"), { code: "ENOENT" }); });
  expect((await broken("198.51.100.7")).statusCode).toBe(500);
});

it("refuses anything that is not a plain address or name, before running a command", async () => {
  let ran = 0;
  const test = await setup(async () => { ran++; return { stdout: "", stderr: "" }; });
  for (const target of ["-f", "8.8.8.8 -f", "a;reboot", "http://example.com", "", 5, "224.0.0.1", "255.255.255.255", "0.0.0.0"])
    expect((await test(target)).statusCode, String(target)).toBe(400);
  expect(ran).toBe(0);
});

it("runs one test at a time", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const test = await setup(async () => { await gate; return { stdout: "4 packets transmitted, 4 received\n", stderr: "" }; });
  const first = test("198.51.100.7");
  await new Promise((r) => setTimeout(r, 50));
  expect((await test("198.51.100.8")).statusCode).toBe(409);
  release();
  expect((await first).statusCode).toBe(200);
  expect((await test("198.51.100.8")).statusCode).toBe(200);
});

it("does not pretend to test the network in the simulator", async () => {
  const test = await setup(async () => ({ stdout: "", stderr: "" }), true);
  expect((await test("198.51.100.7")).statusCode).toBe(409);
});
