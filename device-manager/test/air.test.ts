import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Air, findings, options, spans, type Reading } from "../src/air.js";
import { buildApp } from "../src/app.js";

const MIN = 60_000, HOUR = 60 * MIN, KEY = "k".repeat(40);
let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "air-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("channels", () => {
  it("knows which 20 MHz steps a wide channel covers", () => {
    expect(spans("2.4", 6, 20)).toEqual([4, 5, 6, 7, 8]);
    expect(spans("5", 44, 80)).toEqual([36, 40, 44, 48]);
    expect(spans("5", 108, 40)).toEqual([108, 112]);
    expect(spans("5", 157, 80)).toEqual([149, 153, 157, 161]);
    expect(spans("5", 165, 20)).toEqual([165]);
    expect(spans("6", 37, 80)).toEqual([33, 37, 41, 45]);
    expect(spans("5", 36, null)).toEqual([36]);
  });
});

const radio = (band: "2.4" | "5" | "6", channel: number, more = {}) => ({ band, channel, width: 20, power: 15, busy: null, other: null, retries: null, ...more });
const point = (id: string, radios: ReturnType<typeof radio>[], more = {}) => ({ id, name: "AP " + id, model: "MR46", online: true, phones: 4, radios, ...more });
const reading = (points: Reading["points"], more: Partial<Reading> = {}): Reading => ({ points, strangers: [], ...more });

describe("what it finds", () => {
  it("offers only channels that are safe here, and the emptiest first", () => {
    const r = reading([point("a", [radio("5", 36)]), point("b", [radio("5", 36)]), point("c", [radio("5", 149)]), point("d", [radio("5", 44), radio("2.4", 3)])]);
    expect(options(r, "a", "5")).toEqual([44, 149]);
    expect(options(r, "d", "2.4")).toEqual([1, 6, 11]);
    expect(options(r, "nobody", "5")).toEqual([]);
  });
  it("names full air only when it lasted, and says what fills it", () => {
    const r = reading([point("a", [radio("5", 36, { busy: 82, other: 30 })]), point("b", [radio("5", 149, { busy: 20 })])]);
    expect(findings(r, {})).toEqual([]);
    const [f] = findings(r, { "a|5": [[1, 80], [2, 75]] });
    expect(f).toMatchObject({ level: "warning", point: "a", band: "5", try: 149 });
    expect(f.text).toContain("channel 36");
    expect(f.text).toContain("isn’t Wi-Fi");
  });
  it("names wrong 2.4 GHz channels, access points that are off, and a copied name", () => {
    const r = reading([point("a", [radio("2.4", 4)]), point("b", [], { online: false }), point("c", [radio("2.4", 6, { width: 40 })])],
      { strangers: [{ id: "x", name: "Hotel Guest", channels: [6], at: 1, maker: "", plugged: false, copies: true, near: ["a"] }, { id: "y", name: "Cafe", channels: [6], at: 1, maker: "", plugged: false, copies: false, near: [] }, { id: "z", name: "linksys", channels: [1], at: 1, maker: "Linksys", plugged: true, copies: false, near: ["b"] }] });
    const all = findings(r, {});
    expect(all.map((f) => f.id)).toEqual(["copy:x", "plugged:z", "off:b", "channel:a", "wide:c"]);
    expect(all.filter((f) => f.level === "critical")).toHaveLength(3);
    expect(JSON.stringify(all)).not.toContain("Cafe");
  });
});

