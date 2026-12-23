import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { Identity } from "../src/identify.js";
import { Monitor } from "../src/monitor.js";
import type { CommandRunner } from "../src/runner.js";
import { parseArp, Setup, type Sighting } from "../src/setup.js";
import { DeviceStore } from "../src/store.js";

const pinged: string[] = [];
const runner: CommandRunner = {
  async run(_cmd, args) {
    pinged.push(args[args.length - 1]);
    return { code: 0, stdout: Buffer.from("time=1 ms"), stderr: "", timedOut: false, missing: false };
  },
};
const TV = "AA:BB:CC:00:00:01";
const OTHER = "AA:BB:CC:00:00:02";

async function make() {
  const store = new DeviceStore(path.join(mkdtempSync(path.join(tmpdir(), "dm-")), "devices.json"));
  const monitor = new Monitor(store, { runner, adbPath: "adb" }, []);
  const net = { seen: [] as Sighting[], guest: ["10.10.20.0/24"] as string[] | null, ids: {} as Record<string, Identity>, asked: [] as string[], now: Date.parse("2026-12-23T10:00:00Z") };
  const setup = new Setup(store, monitor, {
    sightings: async () => net.seen,
    identify: async (ip) => (net.asked.push(ip), net.ids[ip] ?? {}),
    guestNetworks: async () => net.guest,
    now: () => net.now,
  });
  const app = buildApp({ store, monitor, setup, logger: false });
  const post = (url: string, payload: object = {}) => app.inject({ method: "POST", url, payload });
  await app.inject({ method: "PATCH", url: "/setup", payload: { networks: ["10.10.30.0/24"] } });
  return { store, net, setup, app, post, monitor, expectTv: (o: object = {}) => post("/setup/expected", { items: [{ roomNumber: "1401", kind: "tv", mac: TV, ...o }] }) };
}

