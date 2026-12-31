import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import type { PortalClient } from "../src/portal-client.js";
import { registerPortalRoutes } from "../src/portal-routes.js";
import { registerRoomWifi, type AccessAnswer, type AccessSetup, type RoomWifi } from "../src/room-wifi.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import type { WifiCode, WifiPlan } from "../src/wifi.js";
import { bearer, buildTestApp } from "./helpers.js";

const CA = "-----BEGIN CERTIFICATE-----\nTUlJQg==\n-----END CERTIFICATE-----\n", PHONE = "3a:11:22:33:44:f5", LATER = "7e:11:22:33:44:01", IP = "10.10.20.60";
let app: FastifyInstance, store: MemoryWifiStore, wifi: RoomWifi, plan: WifiPlan, code: WifiCode, sent: AccessSetup[], answers: AccessAnswer[], ca: string | null, macs: Map<string, string>, token: string;
const put = (over: object = {}) => app.inject({ method: "PUT", url: "/api/wifi/access", headers: bearer(token), payload: { on: true, ssid: "Hotel & Guest", planId: plan.id, tv: true, vlans: { guests: 20, tvs: null, allowed: null, unknown: null }, clients: [], passpoint: "WiFi.Hotel.example", ...over } });
const get = (kind: string, ip = IP) => app.inject({ url: "/api/portal/passpoint?kind=" + kind, remoteAddress: ip });
const online = async (mac = PHONE, ip = IP) => { macs.set(ip, mac); return store.startSession({ mac, ip, method: "CODE", planId: plan.id, codeId: code.id, downKbps: 1, upKbps: 1, startedAt: new Date(), expiresAt: new Date("2030-01-03T10:00:00.000Z") }); };

beforeEach(async () => {
  store = new MemoryWifiStore(); sent = []; answers = []; ca = CA; macs = new Map([["10.10.20.61", LATER]]);
  plan = await store.createPlan({ name: "Stay", downKbps: 20000, upKbps: 5000, maxDevices: 1, durationMinutes: 1440 });
  const portal = { putAllowlist: async () => {}, counters: async () => [], health: async () => ({ ok: true, applied: true }), lookup: async (ip: string) => macs.get(ip) ?? null, ipOf: async (mac: string) => [...macs].find(([, m]) => m === mac)?.[0] ?? null,
    putAccess: async (s: AccessSetup) => { sent.push(s); }, access: async () => ({ on: true, listening: true, error: null, keys: 0, n: answers.length, answers, signIn: { on: true, up: true, error: null, server: "s", ca, print: null } }) } as unknown as PortalClient;
  const built = await buildTestApp((a) => { a.decorate("wifi", store); a.decorate("portal", portal); a.decorate("reconciler", { kick: () => undefined } as unknown as WifiReconciler); registerPortalRoutes(a); wifi = registerRoomWifi(a, async () => []); });
  app = built.app; token = (await built.tokenFor("IT_TECHNICIAN")).token;
  [code] = await store.createCodes(["HK7PWXQ2MN4R"], { kind: "GUEST", planId: plan.id, createdBy: "x", roomNumber: "1207" });
});

