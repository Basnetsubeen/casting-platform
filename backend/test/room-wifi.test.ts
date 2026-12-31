import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import type { PortalClient } from "../src/portal-client.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { registerRoomWifi, RoomWifi, type AccessAnswer, type AccessSetup } from "../src/room-wifi.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import type { WifiPlan } from "../src/wifi.js";
import { bearer, buildTestApp } from "./helpers.js";

const MAC = "3a:11:22:33:44:f5";
let app: FastifyInstance, store: MemoryWifiStore, wifi: RoomWifi, plan: WifiPlan, sent: AccessSetup[], leases: Map<string, string>, answers: AccessAnswer[], tokens: Awaited<ReturnType<typeof buildTestApp>>["tokenFor"], made = 0;
beforeEach(async () => {
  store = new MemoryWifiStore(); sent = []; answers = []; leases = new Map([[MAC, "10.10.20.60"]]);
  plan = await store.createPlan({ name: "Stay", downKbps: 20000, upKbps: 5000, maxDevices: 2, durationMinutes: 1440 });
  const portal = { certify: async (name: string) => ({ serial: "4" + String(++made).padStart(29, "0"), until: Date.now() + 730 * 86_400_000, file: Buffer.from("for " + name).toString("base64"), password: "open-with-this-1" }), putAccess: async (s: AccessSetup) => void sent.push(s), access: async () => ({ on: true, listening: true, error: null, keys: 1, n: answers.at(-1)?.n ?? 0, answers }), ipOf: async (mac: string) => leases.get(mac) ?? null } as unknown as PortalClient;
  const built = await buildTestApp((a) => {
    a.decorate("wifi", store); a.decorate("portal", portal);
    a.decorate("reconciler", { kick: () => undefined } as unknown as WifiReconciler);
    wifi = registerRoomWifi(a, async () => [{ mac: "02:00:00:00:00:31" }]);
  });
  app = built.app; tokens = built.tokenFor;
});
const as = async (role: "IT_TECHNICIAN" | "FRONT_DESK", method: "GET" | "PUT" | "POST", url: string, payload?: object) => app.inject({ method, url, payload, headers: bearer((await tokens(role)).token) });
const on = (over: object = {}) => ({ on: true, ssid: "Hotel Guest", planId: plan.id, tv: true, vlans: { guests: 20, tvs: 30, allowed: null, unknown: null }, clients: [{ name: "AP 1", address: "10.10.40.21" }], ...over });
const guest = (over: object = {}) => store.rooms.set("1207", { isActive: true, guestName: "Guest", ...over });

