import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../src/app.js";
import { Monitor, Refused } from "../src/monitor.js";
import type { CommandRunner } from "../src/runner.js";

let root: string, now: number, m: Monitor;
const calls: string[] = [];
let gateway: Record<string, unknown>;
const posts: unknown[] = [];
let reachable: boolean;
const put = async (path: string, text: string) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); };
const link = async (id: string, up: boolean, change: Record<string, string | number> = {}) => {
  const files = { ifindex: 7, address: "02:00:00:00:00:01", carrier: up ? 1 : 0, speed: up ? 1000 : -1, duplex: "full", carrier_changes: 1,
    "statistics/rx_errors": 0, "statistics/tx_errors": 0, "statistics/rx_packets": 1000, "statistics/rx_bytes": 5000, "statistics/tx_bytes": 5000, ...change };
  for (const [k, v] of Object.entries(files)) await put(`sys/class/net/${id}/${k}`, String(v) + "\n");
};
const runner: CommandRunner = { run: async (cmd, args) => {
  calls.push([cmd, ...args].join(" "));
  const out = args.includes("neigh") ? '[{"dst":"10.10.20.31","dev":"port2","state":["REACHABLE"]},{"dst":"10.10.20.32","dev":"port2","state":["FAILED"]},{"dst":"10.10.30.4","dev":"vlan30","state":["STALE"]}]'
    : args.includes("default") ? '[{"dst":"default","gateway":"192.0.2.1","dev":"port1"}]' : "";
  return { code: args[0] === "-p" ? 1 : 0, stdout: Buffer.from(out), stderr: "", timedOut: false, missing: false };
} };
const make = () => new Monitor({ root, stateDir: join(root, "state"), now: () => now, runner,
  gateway: async (body) => { if (body) posts.push(body); return { status: 200, body: gateway }; },
  inspection: async () => null, pair: async () => null, connect: async () => reachable ? 12 : null, resolve: async () => reachable });
