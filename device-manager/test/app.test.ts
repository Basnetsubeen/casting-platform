import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Monitor } from "../src/monitor.js";
import type { CommandRunner } from "../src/runner.js";
import { DeviceStore } from "../src/store.js";
import type { Adapter } from "../src/adapters/index.js";

/** Ping answers for 10.0.0.x where x < 100; everything else is "down". */
const runner: CommandRunner = {
  async run(cmd, args) {
    const ip = args[args.length - 1];
    const up = cmd === "ping" && Number(ip.split(".")[3]) < 100;
    return { code: up ? 0 : 1, stdout: Buffer.from(up ? "time=1.2 ms" : ""), stderr: "", timedOut: false, missing: false };
  },
};

const calls: string[] = [];
const fakeAdapter: Adapter = {
  id: "adb",
  label: "Fake ADB",
  appliesTo: (d) => d.platform === "android-tv",
  actions: () => [{ id: "reboot", label: "Reboot", description: "Restart", disruptive: true }],
  async probe(device) {
    const authorized = device.ip !== "10.0.0.7";
    return {
      checks: [{ id: "adb-auth", label: "ADB authorisation", ok: authorized, detail: "", hint: authorized ? undefined : "Accept the prompt" }],
      info: authorized ? { model: "DVB93" } : {},
      state: { adbState: authorized ? "authorized" : "unauthorized" },
    };
  },
  async run(device, action) {
    calls.push(`${device.ip}:${action}`);
    return { ok: true, message: "Reboot requested." };
  },
};

function setup() {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "dm-")), "devices.json");
  const store = new DeviceStore(file);
  const monitor = new Monitor(store, { runner, adbPath: "adb" }, [fakeAdapter]);
  const app = buildApp({
    store,
    monitor,
    logger: false,
    discover: async () => [{ name: "Room 321 TV", model: "Chromecast", ip: "10.0.0.9", castId: "c9", port: 8009, instance: "x" }],
  });
  return { app, store, file };
}

describe("device API", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
    calls.length = 0;
  });

  it("adds, lists, resolves and persists devices", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/devices",
      payload: { ip: "10.0.0.5", platform: "android-tv", kind: "tv", roomNumber: "321", mac: "aa-bb-cc-dd-ee-ff" },
    });
    expect(res.statusCode).toBe(201);
    const created = res.json();
    expect(created).toMatchObject({ name: "Room 321 TV", brand: "Android TV", castBuiltIn: true, mac: "AA:BB:CC:DD:EE:FF" });

    const byRoom = await ctx.app.inject({ method: "GET", url: "/devices/321" });
    expect(byRoom.json().id).toBe(created.id);

    const list = await ctx.app.inject({ method: "GET", url: "/devices?q=aa:bb" });
    expect(list.json()).toHaveLength(1);

    const onDisk = JSON.parse(readFileSync(ctx.file, "utf8"));
    expect(onDisk.devices).toHaveLength(1);
  });

  it("rejects bad input and duplicates", async () => {
    expect((await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0", platform: "android-tv", kind: "tv" } })).statusCode).toBe(400);
    await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0.5", platform: "chromecast", kind: "cast-dongle" } });
    const dup = await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0.5", platform: "chromecast", kind: "cast-dongle" } });
    expect(dup.statusCode).toBe(409);
  });

  it("derives status, learns facts and logs transitions", async () => {
    const ok = (await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0.5", platform: "android-tv", kind: "tv" } })).json();
    const bad = (await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0.7", platform: "android-tv", kind: "tv" } })).json();
    const off = (await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0.200", platform: "generic", kind: "stb" } })).json();

    const r1 = (await ctx.app.inject({ method: "POST", url: `/devices/${ok.id}/refresh` })).json();
    expect(r1.state.status).toBe("online");
    expect(r1.model).toBe("DVB93");

    const diag = (await ctx.app.inject({ method: "POST", url: `/devices/${bad.id}/diagnostics` })).json();
    expect(diag.device.state.status).toBe("degraded");
    expect(diag.nextStep).toBe("Accept the prompt");

    const r3 = (await ctx.app.inject({ method: "POST", url: `/devices/${off.id}/refresh` })).json();
    expect(r3.state.status).toBe("offline");

    const summary = (await ctx.app.inject({ method: "GET", url: "/summary" })).json();
    expect(summary.byStatus).toMatchObject({ online: 1, degraded: 1, offline: 1 });

    const events = (await ctx.app.inject({ method: "GET", url: `/devices/${bad.id}/events` })).json();
    expect(events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(["status", "diagnostic", "device"]));
  });

  it("runs supported actions, refuses unsupported ones and attributes the actor", async () => {
    const tv = (await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0.5", platform: "android-tv", kind: "tv" } })).json();
    const stb = (await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0.6", platform: "generic", kind: "stb" } })).json();

    const run = await ctx.app.inject({ method: "POST", url: `/devices/${tv.id}/actions/adb:reboot`, headers: { "x-actor": "admin" } });
    expect(run.statusCode).toBe(200);
    expect(calls).toEqual(["10.0.0.5:reboot"]);

    const unsupported = await ctx.app.inject({ method: "POST", url: `/devices/${stb.id}/actions/reboot` });
    expect(unsupported.statusCode).toBe(400);

    const bulk = (await ctx.app.inject({ method: "POST", url: "/devices/bulk", payload: { ids: [tv.id, stb.id], action: "reboot" } })).json();
    expect(bulk.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false]);

    const events = (await ctx.app.inject({ method: "GET", url: `/devices/${tv.id}/events` })).json();
    expect(events.some((e: { message: string }) => e.message.includes("(admin)"))).toBe(true);
  });

  it("marks discovered devices that are already in the inventory", async () => {
    await ctx.app.inject({ method: "POST", url: "/devices", payload: { ip: "10.0.0.9", platform: "chromecast", kind: "cast-dongle" } });
    const found = (await ctx.app.inject({ method: "POST", url: "/discover" })).json();
    expect(found[0].deviceId).toBeTruthy();
  });
});
