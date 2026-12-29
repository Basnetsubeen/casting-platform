import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { allowed, castRules, CastLive, DEFAULT_RULES, loudest, nameOf, type CastRule } from "../src/cast-live.js";
import { decodeCastMessage, encodeCastMessage, NS, splitFrames } from "../src/castv2.js";
import { DeviceStore } from "../src/store.js";

const dir = mkdtempSync(join(tmpdir(), "cast-live-")), free = DEFAULT_RULES.everyone;
beforeAll(() => { execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=test", "-days", "1", "-keyout", join(dir, "k"), "-out", join(dir, "c")], { stdio: "ignore" }); });
const off: (() => unknown)[] = [];
afterEach(async () => { for (const f of off.splice(0)) await f(); });

/** A pretend Chromecast that behaves like a real one: it tells every sender about each change. */
async function receiver() {
  const unit = { loseStopReply: false, partial: false, app: null as string | null, level: 0.5, n: 0, asked: [] as string[], sockets: new Set<tls.TLSSocket>(), fixed: false };
  const say = () => unit.sockets.forEach((s) => s.write(encodeCastMessage({ sourceId: "receiver-0", destinationId: "*", namespace: NS.receiver, payload: JSON.stringify({ type: "RECEIVER_STATUS", requestId: 0, status: {
    applications: unit.partial ? undefined : [unit.app ? { appId: "X" + unit.app, displayName: unit.app, statusText: "Private title", sessionId: "s" + unit.n } : { appId: "E8C28D3C", isIdleScreen: true }], volume: { level: unit.level, muted: false, controlType: unit.fixed ? "fixed" : "attenuation" } } }) })));
  const server = tls.createServer({ key: readFileSync(join(dir, "k")), cert: readFileSync(join(dir, "c")) }, (s) => {
    unit.sockets.add(s); s.on("error", () => 0); s.on("close", () => unit.sockets.delete(s));
    let rest: Buffer = Buffer.alloc(0);
    s.on("data", (part) => { const r = splitFrames(Buffer.concat([rest, part])); rest = r.rest;
      for (const m of r.frames.map(decodeCastMessage)) { if (m.namespace !== NS.receiver) continue; const q = JSON.parse(m.payload); unit.asked.push(q.type);
        if (q.type === "STOP" && q.sessionId === "s" + unit.n) unit.app = null;
        if (unit.loseStopReply && q.type === "STOP") continue;
        if (q.type === "SET_VOLUME") unit.level = q.volume.level; say(); } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  off.push(() => { unit.sockets.forEach((s) => s.destroy()); server.close(); });
  return { unit, port: (server.address() as AddressInfo).port, open: (app: string) => { unit.app = app; unit.n++; say(); }, turn: (level: number) => { unit.level = level; say(); } };
}
async function hotel(rooms: string[], opts: { now?: () => number } = {}) {
  const store = new DeviceStore(join(mkdtempSync(join(tmpdir(), "cl-")), "devices.json")), units = await Promise.all(rooms.map(receiver));
  await store.mutate((d) => rooms.forEach((room, i) => d.devices.push({ id: room, name: "Room " + room, kind: "cast-dongle", platform: "chromecast", brand: "Google", roomNumber: room, ip: "127.0.0.1", castBuiltIn: false, createdAt: "", updatedAt: "", state: { status: "online", checks: [] } }) && i));
  const file = join(mkdtempSync(join(tmpdir(), "cl-")), "casting.json"), live = new CastLive(store, file, { port: (d) => units[rooms.indexOf(d.id)].port, ...opts });
  await live.load(); live.sync(); off.push(() => live.stop());
  await vi.waitFor(() => expect(live.view().devices.every((d) => d.live)).toBe(true));
  return { store, live, units, file };
}
const seen = (live: CastLive, room: string) => live.view().devices.find((d) => d.room === room)!;

describe("live casting", () => {
  it("knows at once what is cast, and keeps no title", async () => {
    const { live, units: [a], store } = await hotel(["101"]);
    expect(seen(live, "101").app).toBeNull();
    a.open("YouTube");
    await vi.waitFor(() => expect(seen(live, "101").app?.name).toBe("YouTube"));
    a.turn(0.3);
    await vi.waitFor(() => expect(seen(live, "101").volume?.level).toBe(30));
    expect(store.get("101")!.state.nowPlaying).toEqual({ appId: "XYouTube", title: "YouTube" });
    expect(JSON.stringify([live.view(), live.usage(1), store.devices()])).not.toContain("Private title");
  });
  it("closes an app that isn't allowed, only in the rooms the rule covers", async () => {
    const { live, units: [a, b], store } = await hotel(["101", "102"]);
    const rule: CastRule = { ...free, apps: { mode: "except", names: ["netflix"] } };
    await live.setRules({ ...DEFAULT_RULES, groups: [{ id: "g", name: "Kids club", rooms: ["101"], rule }] }, "dev");
    a.open("Netflix"); b.open("Netflix");
    await vi.waitFor(() => { expect(a.unit.app).toBeNull(); expect(seen(live, "102").app?.name).toBe("Netflix"); });
    expect(b.unit.asked).not.toContain("STOP");
    await vi.waitFor(() => expect(store.events()[0].message).toContain("closed Netflix"));
  });
  it("slows down when a guest keeps opening a blocked app", async () => {
    let t = Date.now();
    const { live, units: [a] } = await hotel(["101"], { now: () => (t += 1500) });
    await live.setRules({ ...DEFAULT_RULES, everyone: { ...free, apps: { mode: "only", names: ["YouTube"] } } }, "dev");
    const stops = () => a.unit.asked.filter((x) => x === "STOP").length;
    for (let i = 1; i <= 14; i++) { a.open("Netflix"); await vi.waitFor(() => expect(seen(live, "101").app !== null || a.unit.app === null).toBe(true)); await new Promise((r) => setTimeout(r, 15)); }
    expect(stops()).toBeGreaterThanOrEqual(9); expect(stops()).toBeLessThanOrEqual(11);
  });
  it("holds the volume, and leaves a receiver whose volume can't be set", async () => {
    const { live, units: [a, b] } = await hotel(["101", "102"]);
    b.unit.fixed = true;
    await live.setRules({ ...DEFAULT_RULES, everyone: { ...free, maxVolume: 60 } }, "dev");
    a.turn(0.9); b.turn(0.9);
    await vi.waitFor(() => expect(a.unit.level).toBe(0.6));
    expect(b.unit.asked).not.toContain("SET_VOLUME");
  });
  it("closes the last guest's app at checkout, in that room only", async () => {
    const { live, units: [a, b] } = await hotel(["101", "102"]);
    a.open("Netflix"); b.open("Netflix");
    await vi.waitFor(() => expect(live.view().devices.every((d) => d.app)).toBe(true));
    expect(await live.ended("101")).toEqual({ stopped: 1 });
    await vi.waitFor(() => expect(a.unit.app).toBeNull());
    expect(b.unit.app).toBe("Netflix");
  });
  it("verifies a lost stop acknowledgement without a second STOP or affecting other rooms", async () => {
    const { live, units: [a,b] } = await hotel(["101","102"]);
    for (const receiver of [a,b]) receiver.open("Player");
    await vi.waitFor(() => expect(live.view().devices.every(d => d.app)).toBe(true));
    a.unit.loseStopReply = true;
    await live.ended("101");
    expect(seen(live,"101").checkoutPending).toBe(true);
    await vi.waitFor(() => expect(seen(live,"101").checkoutPending).toBe(false), { timeout: 3000 });
    expect(seen(live,"101").app).toBeNull();
    expect(a.unit.asked.slice(-2)).toEqual(["STOP","GET_STATUS"]);
    expect(a.unit.asked.filter(q => q === "STOP")).toHaveLength(1);
    expect(b.unit.asked).not.toContain("STOP");
    expect(b.unit.app).toBe("Player");
  });
  it("keeps checkout pending on a volume-only status and rechecks the session before acting", async () => {
    const {live, units:[a,b]} = await hotel(["101","102"]);
    for (const receiver of [a,b]) receiver.open("Player");
    await vi.waitFor(() => expect(live.view().devices.every(d => d.app)).toBe(true));
    for (const receiver of [a,b]) { receiver.unit.partial = true; receiver.turn(.3); }
    await vi.waitFor(() => expect(live.view().devices.every(d => !d.live)).toBe(true));
    for (const room of ["101","102"]) expect(await live.ended(room)).toEqual({stopped:0});
    expect(live.view().devices.every(d => d.checkoutPending)).toBe(true);
    for (const receiver of [a,b]) receiver.unit.partial = false;
    a.turn(.4); // same app and session
    b.open("Player"); // new guest
    await vi.waitFor(() => expect(live.view().devices.every(d => d.live && !d.checkoutPending)).toBe(true));
    expect(a.unit.app).toBeNull();
    expect(b.unit.asked).not.toContain("STOP");
  });
  it("retries checkout on reconnect only for the same session, even when the new guest opens the same app", async () => {
    const {live,units:[a,b],store}=await hotel(["101","102"]);
    a.open("Player"); b.open("Player");
    await vi.waitFor(()=>expect(live.view().devices.every(d=>d.app)).toBe(true));
    for (const id of ["101","102"]) store.get(id)!.state.status="offline";
    live.sync();
    for (const id of ["101","102"]) await live.ended(id);
    expect(live.view().devices.every(d=>d.checkoutPending)).toBe(true);
    b.open("Player");
    for (const id of ["101","102"]) store.get(id)!.state.status="online";
    live.sync();
    await vi.waitFor(()=>expect(live.view().devices.every(d=>d.live && !d.checkoutPending)).toBe(true));
    expect(a.unit.app).toBeNull();
    expect(b.unit.app).toBe("Player");
    expect(b.unit.asked).not.toContain("STOP");
  });
  it("restores a pending stop after restart without persisting app names or stopping the next guest", async () => {
    let now = Date.now();
    const {live, units, store, file} = await hotel(["101","102","103"], {now: () => now});
    for (const unit of units) unit.open("PrivateApp");
    await vi.waitFor(() => expect(live.view().devices.every(d => d.app)).toBe(true));
    for (const d of store.devices()) d.state.status = "offline";
    live.sync();
    for (const d of store.devices()) await live.ended(d.roomNumber!);
    await live.stop();
    const disk = readFileSync(file, "utf8");
    expect(JSON.parse(disk).pending).toHaveLength(3);
    expect(JSON.stringify(JSON.parse(disk).pending)).not.toContain("PrivateApp");
    units[1].open("PrivateApp");
    now += 125_000;
    const back = new CastLive(store, file, { now: () => now, port: d => units[Number(d.id) - 101].port });
    off.push(() => back.stop());
    await back.load();
    expect(back.overdueStops()).toBe(3);
    for (const id of ["101","102"]) store.get(id)!.state.status = "online";
    back.sync();
    await vi.waitFor(() => expect(back.overdueStops()).toBe(1));
    expect(units[0].unit.app).toBeNull();
    expect(units[1].unit.asked).not.toContain("STOP");
    now += 600_000;
    store.get("103")!.state.status = "online";
    back.sync();
    await vi.waitFor(() => expect(seen(back, "103").app).toBeTruthy());
    expect(units[2].unit.asked).not.toContain("STOP");
    expect(back.overdueStops()).toBe(1);
    units[2].open("NewApp");
    await vi.waitFor(() => expect(back.overdueStops()).toBe(0));
    await back.stop();
    expect(JSON.parse(readFileSync(file, "utf8")).pending).toBeUndefined();
  });
  it("counts starts and time for the hotel, and still has them after a restart", async () => {
    let t = new Date(2026, 11, 24, 12).getTime();
    const { live, units: [a], file, store } = await hotel(["101"], { now: () => t });
    live.tick(); a.open("Spotify");
    await vi.waitFor(() => expect(seen(live, "101").app).not.toBeNull());
    t += 30_000; live.tick(); t += 30_000; live.tick();
    expect(live.usage(1)).toEqual([{ day: "2026-12-24", apps: { Spotify: [1, 60] }, peak: 1 }]);
    await live.stop();
    const next = new CastLive(store, file, { now: () => t }); await next.load();
    expect(next.usage(2).map((d) => d.apps)).toEqual([{}, { Spotify: [1, 60] }]);
  });
  it("comes back after the receiver restarts, and lets go of one that is off", async () => {
    const { live, units: [a], store } = await hotel(["101"]);
    a.open("Netflix"); await vi.waitFor(() => expect(seen(live, "101").app).not.toBeNull());
    a.unit.sockets.forEach((s) => s.destroy());
    await vi.waitFor(() => expect(seen(live, "101").live).toBe(false));
    await vi.waitFor(() => expect(seen(live, "101").live).toBe(true), 4000);
    expect(seen(live, "101").app?.name).toBe("Netflix"); expect(live.usage(1)[0].apps.Netflix[0]).toBe(1);
    store.get("101")!.state.status = "offline"; live.sync();
    expect(seen(live, "101")).toMatchObject({ live: false, app: null, volume: null });
  });
});

describe("casting rules", () => {
  it("keeps the last good restrictions if a valid JSON file contains damaged rules", async () => {
    const {store, live, file} = await hotel([]);
    const restricted = {...DEFAULT_RULES, everyone:{...free, maxVolume:40}};
    await live.setRules(restricted, "test");
    await live.save();
    writeFileSync(file, JSON.stringify({rules:{everyone:{}}, days:{}}));
    const back = new CastLive(store,file);
    await back.load();
    expect(back.rules).toEqual(restricted);
  });
  it("keeps active rules unchanged if a queued write fails", async () => {
    const {file, live} = await hotel([]);
    mkdirSync(file+".new");
    await expect(live.setRules({...DEFAULT_RULES, everyone:{...free,maxVolume:55}}, "test")).rejects.toThrow();
    expect(live.rules).toEqual(DEFAULT_RULES);
  });
  it("serializes rule changes and checkpoints before restart", async () => {
    const {file, live, store} = await hotel([]);
    const save = (maxVolume:number) => live.setRules({...DEFAULT_RULES, everyone:{...free,maxVolume}}, "test");
    await Promise.all([save(50),live.save(),save(35)]);
    const back = new CastLive(store,file);
    await back.load();
    expect(back.rules.everyone.maxVolume).toBe(35);
  });
  const at = (h: number) => new Date(2026, 11, 24, h);
  it("matches app names the way people write them", () => {
    const only: CastRule = { ...free, apps: { mode: "only", names: ["Disney Plus"] } };
    expect(allowed(only, "Disney+")).toBe(true); expect(allowed(only, "YouTube")).toBe(false);
    expect(nameOf({ appId: "0F5096E8", displayName: "Chrome Mirroring" })).toBe("Screen mirroring");
  });
  it("keeps quiet hours across midnight", () => {
    const r: CastRule = { ...free, maxVolume: 80, quiet: { from: "22:00", to: "07:00", maxVolume: 35 } };
    expect([21, 22, 3, 7].map((h) => loudest(r, at(h)))).toEqual([80, 35, 35, 80]);
  });
  it("refuses a room in two groups and an empty allow list", () => {
    const g = (id: string) => ({ id, name: id, rooms: ["101"], rule: free });
    expect(castRules.safeParse({ ...DEFAULT_RULES, groups: [g("a"), g("b")] }).success).toBe(false);
    expect(castRules.safeParse({ ...DEFAULT_RULES, everyone: { ...free, apps: { mode: "only", names: [] } } }).success).toBe(false);
  });
});