const report = () => put("var/lib/casting-monitor/status.json", JSON.stringify({ at: now / 1000 - 5, services: { backend: { ok: true } }, resources: { confirmed: true, release: "1.2.3" }, security: { firewall: "drop", changed: 0, suspicious: 0 } }));
const later = async (ms: number) => { now += ms; await report(); await m.tick(); };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "device-"));
  now = 1_800_000_000_000; reachable = true; calls.length = posts.length = 0;
  const role = (portId: string, r: string, extra = {}) => ({ portId, interfaceName: portId, role: r, vlanIds: [], ...extra });
  gateway = { base: "b1", pending: null, config: { ports: [role("port1", "WAN"), role("port2", "HOTSPOT"), role("port3", "VLAN_TRUNK", { vlanIds: [30] }), role("port6", "MGMT")] } };
  await put("proc/uptime", "90000.5 1\n");
  for (const p of ["port1", "port2", "port3"]) await link(p, true);
  await link("port6", false);
  await report();
  m = make();
  await m.start();
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("device monitor", () => {
  test("shows each port, what it is for and how many devices use it", async () => {
    const s = m.status();
    expect(s.light).toMatchObject({ state: "healthy", label: "Healthy" });
    expect(s.ports.map((p) => [p.id, p.role, p.light, p.devices])).toEqual([["port1", "WAN", "ok", 0], ["port2", "HOTSPOT", "ok", 1], ["port3", "VLAN_TRUNK", "ok", 1], ["port6", "MGMT", "off", 0]]);
    expect(JSON.stringify(s)).not.toMatch(/10\.10\.|02:00:00/);
  });

  test("says when the power went or the device froze, and stays quiet about a restart someone asked for", async () => {
    const boot = (id: string, up: number) => Promise.all([put("proc/sys/kernel/random/boot_id", id + "\n"), put("proc/uptime", up + " 1\n")]);
    const again = async (off: number) => { now += off; await report(); m = make(); await m.start(); return m.status().problems.find((p) => p.id === "stopped"); };
    await boot("one", 90_000); await again(0);
    // The service restarting on its own is nothing.
    expect(await again(60_000)).toBeUndefined();
    await boot("two", 60);
    const cut = await again(13 * 60_000);
    expect(cut).toMatchObject({ level: "attention" });
    expect(m.status().stopped).toMatchObject({ minutes: 12, froze: false });
    expect(m.history().some((h) => h.text.includes("off for up to 12 min"))).toBe(true);
    await later(61 * 60_000);
    expect(m.status().problems).toEqual([]);
    await m.goodbye(); await boot("three", 60);
    const before = m.history().length;
    expect(await again(5 * 60_000)).toBeUndefined();
    expect(m.history().slice(0, m.history().length - before).some((h) => h.text.includes("off for"))).toBe(false);
    await boot("four", 60); await put("sys/class/watchdog/watchdog0/bootstatus", "32\n"); await put("sys/class/watchdog/watchdog0/identity", "iTCO_wdt\n");
    expect((await again(5 * 60_000))!.what).toContain("froze");
    expect(m.status().watchdog).toBe(true);
  });

  test("notes a planned stop even while another save is still on its way to a slow disk", async () => {
    const saved = async () => JSON.parse(await readFile(join(root, "state/state.json"), "utf8")).alive;
    await put("proc/sys/kernel/random/boot_id", "one\n"); m = make(); await m.start();
    for (let i = 0; i < 20; i++) {
      m = make(); await m.start();
      await Promise.all([m.restart(), m.goodbye()]);
      expect(await saved()).toMatchObject({ boot: "one", asked: true });
    }
  });

  test("notes a planned stop that comes while it is still starting", async () => {
    const saved = async () => (JSON.parse(await readFile(join(root, "state/state.json"), "utf8")) as { alive: unknown }).alive;
    await put("proc/sys/kernel/random/boot_id", "one\n");
    m = make();
    await Promise.all([m.start(), m.goodbye()]);
    expect(await saved()).toMatchObject({ boot: "one", asked: true });
  });

  test("remembers which ports had a cable, across a restart, and keeps a timeline", async () => {
    m = make();
    await link("port3", false);
    await m.start();
    expect(m.status().light.state).toBe("fault");
    await link("port3", true);
    await later(10_000);
    expect(m.status().light.state).toBe("healthy");
    const events = m.history().map((h) => h.text);
    expect(events.slice(0, 2)).toEqual(["Light: Healthy", "Port 3: Connected at 1 Gbps"]);
  });

  test("a port given a new job starts fresh", async () => {
    (gateway.config as { ports: { role: string }[] }).ports[2].role = "IPTV";
    await link("port3", false);
    await later(10_000);
    expect(m.status().ports[2]).toMatchObject({ light: "off", text: "No cable yet", mbpsIn: null, mbpsOut: null });
  });

  test("calls the internet down only after two failed checks", async () => {
    reachable = false;
    await later(30_000);
    expect(m.status().light.state).toBe("healthy");
    await later(30_000);
    expect(m.status().light.state).toBe("offline");
    reachable = true;
    await later(30_000);
    expect(m.status().light.state).toBe("healthy");
  });

  test("a gateway that doesn't answer is unknown, never healthy", async () => {
    m = new Monitor({ root, stateDir: join(root, "none"), now: () => now, runner, gateway: async () => { throw Error("gone"); }, inspection: async () => null, pair: async () => null, connect: async () => 5, resolve: async () => true });
    await m.start();
    expect(m.status().light.state).toBe("unknown");
  });

  test("find this device blinks for a while, then stops by itself", async () => {
    await m.locate(5);
    expect(m.status().light.state).toBe("locate");
    await later(6 * 60_000);
    expect(m.status().light.state).toBe("healthy");
    await expect(m.locate(1, "port2")).rejects.toThrow(/can’t blink/);
    await expect(m.locate(1, "port9; reboot")).rejects.toThrow(Refused);
    expect(calls.some((c) => c.includes("reboot"))).toBe(false);
  });

  test("the PIN is stored scrambled, and guessing locks it", async () => {
    await expect(m.resetNetwork("482913")).rejects.toThrow(/No PIN is set/);
    await expect(m.setPin("1234")).rejects.toThrow(Refused);
    await m.setPin("482913");
    expect(await readFile(join(root, "state/state.json"), "utf8")).not.toContain("482913");
    for (let i = 0; i < 5; i++) await expect(m.resetNetwork("000000")).rejects.toThrow(/Wrong PIN/);
    await expect(m.resetNetwork("482913")).rejects.toThrow(/15 minutes/);
    m = make();
    await m.start();
    await expect(m.resetNetwork("482913")).rejects.toThrow(/15 minutes/);
    now += 16 * 60_000;
    gateway = { ...gateway, pending: { id: "c1", deadline: now + 120_000 }, base: "b2" };
    expect(await m.resetNetwork("482913")).toEqual({ id: "c1", deadline: now + 120_000 });
    expect(posts).toEqual([{ action: "factory", actor: "Console port", base: "b2" }]);
    await m.settleNetwork("482913", "c1", true);
    expect(posts[1]).toEqual({ action: "confirm", actor: "Console port", base: "b2", changeId: "c1" });
  });

  test("keeps a day of internet checks in ten-minute steps, across a restart", async () => {
    reachable = false;
    await later(30_000);
    reachable = true;
    await later(30_000);
    const first = m.status().internet.history;
    expect(first).toEqual([{ at: Math.floor((now - 60_000) / 600_000) * 600_000, checks: 3, failed: 1, ms: 12 }]);
    await later(600_000);
    m = make();
    await m.start();
    const kept = m.status().internet.history;
    expect(kept[0]).toEqual(first[0]);
    for (let i = 0; i < 150; i++) await later(600_000);
    const day = m.status().internet.history;
    expect(day).toHaveLength(144);
    expect(day[0].at).toBeGreaterThan(now - 25 * 3_600_000);
  });

  test("the internet test says where the path breaks", async () => {
    expect((await m.test()).map((s) => s.ok)).toEqual([true, true, true, true, true]);
    reachable = false;
    const steps = await m.test();
    expect(steps.map((s) => [s.name, s.ok])).toEqual([["Cable", true], ["Address from the provider", true], ["Provider’s modem", true], ["Internet", false], ["Website names", false]]);
  });
});