/** A small Meraki cloud. `state` is what the test may change. */
async function meraki() {
  const state = { busy: 85, channel: 36 as number | null, online: "online", ssid: "Hotel Guest", limit: 0, seen: [] as string[], puts: [] as unknown[], putStatus: 200, auth: new Set<string>() };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://x"), p = url.pathname.replace("/api/v1", "");
    state.seen.push(req.method + " " + p); state.auth.add(String(req.headers.authorization));
    const send = (body: unknown, status = 200, head = {}) => { res.writeHead(status, { "content-type": "application/json", ...head }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== "Bearer " + KEY) return send({ errors: ["Invalid API key"] }, 401);
    if (state.limit) return send({ errors: ["API rate limit exceeded for organization"] }, 429, { "retry-after": String(state.limit) });
    if (p === "/organizations") return send([{ id: "1", name: "Group", api: { enabled: true } }]);
    if (p === "/organizations/1/networks") return url.searchParams.get("startingAfter")
      ? send([{ id: "N_2", name: "Harbour hotel", productTypes: ["wireless", "switch"] }])
      : send([{ id: "N_1", name: "Office", productTypes: ["appliance"] }], 200, { link: `<http://${req.headers.host}${url.pathname}?startingAfter=N_1>; rel=next` });
    if (p === "/organizations/1/wireless/ssids/statuses/byDevice") return send({ items: [["Q1", "Floor 1", state.channel ?? 36], ["Q2", "Floor 2", 149]].map(([serial, name, channel], i) => ({ serial, name, network: { id: "N_2" },
      basicServiceSets: [{ bssid: `aa:00:00:00:0${i}:01`, ssid: { name: state.ssid, number: 0, enabled: true }, radio: { band: "5", channel, channelWidth: 20, power: 17, isBroadcasting: true, index: "1" } }] })) });
    if (p === "/organizations/1/devices/availabilities") return send([{ serial: "Q1", name: "Floor 1", mac: "aa:00:00:00:00:00", productType: "wireless", status: state.online }, { serial: "Q2", name: "Floor 2", mac: "aa:00:00:00:01:00", productType: "wireless", status: "online" }, { serial: "S1", name: "Switch", productType: "switch", status: "online" }]);
    if (p === "/organizations/1/wireless/clients/overview/byDevice") return send({ items: [{ serial: "Q1", counts: { byStatus: { online: 31 } } }] });
    if (p === "/organizations/1/wireless/devices/channelUtilization/byDevice") return send([{ serial: "Q1", byBand: [{ band: "5", wifi: { percentage: state.busy - 2 }, nonWifi: { percentage: 2 }, total: { percentage: state.busy } }] }, { serial: "Q2", byBand: [{ band: "5", wifi: { percentage: 10 }, nonWifi: { percentage: 1 }, total: { percentage: 11 } }] }]);
    if (p === "/networks/N_2/wireless/airMarshal") return send([
      { ssid: "hotel  guest", bssids: [{ bssid: "de:ad:00:00:00:01", contained: false, detectedBy: [{ device: "Q2", rssi: 12 }, { device: "Q1", rssi: 40 }] }], channels: [6], lastSeen: 1_800_000_000, wiredMacs: [], manufacturers: ["Acme"], types: ["rogue"] },
      { ssid: "Hotel Guest", bssids: [{ bssid: "aa:00:00:00:00:01", contained: false, detectedBy: [] }], channels: [36], lastSeen: 1_800_000_000, wiredMacs: [], types: [] },
      { ssid: "My phone", bssids: [{ bssid: "de:ad:00:00:00:02", contained: false, detectedBy: [{ device: "Q1", rssi: 9 }] }], channels: [11], lastSeen: 1_800_000_000, wiredMacs: [], types: ["rogue"] }]);
    if (p === "/devices/Q1/wireless/radio/overrides") {
      if (req.method === "GET") return send({ serial: "Q1", radios: [{ enabled: true, index: "0", band: "2.4", channel: 1 }, { enabled: true, index: "1", band: "5", channel: state.channel, channelWidth: 20, targetPower: 15 }] });
      let text = ""; req.on("data", (d) => { text += d; }); req.on("end", () => { const body = JSON.parse(text); state.puts.push(body); if (state.putStatus === 200) state.channel = body.radios[0].channel; send(state.putStatus === 200 ? body : { errors: ["no"] }, state.putStatus); });
      return;
    }
    send({ errors: ["not found"] }, 404);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { state, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
const PLACE = { id: "1/N_2", name: "Harbour hotel" };

describe("a Meraki network", () => {
  let cloud: Awaited<ReturnType<typeof meraki>>, now: number, air: Air;
  const make = () => new Air(path.join(dir, "air.json"), { meraki: cloud.base, now: () => now });
  beforeEach(async () => { cloud = await meraki(); now = Date.parse("2027-01-02T10:00:00Z"); air = make(); await air.load(); });
  afterEach(async () => { await air.stop(); await cloud.stop(); });
  const add = (changes = true) => air.set({ kind: "meraki", key: KEY, place: PLACE, changes });

  it("lists only networks with Wi-Fi, over every page", async () => {
    expect(await air.look({ kind: "meraki", key: KEY })).toEqual({ places: [PLACE] });
    await expect(air.look({ kind: "meraki", key: "z".repeat(40) })).rejects.toThrow("key");
  });
  it("reads radios, phones and strangers, and never shows the key", async () => {
    await add();
    const v = air.view();
    expect(v.controller).toMatchObject({ kind: "meraki", place: "Harbour hotel", changes: true, can: { change: true, strangers: true } });
    expect(v.points.map((p) => [p.name, p.online, p.phones, p.radios[0]])).toEqual([["Floor 1", true, 31, { band: "5", channel: 36, width: 20, power: 17, busy: 85, other: 2, retries: null, covers: [36], options: [149], full: 1 }], ["Floor 2", true, null, { band: "5", channel: 149, width: 20, power: 17, busy: 11, other: 1, retries: null, covers: [149], options: [36], full: 0 }]]);
    expect(v.strangers).toMatchObject({ others: 1, list: [{ name: "hotel guest", copies: true, near: ["Floor 1", "Floor 2"] }] });
    expect(JSON.stringify(v)).not.toContain("My phone");
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect(statSync(path.join(dir, "air.json")).mode & 0o777).toBe(0o600);
    expect(air.health()).toEqual({ copies: 1, plugged: 0, off: 0, unread: false });
    expect(air.events()).toMatchObject([{ kind: "copy", name: "hotel guest" }]);
  });
  it("says a copy once, and stays quiet about one staff know", async () => {
    await add(); now += 5 * MIN; await air.round();
    expect(air.events()).toHaveLength(1);
    cloud.state.ssid = "Other"; now += 5 * MIN; await air.round();
    cloud.state.ssid = "Hotel Guest"; now += 5 * MIN; await air.round();
    expect(air.events()).toHaveLength(1);
    await air.known(air.view().strangers!.list[0].id, true);
    expect(air.view().findings).toEqual([]);
    expect(air.health()!.copies).toBe(0);
    const again = make(); await again.load(); await again.round();
    expect(again.events()).toHaveLength(1);
    expect(again.health()!.copies).toBe(0);
  });
  it("moves a radio, keeps the old channel on disk first, and keeps the change when the air got better", async () => {
    await add();
    await air.move({ point: "Q1", band: "5", channel: 149 }, "sam");
    expect(cloud.state.puts).toEqual([{ radios: [{ index: "1", channel: 149 }] }]);
    expect(JSON.parse(readFileSync(path.join(dir, "air.json"), "utf8")).trials[0]).toMatchObject({ from: 36, to: 149, state: "trying" });
    await expect(air.move({ point: "Q1", band: "5", channel: 149 }, "sam")).rejects.toThrow("tried");
    cloud.state.busy = 20; now += 10 * MIN; await air.round();
    expect(air.view().trials[0].state).toBe("trying");
    now += 6 * MIN; await air.round();
    expect(air.view().trials[0]).toMatchObject({ state: "kept", before: 85, after: 20 });
    expect(cloud.state.puts).toHaveLength(1);
  });
  it.each([["the access point stays away", () => { cloud.state.online = "offline"; }], ["the air got worse", () => { cloud.state.busy = 99; }]])("puts the old channel back when %s, also after a restart", async (_why, spoil) => {
    await add(); await air.move({ point: "Q1", band: "5", channel: 149 }, "sam"); spoil();
    await air.stop(); air = make(); await air.load();
    now += 16 * MIN; await air.round();
    expect(cloud.state.puts.at(-1)).toEqual({ radios: [{ index: "1", channel: 36 }] });
    expect(air.view().trials[0].state).toBe("back");
  });
  it("keeps trying to put it back when the cloud refuses", async () => {
    await add(); await air.move({ point: "Q1", band: "5", channel: 149 }, "sam");
    cloud.state.busy = 99; cloud.state.putStatus = 500; now += 16 * MIN; await air.round();
    expect(air.view().trials[0]).toMatchObject({ state: "trying", problem: expect.stringContaining("put back") });
    cloud.state.putStatus = 200; now += 5 * MIN; await air.round();
    expect(air.view().trials[0].state).toBe("back");
  });
  it("refuses a channel it did not offer, a second move too soon, and a hotel that did not allow changes", async () => {
    await add(false);
    await expect(air.move({ point: "Q1", band: "5", channel: 149 }, "sam")).rejects.toThrow("allow");
    await air.patch({ changes: true });
    await expect(air.move({ point: "Q1", band: "5", channel: 52 }, "sam")).rejects.toThrow("offered");
    await expect(air.move({ point: "Q9", band: "5", channel: 149 }, "sam")).rejects.toThrow("no longer");
    await air.move({ point: "Q1", band: "5", channel: 149 }, "sam");
    await air.back({ point: "Q1", band: "5" }, "sam");
    expect(cloud.state.channel).toBe(36);
    await expect(air.move({ point: "Q1", band: "5", channel: 149 }, "sam")).rejects.toThrow("half an hour");
  });
  it("forgets a move the cloud refused", async () => {
    await add(); cloud.state.putStatus = 403;
    await expect(air.move({ point: "Q1", band: "5", channel: 149 }, "sam")).rejects.toThrow("may not change");
    expect(air.view().trials).toEqual([]);
  });
  it("waits as long as the cloud asks, and says its readings are old", async () => {
    await add(); cloud.state.limit = 1200; now += 5 * MIN; await air.round();
    const asked = cloud.state.seen.length;
    now += 10 * MIN; await air.round();
    expect(cloud.state.seen.length).toBe(asked);
    expect(air.view().controller!.problem).toContain("too many");
    cloud.state.limit = 0; now += 11 * MIN; await air.round();
    expect(air.view().controller!.problem).toBeNull();
  });
  it("raises no false alarm while it cannot read, and says so after a while", async () => {
    await add(); await cloud.stop();
    for (let i = 0; i < 12; i++) { now += 31 * MIN; await air.round(); }
    expect(air.health()).toMatchObject({ unread: true, copies: 0, off: 0 });
    expect(air.view().findings).toEqual([]);
  });
  it("counts the full hours of a day", async () => {
    await add();
    for (let i = 0; i < 36; i++) { now += 5 * MIN; await air.round(); }
    const v = air.view();
    expect(v.points[0].radios[0].full).toBeGreaterThanOrEqual(2);
    expect(v.findings.map((f) => f.id)).toContain("full:Q1|5");
    now += 26 * HOUR; cloud.state.busy = 10; await air.round();
    expect(air.view().points[0].radios[0].full).toBe(0);
  });
  it("does not follow a page or a redirect to another server", async () => {
    let asked = 0;
    const thief = http.createServer((_q, r) => { asked++; r.end("[]"); });
    await new Promise<void>((r) => thief.listen(0, "127.0.0.1", r));
    const away = `http://127.0.0.1:${(thief.address() as AddressInfo).port}/`;
    for (const how of [{ status: 302, head: { location: away } }, { status: 200, head: { link: `<${away}>; rel=next` } }]) {
      const trap = http.createServer((_q, r) => { r.writeHead(how.status, { "content-type": "application/json", ...how.head }); r.end('[{"id":"1","name":"G"}]'); });
      await new Promise<void>((r) => trap.listen(0, "127.0.0.1", r));
      const a = new Air(path.join(dir, "t.json"), { meraki: `http://127.0.0.1:${(trap.address() as AddressInfo).port}` });
      await expect(a.look({ kind: "meraki", key: KEY })).rejects.toThrow("another server");
      trap.closeAllConnections(); trap.close();
    }
    thief.close();
    expect(asked).toBe(0);
  });
});

describe("a UniFi console", () => {
  let server: https.Server, port: number, certs: string, told: string[];
  const pair = (name: string) => { execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "30", "-subj", "/CN=" + name, "-keyout", path.join(certs, name + ".key"), "-out", path.join(certs, name + ".crt")], { stdio: "ignore" }); return { key: readFileSync(path.join(certs, name + ".key")), cert: readFileSync(path.join(certs, name + ".crt")) }; };
  beforeAll(() => { certs = mkdtempSync(path.join(tmpdir(), "air-cert-")); });
  afterAll(() => rmSync(certs, { recursive: true, force: true }));
  beforeEach(async () => {
    told = [];
    server = https.createServer(pair("unifi"), (req, res) => {
      told.push(String(req.headers["x-api-key"]));
      const url = new URL(req.url!, "https://x"), p = url.pathname.replace("/proxy/network/integration/v1", ""), send = (v: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(v)); };
      const page = (data: unknown[]) => { const o = Number(url.searchParams.get("offset")), l = Number(url.searchParams.get("limit")); send({ offset: o, limit: l, count: data.slice(o, o + l).length, totalCount: data.length, data: data.slice(o, o + l) }); };
      if (p === "/sites") return page([{ id: "s1", name: "Default" }]);
      if (p === "/sites/s1/devices") return page([{ id: "d1", name: "Lobby", model: "U7 Pro", macAddress: "aa", state: "ONLINE", features: ["accessPoint"] }, { id: "d2", name: "Switch", state: "ONLINE", features: ["switching"] }]);
      if (p === "/sites/s1/devices/d1") return send({ id: "d1", interfaces: { radios: [{ frequencyGHz: 2.4, channel: 6, channelWidthMHz: 20 }, { frequencyGHz: 5, channel: 44, channelWidthMHz: 80 }] } });
      if (p === "/sites/s1/devices/d1/statistics/latest") return send({ interfaces: { radios: [{ frequencyGHz: 5, txRetriesPct: 31.4 }] } });
      if (p === "/sites/s1/clients") return page([...Array.from({ length: 205 }, (_, i) => ({ id: "c" + i, type: "WIRELESS", uplinkDeviceId: "d1", name: "Anna’s iPhone" })), { id: "w", type: "WIRED", uplinkDeviceId: "d2" }]);
      res.statusCode = 404; res.end("{}");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); port = (server.address() as AddressInfo).port;
  });
  afterEach(() => { server.closeAllConnections(); server.close(); });
  const at = () => ({ kind: "unifi" as const, key: KEY, address: "127.0.0.1", port });
  const make = () => new Air(path.join(dir, "air.json"), { local: () => true });

  it("shows the certificate before it sends the key, then reads over that one only", async () => {
    const air = make(); await air.load();
    const first = await air.look(at());
    expect(first).toMatchObject({ print: expect.stringMatching(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/) });
    expect(told).toEqual([]);
    const print = (first as { print: string }).print;
    expect(await air.look({ ...at(), print })).toEqual({ places: [{ id: "s1", name: "Default" }] });
    await air.set({ ...at(), print, place: { id: "s1", name: "Default" }, changes: true });
    const v = air.view();
    expect(v.points).toMatchObject([{ name: "Lobby", phones: 205, online: true, radios: [{ band: "2.4", channel: 6, retries: null, options: [] }, { band: "5", channel: 44, width: 80, retries: 31, busy: null }] }]);
    expect(v.strangers).toBeNull();
    expect(v.controller).toMatchObject({ can: { change: false, strangers: false }, changes: false });
    expect(JSON.stringify(v)).not.toContain("Anna");
    await expect(air.move({ point: "d1", band: "5", channel: 36 }, "sam")).rejects.toThrow("UniFi");
    // Someone else answers at that address.
    told.length = 0; server.setSecureContext(pair("thief")); await air.round(true);
    expect(told).toEqual([]);
    expect(air.view().controller!.problem).toContain("certificate");
    await air.stop();
  });
  it("only connects to an address inside the hotel", async () => {
    const air = new Air(path.join(dir, "air.json"));
    await expect(air.look({ ...at(), address: "8.8.8.8" })).rejects.toThrow("inside the hotel");
    await expect(air.look(at())).rejects.toThrow("inside the hotel");
  });
});

describe("its routes", () => {
  it("checks what is sent and answers in words", async () => {
    const air = new Air(path.join(dir, "air.json")); await air.load();
    const app = buildApp({ store: {} as never, monitor: {} as never, air, logger: false });
    expect((await app.inject("/air")).json()).toMatchObject({ controller: null, points: [], findings: [] });
    expect((await app.inject("/air/events")).json()).toEqual([]);
    expect((await app.inject("/health")).json().air).toBeUndefined();
    for (const [url, payload] of [["/air", { kind: "other" }], ["/air/look", { kind: "meraki", key: "short" }], ["/air/look", { kind: "meraki", key: "a\nb" + KEY }], ["/air/move", { point: "x", band: "7", channel: 1 }], ["/air", { kind: "meraki", key: KEY, place: { id: "1/../x", name: "n" }, changes: true }]] as const)
      expect((await app.inject({ method: "POST", url, payload })).statusCode, url).toBe(400);
    expect((await app.inject({ method: "POST", url: "/air/move", payload: { point: "x", band: "5", channel: 36 } })).json().message).toContain("Add the Wi-Fi controller");
    expect((await app.inject({ method: "DELETE", url: "/air" })).statusCode).toBe(204);
    await app.close();
  });
});