describe("automatic device setup", () => {
  let t: Awaited<ReturnType<typeof make>>;
  beforeEach(async () => { t = await make(); pinged.length = 0; });

  it("puts an expected TV in its room with its details when it joins", async () => {
    expect((await t.expectTv({ mac: "aa-bb-cc-00-00-01" })).json()).toMatchObject({ added: 1, errors: [] });
    t.net.seen = [{ ip: "10.10.30.21", mac: TV }];
    t.net.ids["10.10.30.21"] = { platform: "samsung-tizen", kind: "tv", brand: "Samsung", model: "HG50", firmware: "T-1", castBuiltIn: false };
    await t.setup.sweep();
    expect(t.store.devices()).toMatchObject([{ name: "Room 1401 TV", roomNumber: "1401", ip: "10.10.30.21", mac: TV, platform: "samsung-tizen", brand: "Samsung", model: "HG50", firmware: "T-1", placed: true }]);
    expect(await t.setup.view()).toMatchObject({ expected: [], arrivals: [] });
    expect(t.store.events().some((e) => /Set up automatically for room 1401/.test(e.message))).toBe(true);
  });

  it("matches a serial number the TV reports", async () => {
    await t.expectTv({ mac: undefined, serial: "0abc 123x" });
    t.net.seen = [{ ip: "10.10.30.21", mac: OTHER }];
    t.net.ids["10.10.30.21"] = { platform: "philips", serial: "0ABC123X" };
    await t.setup.sweep();
    expect(t.store.devices()).toMatchObject([{ roomNumber: "1401", serial: "0ABC123X", mac: OTHER }]);
  });

  it("lists an unknown device and gives it no room until staff choose one", async () => {
    await t.expectTv();
    t.net.seen = [{ ip: "10.10.30.50", mac: OTHER }];
    await t.setup.sweep();
    expect(t.store.devices()).toEqual([]);
    const [a] = (await t.setup.view()).arrivals;
    expect(a).toMatchObject({ ip: "10.10.30.50", mac: OTHER });
    expect((await t.post(`/setup/arrivals/${a.id}/assign`, { roomNumber: "1402", kind: "tv" })).statusCode).toBe(201);
    expect(t.store.devices()).toMatchObject([{ roomNumber: "1402", mac: OTHER }]);
    expect((await t.setup.view()).arrivals).toEqual([]);
  });

  it("does not set up a device whose serial differs from the one entered", async () => {
    await t.expectTv({ serial: "GOOD1234" });
    t.net.seen = [{ ip: "10.10.30.21", mac: TV }];
    t.net.ids["10.10.30.21"] = { serial: "EVIL1234" };
    await t.setup.sweep();
    expect(t.store.devices()).toEqual([]);
    expect((await t.setup.view()).arrivals[0].problem).toMatch(/serial number.*1401/i);
  });

  it("never looks at guest networks or networks staff did not choose", async () => {
    t.net.seen = [{ ip: "10.10.20.9", mac: TV }, { ip: "192.168.1.4", mac: OTHER }];
    await t.setup.sweep();
    expect(t.net.asked).toEqual([]);
    expect((await t.setup.view()).arrivals).toEqual([]);
    for (const n of ["10.10.20.0/24", "10.10.0.0/16", "8.8.8.0/24", "0.0.0.0/0", "10.10.30.0/40"])
      expect((await t.app.inject({ method: "PATCH", url: "/setup", payload: { networks: [n] } })).statusCode).toBe(400);
  });

  it("stops when the guest network settings can't be read, or later cover a chosen network", async () => {
    t.net.seen = [{ ip: "10.10.30.21", mac: TV }];
    t.net.guest = null;
    await t.setup.sweep();
    t.net.guest = ["10.10.30.0/24"];
    await t.setup.sweep();
    expect(t.net.asked).toEqual([]);
    expect((await t.setup.view()).problem).toBeTruthy();
  });

  it("follows a changed address and never controls whichever TV took the old one", async () => {
    const a = await t.monitor.create({ kind: "tv", platform: "generic", ip: "10.10.30.21", mac: TV, roomNumber: "1401" });
    const b = await t.monitor.create({ kind: "tv", platform: "generic", ip: "10.10.30.22", mac: OTHER, roomNumber: "1402" });
    t.net.seen = [{ ip: "10.10.30.21", mac: OTHER }];
    await t.setup.sweep();
    expect(t.store.get(b.id)).toMatchObject({ ip: "10.10.30.21" });
    pinged.length = 0;
    expect((await t.monitor.refresh(a.id)).state.status).toBe("offline");
    expect(pinged).toEqual([]);
    await expect(t.monitor.runAction(a.id, "reboot", {})).resolves.toMatchObject({ ok: false });
    t.net.seen = [{ ip: "10.10.30.21", mac: OTHER }, { ip: "10.10.30.40", mac: TV }];
    await t.setup.sweep();
    expect((await t.monitor.refresh(a.id))).toMatchObject({ ip: "10.10.30.40", previousIp: "10.10.30.21", state: { status: "online" } });
  });

  it("follows two TVs that swapped addresses", async () => {
    const a = await t.monitor.create({ kind: "tv", platform: "generic", ip: "10.10.30.21", mac: TV });
    const b = await t.monitor.create({ kind: "tv", platform: "generic", ip: "10.10.30.22", mac: OTHER });
    t.net.seen = [{ ip: "10.10.30.22", mac: TV }, { ip: "10.10.30.21", mac: OTHER }];
    await t.setup.sweep();
    expect([t.store.get(a.id), t.store.get(b.id)]).toMatchObject([{ ip: "10.10.30.22" }, { ip: "10.10.30.21" }]);
    expect([t.store.get(a.id)?.addressLost, t.store.get(b.id)?.addressLost]).toEqual([undefined, undefined]);
  });

  it("stays at the present address while an old entry for the same TV lingers, then moves when it is gone", async () => {
    const a = await t.monitor.create({ kind: "tv", platform: "generic", ip: "10.10.30.21", mac: TV });
    for (const seen of [["10.10.30.40", "10.10.30.21"], ["10.10.30.21", "10.10.30.40"]]) {
      t.net.seen = seen.map((ip) => ({ ip, mac: TV }));
      await t.setup.sweep();
      expect(t.store.get(a.id)?.ip).toBe("10.10.30.21");
    }
    t.net.seen = [{ ip: "10.10.30.40", mac: TV }];
    await t.setup.sweep();
    expect(t.store.get(a.id)?.ip).toBe("10.10.30.40");
  });

  it("stops controlling an address once a stranger has it, but only if the TV's own number was seen on the network", async () => {
    const a = await t.monitor.create({ kind: "tv", platform: "generic", ip: "10.10.30.21", mac: TV, roomNumber: "1401" });
    // A TV can report its Wi-Fi number while using its cable, so a difference alone proves nothing.
    t.net.seen = [{ ip: "10.10.30.21", mac: OTHER }];
    await t.setup.sweep();
    expect(t.store.get(a.id)?.addressLost).toBeUndefined();
    t.net.seen = [{ ip: "10.10.30.21", mac: TV }];
    await t.setup.sweep();
    t.net.seen = [{ ip: "10.10.30.21", mac: OTHER }];
    await t.setup.sweep();
    expect(t.store.get(a.id)?.addressLost).toBe(true);
    await expect(t.monitor.runAction(a.id, "reboot", {})).resolves.toMatchObject({ ok: false });
  });

  it("reads details later when a TV was still starting", async () => {
    await t.expectTv();
    t.net.seen = [{ ip: "10.10.30.21", mac: TV }];
    await t.setup.sweep();
    expect(t.store.devices()).toMatchObject([{ platform: "generic", detailsPending: true }]);
    await t.setup.sweep();
    t.net.ids["10.10.30.21"] = { platform: "lg-webos", brand: "LG", model: "55US" };
    await t.setup.sweep();
    expect(t.net.asked).toHaveLength(2);
    expect(t.store.devices()[0].platform).toBe("generic");
    t.net.now += 11 * 60_000;
    await t.setup.sweep();
    expect(t.store.devices()).toMatchObject([{ platform: "lg-webos", brand: "LG", model: "55US" }]);
    expect(t.store.devices()[0].detailsPending).toBeUndefined();
  });

  it("matches a device that was already waiting when staff add it, and stays quiet about ignored ones", async () => {
    t.net.seen = [{ ip: "10.10.30.21", mac: TV }, { ip: "10.10.30.50", mac: OTHER }];
    await t.setup.sweep();
    const other = (await t.setup.view()).arrivals.find((a) => a.mac === OTHER)!;
    await t.post(`/setup/arrivals/${other.id}/ignore`, { ignored: true });
    await t.expectTv();
    await t.setup.sweep();
    expect(t.store.devices()).toHaveLength(1);
    expect((await t.setup.view()).arrivals).toMatchObject([{ mac: OTHER, ignored: true }]);
  });

  it("refuses rows without a number, bad numbers and duplicates, and keeps the good ones", async () => {
    const res = await t.post("/setup/expected", { items: [
      { roomNumber: "1401", kind: "tv", mac: TV },
      { roomNumber: "1402", kind: "tv", mac: TV },
      { roomNumber: "1403", kind: "tv" },
      { roomNumber: "1404", kind: "tv", mac: "nope" },
      { roomNumber: "", kind: "tv", serial: "ABCD1234" },
    ] });
    expect(res.json()).toMatchObject({ added: 1, errors: [{ row: 2 }, { row: 3 }, { row: 4 }, { row: 5 }] });
  });

  it("limits how many unknown devices are kept and read at once", async () => {
    const mac = (i: number) => "AA:00:00:00:" + [i >> 8, i & 255].map((n) => n.toString(16).padStart(2, "0")).join(":").toUpperCase();
    await t.app.inject({ method: "PATCH", url: "/setup", payload: { networks: ["10.11.0.0/16"] } });
    t.net.seen = Array.from({ length: 900 }, (_, i) => ({ ip: `10.11.${i >> 8}.${i & 255}`, mac: mac(i) }));
    await t.setup.sweep();
    expect((await t.setup.view()).arrivals.length).toBeLessThanOrEqual(500);
    expect(t.net.asked.length).toBeLessThanOrEqual(40);
  });
});