describe("control socket", () => {
  test("checks every value and never returns the PIN", async () => {
    const app = buildApp(m);
    const send = (method: "GET" | "POST" | "PUT", url: string, body?: object) => app.inject({ method, url, ...(body ? { payload: body } : {}) });
    expect((await send("GET", "/health")).json()).toEqual({ ok: true });
    expect((await send("PUT", "/pin", { pin: "482913" })).statusCode).toBe(200);
    const all = (await send("GET", "/status")).body + (await send("GET", "/history")).body;
    expect(all).not.toContain("482913");
    expect((await send("GET", "/status")).json().pinSet).toBe(true);
    expect((await send("POST", "/locate", { minutes: 500 })).statusCode).toBe(400);
    expect((await send("POST", "/locate", { minutes: 1, portId: "port2" })).statusCode).toBe(409);
    expect((await send("PUT", "/pin", { pin: "abc" })).statusCode).toBe(400);
    expect((await send("POST", "/network/reset", { pin: "000000" })).statusCode).toBe(409);
  });
});

describe("page on the management port", () => {
  const page = async (headers: Record<string, string>, url = "/", method: "GET" | "POST" = "GET") => {
    const { buildPage } = await import("../src/page.js");
    return buildPage(m, () => "10.254.254.1").inject({ method, url, headers, ...(method === "POST" ? { payload: { minutes: 1 } } : {}) });
  };
  test("answers only at its own address, so another website can't reach it through a browser", async () => {
    expect((await page({ host: "10.254.254.1" })).statusCode).toBe(200);
    expect((await page({ host: "evil.example" })).statusCode).toBe(403);
    expect((await page({ host: "10.254.254.1", origin: "http://evil.example" }, "/locate", "POST")).statusCode).toBe(403);
    expect((await page({ host: "10.254.254.1", origin: "http://10.254.254.1" }, "/locate", "POST")).statusCode).toBe(200);
  });
  test("refuses a visitor who arrived at another address of this device", async () => {
    const { buildPage } = await import("../src/page.js");
    expect((await buildPage(m, () => "10.10.20.1").inject({ url: "/", headers: { host: "10.254.254.1" } })).statusCode).toBe(403);
  });
  test("offers no way to change settings", async () => {
    for (const url of ["/pin", "/network/reset", "/restart"]) expect((await page({ host: "10.254.254.1" }, url, "POST")).statusCode).toBe(404);
  });
});