describe("Passpoint", () => {
  it("is told to the gateway only while it is on, and needs a network for guests", async () => {
    expect((await put()).json().settings.passpoint).toBe("wifi.hotel.example");
    expect(sent.at(-1)!.passpoint).toBe("wifi.hotel.example");
    // An older page that doesn't know about it leaves it alone.
    expect((await put({ passpoint: undefined })).json().settings.passpoint).toBe("wifi.hotel.example");
    expect((await put({ vlans: { guests: null, tvs: null, allowed: null, unknown: null } })).statusCode).toBe(400);
    expect((await put({ passpoint: "not a domain" })).statusCode).toBe(400);
    await put({ passpoint: null });
    expect(sent.at(-1)).not.toHaveProperty("passpoint");
  });
  it("gives a signed-in iPhone a file with its own code that ends with the stay", async () => {
    await put(); await online();
    expect((await app.inject({ url: "/api/portal/status", remoteAddress: IP })).json().passpoint).toBe(true);
    const r = await get("apple");
    expect(r.headers["content-type"]).toBe("application/x-apple-aspen-config");
    expect(r.headers["cache-control"]).toContain("no-store");
    for (const part of ["<key>IsHotspot</key><true/>", "<key>DomainName</key><string>wifi.hotel.example</string>", `<string>${code.id}@wifi.hotel.example</string>`, "<string>HK7PWXQ2MN4R</string>", "<date>2030-01-03T10:00:00Z</date>", "Hotel &amp; Guest", "<data>TUlJQg==</data>"]) expect(r.body).toContain(part);
  });
  it("gives an Android phone the same in Android’s own form", async () => {
    await put(); await online();
    const r = await get("android");
    expect(r.headers).toMatchObject({ "content-type": "application/x-wifi-config", "content-transfer-encoding": "base64" });
    expect(r.headers["content-disposition"]).toBeUndefined();
    const outer = Buffer.from(r.body, "base64").toString(), edge = /boundary=(\S+)/.exec(outer)![1], parts = outer.split("--" + edge);
    expect(parts).toHaveLength(4);
    expect(parts[3]).toBe("--\n");
    const [profile, cert] = parts.slice(1, 3).map((p) => p.trim().split("\n\n"));
    expect(profile[0]).toContain("application/x-passpoint-profile");
    expect(cert[0]).toContain("application/x-x509-ca-cert");
    expect(cert[1]).toBe("TUlJQg==");
    const tree = Buffer.from(profile[1], "base64").toString();
    for (const [k, v] of Object.entries({ FQDN: "wifi.hotel.example", Realm: "wifi.hotel.example", Username: `${code.id}@wifi.hotel.example`, Password: Buffer.from("HK7PWXQ2MN4R").toString("base64"), EAPType: "21", InnerMethod: "MS-CHAP-V2", ExpirationDate: "2030-01-03T10:00:00Z", FriendlyName: "Hotel &amp; Guest" })) expect(tree).toContain(`<NodeName>${k}</NodeName><Value>${v}</Value>`);
    expect(tree).not.toContain("AAAServerTrustedNames");
  });
  it("gives nothing to anyone else", async () => {
    await put();
    expect((await get("apple")).statusCode).toBe(403);
    const s = await online();
    expect((await get("apple", "10.10.20.61")).statusCode).toBe(403);
    expect((await get("windows")).statusCode).toBe(400);
    ca = null; expect((await get("apple")).statusCode).toBe(503); ca = CA;
    await put({ passpoint: null }); expect((await get("apple")).statusCode).toBe(403);
    await put(); await store.updateCode(code.id, { revokedAt: new Date() }); expect((await get("apple")).statusCode).toBe(403);
    await store.endSession(s.id, "REPLACED", new Date());
  });
  it("isn’t offered to a free sign-in", async () => {
    await put(); macs.set(IP, PHONE);
    await store.startSession({ mac: PHONE, ip: IP, method: "TERMS", planId: plan.id, codeId: null, downKbps: 1, upKbps: 1, startedAt: new Date(), expiresAt: new Date(Date.now() + 1e6) });
    expect((await app.inject({ url: "/api/portal/status", remoteAddress: IP })).json().passpoint).toBe(false);
    expect((await get("apple")).statusCode).toBe(403);
  });
  it("counts a phone once, although it shows another address there", async () => {
    await put(); await online();
    const joins = () => { answers = [{ n: answers.length + 1, at: Date.now(), mac: LATER, from: "AP 1", ok: true, why: "passpoint", id: code.id, vlan: 20 }]; return wifi.watch(); };
    // Another phone with the same code: the one place is taken.
    await joins(); expect((await store.activeSessions()).map((s) => s.mac)).toEqual([PHONE]);
    await get("apple"); wifi["seen"] = 0;
    await joins(); expect((await store.activeSessions()).map((s) => s.mac)).toEqual([LATER]);
  });
});