it("keeps firmware current after a TV updates itself", async () => {
  const store = new DeviceStore(path.join(mkdtempSync(path.join(tmpdir(), "dm-")), "devices.json"));
  let firmware = "1.0";
  const monitor = new Monitor(store, { runner, adbPath: "adb" }, [{ id: "vendor", label: "x", appliesTo: () => true, actions: () => [], probe: async () => ({ checks: [], info: { firmware, model: "New" } }), run: async () => ({ ok: true, message: "" }) }]);
  const d = await monitor.create({ kind: "tv", platform: "generic", ip: "10.0.0.5", model: "Typed" });
  await monitor.refresh(d.id);
  firmware = "2.0";
  expect(await monitor.refresh(d.id)).toMatchObject({ firmware: "2.0", model: "Typed" });
  expect(store.events().some((e) => e.message === "Firmware changed from 1.0 to 2.0.")).toBe(true);
});

it("reads only complete entries from the network table", () => {
  const table = `IP address       HW type     Flags       HW address            Mask     Device
10.10.30.21      0x1         0x2         aa:bb:cc:00:00:01     *        vlan30
10.10.30.22      0x1         0x0         00:00:00:00:00:00     *        vlan30
garbage`;
  expect(parseArp(table)).toEqual([{ ip: "10.10.30.21", mac: TV }]);
});