describe("the reset button", () => {
  test("asks for the erase before it restarts, and says who did it", async () => {
    await m.factoryReset();
    expect(await readFile(join(root, "state/factory-reset"), "utf8")).toBe("reset button\n");
    expect(calls).toContain("systemctl reboot");
    expect(m.state()).toBe("starting");
    expect(m.history()[0].text).toBe("Factory reset with the reset button");
  });
  test("a refused restart doesn’t leave an erase waiting for the next one", async () => {
    const stuck = new Monitor({ root, stateDir: join(root, "state"), now: () => now, gateway: async () => ({ status: 200, body: gateway }), inspection: async () => null, pair: async () => null, connect: async () => 1, resolve: async () => true,
      runner: { run: async () => ({ code: 1, stdout: Buffer.from(""), stderr: "", timedOut: false, missing: false }) } });
    await stuck.start();
    await expect(stuck.factoryReset()).rejects.toThrow(Refused);
    await expect(readFile(join(root, "state/factory-reset"))).rejects.toThrow();
    expect(stuck.state()).not.toBe("starting");
  });
  test("a plain restart erases nothing", async () => {
    await m.restart("reset button");
    await expect(readFile(join(root, "state/factory-reset"))).rejects.toThrow();
    expect(m.history()[0].text).toBe("Restarted with the reset button");
  });
});

describe("joined ports", () => {
  const port = (id: string) => m.status().ports.find((p) => p.id === id)!;
  const states = (second: string) => [{ ports: [{ portId: "port3", state: "working" }, { portId: "port4", state: second }] }];
  beforeEach(async () => {
    const config = gateway.config as { ports: Record<string, unknown>[] };
    config.ports[2].bond = { with: ["port4"], mode: "LACP" };
    config.ports.push({ portId: "port4", interfaceName: "port4", role: "SPARE", vlanIds: [] });
    gateway.joined = states("working");
    await link("port4", true);
    await later(10_000);
  });
  test("losing one cable needs attention but stops nothing", async () => {
    expect(port("port4")).toMatchObject({ role: "VLAN_TRUNK", light: "ok" });
    await link("port4", false);
    await later(10_000);
    expect(port("port4")).toMatchObject({ light: "lost", level: "attention", text: "No cable, or the other end is off. The joined port carries on" });
    expect(m.status().light.state).toBe("attention");
  });
  test("losing both is a fault", async () => {
    await link("port3", false); await link("port4", false);
    await later(10_000);
    expect(m.status().light.state).toBe("fault");
  });
  test("says when the switch side is not set up", async () => {
    gateway.joined = states("not-joined");
    await later(10_000);
    expect(port("port4")).toMatchObject({ light: "attention", text: "The switch hasn’t joined this port" });
  });
  test("passes updates on to the service that installs them, and says so when it is gone", async () => {
    const asked: unknown[] = [], app = buildApp(m, async (method, path, body) => { asked.push([method, path, body]); return path === "/restart" ? { status: 409, body: { message: "No update is waiting for a restart." } } : { status: 200, body: { step: "waiting" } }; });
    expect((await app.inject({ url: "/update" })).json()).toEqual({ step: "waiting" });
    await app.inject({ method: "POST", url: "/update", payload: { version: null } });
    expect((await app.inject({ method: "POST", url: "/update/restart" })).statusCode).toBe(409);
    expect(asked).toEqual([["GET", "/status", undefined], ["POST", "/offer", { version: null }], ["POST", "/restart", {}]]);
    expect((await buildApp(m).inject({ url: "/update" })).statusCode).toBe(503);
    expect((await buildApp(m, async () => { throw Error("gone"); }).inject({ url: "/update" })).statusCode).toBe(503);
  });
});