describe("setting it up", () => {
  it("makes a secret for each access point, shows it once, and keeps it", async () => {
    const r = (await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on())).json();
    const [client] = r.settings.clients;
    expect(client.secret).toBeUndefined();
    expect(r.secrets[client.id]).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(sent.at(-1)).toMatchObject({ on: true, ssid: "Hotel Guest", unknown: null, clients: [{ address: "10.10.40.21/32", secret: r.secrets[client.id] }], devices: [{ mac: "02:00:00:00:00:31", vlan: 30 }] });
    const again = await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on({ clients: [client] }));
    expect(again.json().secrets).toEqual({});
    expect(sent.at(-1)!.clients[0].secret).toBe(r.secrets[client.id]);
    const renewed = (await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on({ clients: [{ ...client, renew: true }] }))).json();
    expect(renewed.secrets[client.id]).not.toBe(r.secrets[client.id]);
    expect((await as("IT_TECHNICIAN", "GET", "/api/wifi/access")).body).not.toContain(renewed.secrets[client.id]);
  });
  it("is for IT only, and refuses what can’t work", async () => {
    expect((await as("FRONT_DESK", "PUT", "/api/wifi/access", on())).statusCode).toBe(403);
    expect((await as("FRONT_DESK", "GET", "/api/wifi/access")).statusCode).toBe(403);
    expect((await as("FRONT_DESK", "GET", "/api/wifi/join")).json()).toEqual({ name: null });
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on({ ssid: "" }))).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on({ planId: "gone" }))).statusCode).toBe(400);
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on({ clients: [{ name: "A", address: "10.0.0.0/4" }] }))).statusCode).toBe(400);
  });
});
describe("a room’s own Wi-Fi password", () => {
  beforeEach(async () => { await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on()); });
  it("is made for a checked-in room, is long, and stays the same for the stay", async () => {
    expect(await wifi.forRoom("1207")).toBeNull();
    guest();
    const [a, b] = await Promise.all([wifi.forRoom("1207"), wifi.forRoom("1207")]);
    expect(a).toEqual(b);
    expect(a).toEqual({ name: "Hotel Guest", key: expect.stringMatching(/^[A-Z2-9]{12}$/) });
    expect(sent.at(-1)!.keys).toMatchObject([{ key: a!.key, vlan: 20 }]);
  });
  it("sends a checkout even when an older gateway upload finishes late", async () => {
    guest();
    let release!: () => void, started!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const uploading = new Promise<void>(resolve => { started = resolve; });
    app.portal.putAccess = async setup => {
      if (setup.keys.length) { started(); await blocked; }
      sent.push(setup);
    };
    const issuing = wifi.forRoom("1207");
    await uploading;
    const [code] = await store.roomCodes("1207");
    await store.updateCode(code.id,{revokedAt:new Date()});
    const refresh = wifi.sync();
    release();
    await Promise.all([issuing, refresh]);
    expect(sent.at(-1)?.keys).toEqual([]);
  });
  it("only sends codes that work now", async () => {
    guest();
    const { key } = (await wifi.forRoom("1207"))!;
    const [used] = await store.createCodes(["OLDCODE22222"], { kind: "GUEST", planId: plan.id, createdBy: "x" });
    await store.updateCode(used.id, { firstUsedAt: new Date(Date.now() - 2 * 86_400_000) });
    await store.createCodes(["SHORT22"], { kind: "SHARED", planId: plan.id, createdBy: "x", validUntil: new Date(Date.now() + 1e7) });
    await wifi.sync();
    expect(sent.at(-1)!.keys.map((k) => k.key)).toEqual([key]);
    for (const c of await store.roomCodes("1207")) await store.updateCode(c.id, { revokedAt: new Date() });
    await wifi.sync();
    expect(sent.at(-1)!.keys).toEqual([]);
  });
  it("puts the device online without the sign-in page", async () => {
    guest();
    await wifi.forRoom("1207");
    const [code] = await store.roomCodes("1207");
    answers = [{ n: 5, at: Date.now(), mac: MAC, from: "AP 1", ok: true, why: "key", id: code.id, vlan: 20 }];
    await wifi.watch();
    expect(await store.activeSessions()).toMatchObject([{ mac: MAC, ip: "10.10.20.60", codeId: code.id, method: "CODE", downKbps: 20000 }]);
    expect((await store.getCode(code.id))!.firstUsedAt).not.toBeNull();
    await wifi.watch();
    expect(await store.listSessions({})).toHaveLength(1);
  });
  it("respects the number of devices and blocked devices", async () => {
    guest();
    await wifi.forRoom("1207");
    const [code] = await store.roomCodes("1207"), macs = ["3a:00:00:00:00:01", "3a:00:00:00:00:02", "3a:00:00:00:00:03"];
    macs.forEach((m, i) => leases.set(m, "10.10.20.7" + i));
    await store.saveDeviceRules([macs[0]], { blocked: true });
    answers = [...macs, MAC].map((mac, i) => ({ n: i + 1, at: Date.now(), mac, from: "AP 1", ok: true, why: "key", id: code.id }));
    await wifi.watch();
    expect((await store.activeSessions()).map((s) => s.mac).sort()).toEqual(macs.slice(1));
  });
});
it("shows who was let in or refused, with the room", async () => {
  await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on());
  guest();
  await wifi.forRoom("1207");
  const [code] = await store.roomCodes("1207");
  answers = [{ n: 1, at: 1, mac: MAC, from: "AP 1", ok: false, why: "wrong-key" }, { n: 2, at: 2, mac: MAC, from: "AP 1", ok: true, why: "key", id: code.id }];
  const { status } = (await as("IT_TECHNICIAN", "GET", "/api/wifi/access")).json();
  expect(status).toMatchObject({ listening: true, answers: [{ why: "key", room: "1207" }, { why: "wrong-key" }] });
  expect(JSON.stringify(status)).not.toContain(code.code);
});
describe("devices that sign in with a name", () => {
  const save = async (over: object) => (await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", on(over)));
  it("get a password that is shown once and sent to the gateway, and keep it until a new one is asked for", async () => {
    const first = (await save({ accounts: [{ name: "till-1", vlan: 30 }] })).json(), [till] = first.settings.accounts;
    expect(till).toEqual({ id: expect.stringMatching(/^[0-9a-f]{12}$/), name: "till-1", vlan: 30 });
    expect(first.secrets[till.id]).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(sent.at(-1)!.accounts).toEqual([{ ...till, password: first.secrets[till.id] }]);
    expect((await as("IT_TECHNICIAN", "GET", "/api/wifi/access")).body).not.toContain(first.secrets[till.id]);
    // A form that doesn’t know about them leaves them alone.
    expect((await save({})).json().settings.accounts).toEqual([till]);
    // With its hardware address it can join WPA3 at once.
    expect((await save({ accounts: [{ ...till, mac: "02-00-00-00-00-4A" }] })).json().settings.accounts).toEqual([{ ...till, mac: "02:00:00:00:00:4a" }]);
    expect(sent.at(-1)!.accounts).toEqual([{ ...till, mac: "02:00:00:00:00:4a", password: first.secrets[till.id] }]);
    expect((await save({ accounts: [{ ...till, mac: null }] })).json().settings.accounts).toEqual([till]);
    expect((await save({ accounts: [{ ...till, vlan: null }] })).json().secrets).not.toHaveProperty(till.id);
    expect(sent.at(-1)!.accounts[0]).toMatchObject({ vlan: null, password: first.secrets[till.id] });
    expect((await save({ accounts: [{ ...till, renew: true }] })).json().secrets[till.id]).not.toBe(first.secrets[till.id]);
    expect((await save({ accounts: [] })).json().settings.accounts).toEqual([]);
    expect(sent.at(-1)!.accounts).toEqual([]);
  });
  it("can have a certificate instead, handed over once", async () => {
    const [till] = (await save({ accounts: [{ name: "till-1", vlan: 30 }] })).json().settings.accounts, url = `/api/wifi/access/accounts/${till.id}/certificate`;
    expect((await as("FRONT_DESK", "POST", url)).statusCode).toBe(403);
    expect((await as("IT_TECHNICIAN", "POST", "/api/wifi/access/accounts/ffffffffffff/certificate")).statusCode).toBe(404);
    const got = (await as("IT_TECHNICIAN", "POST", url)).json(), serial = sent.at(-1)!.accounts[0].cert;
    expect(got).toMatchObject({ name: "till-1", password: "open-with-this-1", file: Buffer.from("for till-1").toString("base64") });
    expect(serial).toMatch(/^4\d{29}$/);
    const shown = await as("IT_TECHNICIAN", "GET", "/api/wifi/access"), [now] = shown.json().settings.accounts;
    expect(now.cert.until).toBe(got.until);
    for (const secret of [serial!, "open-with-this-1"]) expect(shown.body).not.toContain(secret);
    // Saving the list again, or a form from before, keeps it. A new one replaces it. Null goes back to the password.
    await save({ accounts: [{ ...now, vlan: 31 }] }); expect(sent.at(-1)!.accounts[0]).toMatchObject({ vlan: 31, cert: serial });
    await save({ accounts: [till] }); expect(sent.at(-1)!.accounts[0].cert).toBe(serial);
    await as("IT_TECHNICIAN", "POST", url); expect(sent.at(-1)!.accounts[0].cert).not.toBe(serial);
    await save({ accounts: [{ ...now, cert: null }] }); expect(sent.at(-1)!.accounts[0]).not.toHaveProperty("cert");
  });
  it("are listed for review before a certificate runs out, until someone decides", async () => {
    const [till] = (await save({ accounts: [{ name: "till-1", vlan: 30 }] })).json().settings.accounts;
    await as("IT_TECHNICIAN", "POST", `/api/wifi/access/accounts/${till.id}/certificate`);
    expect((await wifi.review.list()).items).toEqual([]);
    const settings = await wifi.settings(); settings.accounts[0].cert!.until = Date.now() + 20 * 86_400_000; await store.saveAccessSettings(settings);
    expect((await wifi.review.list()).items).toMatchObject([{ id: till.id, title: "till-1: its certificate ends in 20 days" }]);
    await wifi.review.decide(till.id, "leave", { id: "1", name: "sam" }, "Being replaced");
    expect((await wifi.review.list()).items).toMatchObject([{ settled: { by: "sam", note: "Being replaced" } }]);
    await as("IT_TECHNICIAN", "POST", `/api/wifi/access/accounts/${till.id}/certificate`);
    expect((await wifi.review.list()).items).toEqual([]);
  });
  it("need a plain name of their own", async () => {
    for (const accounts of [[{ name: "p", vlan: null, mac: "02:00" }], [{ name: "p", vlan: null, mac: "02:00:00:00:00:41" }, { name: "q", vlan: null, mac: "02-00-00-00-00-41" }], [{ name: 'a" b', vlan: null }], [{ name: "Till", vlan: null }, { name: "till", vlan: null }], [{ name: "x", vlan: 5000 }]]) expect((await save({ accounts })).statusCode).toBe(400);
    expect((await save({ accounts: [{ name: "a b", vlan: null }] })).json().message).toMatch(/^Use letters/);
  });
  it("are named in the log", async () => {
    const [till] = (await save({ accounts: [{ name: "till-1", vlan: 30 }] })).json().settings.accounts;
    answers = [{ n: 1, at: 1, mac: MAC, from: "AP 1", ok: true, why: "account", account: till.id, vlan: 30 }];
    expect((await as("IT_TECHNICIAN", "GET", "/api/wifi/access")).json().status.answers).toMatchObject([{ why: "account", note: "till-1", room: null }]);
  });
});
