import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Monitor } from "../src/monitor.js";
import { Places } from "../src/places.js";
import { DeviceStore } from "../src/store.js";

const DAY = 86_400_000, MIN = 60_000;
type At = { equipment: string; name: string; port: string; label: string; devices: number; live: boolean; through?: string };
const socket = (port: string, o: Partial<At> = {}): At => ({ equipment: "sw1", name: "Floor 12 switch", port, label: "", devices: 1, live: true, ...o });

async function hotel() {
  const dir = mkdtempSync(path.join(tmpdir(), "places-")), store = new DeviceStore(path.join(dir, "devices.json"));
  await store.load();
  const monitor = new Monitor(store, { runner: { run: async () => { throw new Error("no commands here"); } }, adbPath: "adb" }, []);
  const at = new Map<string, At>(), clock = { now: Date.parse("2026-12-01T10:00:00Z") };
  const make = () => new Places(path.join(dir, "places.json"), store, monitor, { nearest: (mac) => at.get(mac.toUpperCase()) }, () => clock.now);
  let places = make();
  await places.load();
  let n = 0;
  const tv = async (roomNumber: string, port?: string, o?: Partial<At>) => {
    const mac = `02:00:00:00:00:${(++n).toString(16).padStart(2, "0")}`.toUpperCase();
    const d = await monitor.create({ name: `Room ${roomNumber} TV`, kind: "tv", platform: "lg-webos", brand: "LG", castBuiltIn: false, ip: `10.10.30.${n}`, mac, roomNumber }, "test");
    if (port) at.set(mac, socket(port, o));
    return { id: d.id, mac };
  };
  const pass = async (ms: number, every = 5 * MIN) => { for (let t = 0; t < ms; t += every) { clock.now += every; await places.check(); } };
  return { store, monitor, at, clock, tv, pass, get places() { return places; }, restart: async () => { places = make(); await places.load(); } };
}

describe("TVs in the wrong room", () => {
  it("learns which room a socket serves, and tells when two TVs were swapped", async () => {
    const h = await hotel(), a = await h.tv("1205", "gi5"), b = await h.tv("1207", "gi7");
    await h.pass(4 * DAY, 6 * 60 * MIN);
    expect(h.places.view()).toEqual([]);
    h.at.set(a.mac, socket("gi7")); h.at.set(b.mac, socket("gi5"));
    await h.pass(5 * MIN);
    expect(h.places.view()).toEqual([]); // one reading can be an old table in the switch
    await h.pass(5 * MIN);
    expect(h.places.view()).toMatchObject([{ device: a.id, room: "1205", seems: "1207", by: "usual", socket: "gi7", equipment: "sw1" }, { device: b.id, room: "1207", seems: "1205" }]);
    await h.restart();
    expect(h.places.view()).toHaveLength(2);
    h.at.set(a.mac, socket("gi5")); h.at.set(b.mac, socket("gi7"));
    await h.pass(5 * MIN);
    expect(h.places.view()).toEqual([]);
  });

  it("knows it at once when the switch names the room", async () => {
    const h = await hotel(), a = await h.tv("1205", "gi7", { label: "Room 1207" });
    await h.tv("1207", "gi9", { label: "1207-TV" });
    await h.tv("101", "gi1", { label: "VLAN 1207" });
    await h.pass(10 * MIN);
    expect(h.places.view()).toMatchObject([{ device: a.id, seems: "1207", by: "label" }]);
    expect(h.places.view()).toHaveLength(1);
  });

  it("stays quiet about sockets it can't be sure of", async () => {
    const h = await hotel(), a = await h.tv("1205", "gi5"), b = await h.tv("1207", "gi7"), c = await h.tv("1209", "gi9");
    await h.pass(DAY, 6 * 60 * MIN);
    h.at.set(a.mac, socket("gi7")); h.at.set(b.mac, socket("gi5")); // too early to know a socket
    await h.pass(10 * MIN);
    expect(h.places.view()).toEqual([]);
    await h.pass(4 * DAY, 6 * 60 * MIN);
    h.at.delete(a.mac);
    for (const how of [{ devices: 30 }, { through: "Access point 3" }, { live: false }]) { h.at.set(c.mac, socket("gi7", how)); await h.pass(15 * MIN); expect(h.places.view()).toEqual([]); }
    // Two rooms on one socket: a small switch in between that nobody can read.
    h.at.set(a.mac, socket("gi7", { devices: 2 })); h.at.set(c.mac, socket("gi7", { devices: 2 }));
    await h.pass(15 * MIN);
    expect(h.places.view()).toEqual([]);
  });

  it("leaves a TV on Wi-Fi alone, since it can roam", async () => {
    const h = await hotel(), a = await h.tv("1205", "gi7", { label: "Room 1207" });
    await h.store.mutate((d) => { d.devices.find((x) => x.id === a.id)!.state.wifiSignal = -55; });
    await h.pass(15 * MIN);
    expect(h.places.view()).toEqual([]);
  });

  it("believes staff who give a TV another room where it stands", async () => {
    const h = await hotel(), a = await h.tv("1205", "gi5");
    await h.pass(4 * DAY, 6 * 60 * MIN);
    await h.monitor.update(a.id, { roomNumber: "1206" }, "test");
    await h.pass(15 * MIN);
    expect(h.places.view()).toEqual([]);
  });

  it("keeps the warning while the TV is off, and drops it with the TV", async () => {
    const h = await hotel(), a = await h.tv("1205", "gi7", { label: "Room 1207" });
    await h.pass(10 * MIN);
    h.at.delete(a.mac);
    await h.pass(DAY, 6 * 60 * MIN);
    expect(h.places.view()).toHaveLength(1);
    await h.monitor.remove(a.id, "test");
    expect(h.places.view()).toEqual([]);
  });

  it("moves the TV to that room, or never asks again, as staff answer", async () => {
    const h = await hotel(), a = await h.tv("1205", "gi7", { label: "Room 1207" }), b = await h.tv("1210", "gi8", { label: "Room 1211" });
    await h.pass(10 * MIN);
    const app = buildApp({ store: h.store, monitor: h.monitor, places: h.places, logger: false });
    expect((await app.inject({ url: "/places" })).json().wrong).toHaveLength(2);
    expect((await app.inject({ method: "POST", url: `/places/${a.id}`, payload: { answer: "perhaps" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/places/nobody", payload: { answer: "move" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/places/${a.id}`, headers: { "x-actor": "console:sam" }, payload: { answer: "move" } })).statusCode).toBe(200);
    expect(h.store.get(a.id)).toMatchObject({ roomNumber: "1207", name: "Room 1207 TV" });
    await app.inject({ method: "POST", url: `/places/${b.id}`, payload: { answer: "keep" } });
    await h.pass(DAY, 6 * 60 * MIN);
    await h.restart();
    await h.pass(15 * MIN);
    expect(h.places.view()).toEqual([]);
    expect(h.store.get(b.id)).toMatchObject({ roomNumber: "1210" });
  });
});
