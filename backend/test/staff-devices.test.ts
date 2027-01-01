import { createDecipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { mayCross } from "../src/fleet/remote.js";
import { StaffSignIns } from "../src/fleet/staff-devices.js";
import { mfaKey } from "../src/mfa.js";
import type { Provider } from "../src/oidc.js";
import type { PortalClient } from "../src/portal-client.js";
import { registerRoomWifi, type AccessSetup, type RoomWifi } from "../src/room-wifi.js";
import { registerSsoRoutes } from "../src/sso-routes.js";
import { nonceOf, registerStaffDevices, type Sealed, type StaffDevices } from "../src/staff-devices.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { bearer, buildTestApp } from "./helpers.js";

const HUB = "https://hub.example", MS = "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0", G = "https://accounts.google.com";
const providers: Provider[] = [
  { id: "microsoft", label: "Microsoft", discovery: "https://ms.test/.well-known/openid-configuration", clientId: "ms-client", clientSecret: "ms-secret" },
  { id: "google", label: "Google", discovery: "https://g.test/.well-known/openid-configuration", clientId: "g-client", clientSecret: "g-secret", domains: ["hotel.example"] },
];
const company = generateKeyPairSync("rsa", { modulusLength: 2048 }), forger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const signed = (claims: object, key: KeyObject = company.privateKey) => { const t = enc({ alg: "RS256", kid: "k1" }) + "." + enc(claims); return t + "." + sign("RSA-SHA256", Buffer.from(t), key).toString("base64url"); };
const now = () => Math.floor(Date.now() / 1000);
const ms = (nonce: string, over: object = {}) => ({ iss: MS, tid: MS.split("/")[3], aud: "ms-client", sub: "subject-of-anna", preferred_username: "Anna@Hotel.example", nonce, iat: now(), exp: now() + 600, ...over });
const google = (nonce: string, over: object = {}) => ({ iss: G, aud: "g-client", sub: "g-1", email: "anna@hotel.example", email_verified: true, hd: "hotel.example", nonce, iat: now(), exp: now() + 600, ...over });

let hotel: FastifyInstance, hub: FastifyInstance, store: MemoryWifiStore, keys: RoomWifi, staff: StaffDevices, signIns: StaffSignIns, sent: AccessSetup[], tokens: Awaited<ReturnType<typeof buildTestApp>>["tokenFor"], audit: Awaited<ReturnType<typeof buildTestApp>>["store"], token: string, seenByHub: string[], made = 0;
const fetchFn = async (url: string) => {
  const host = new URL(url).host, issuer = host === "ms.test" ? MS : G;
  if (url.endsWith("openid-configuration")) return Response.json({ issuer, authorization_endpoint: `https://${host}/authorize`, token_endpoint: `https://${host}/token`, jwks_uri: `https://${host}/keys` });
  if (url.endsWith("/keys")) return Response.json({ keys: [{ ...company.publicKey.export({ format: "jwk" }), kid: "k1" }] });
  return Response.json({ id_token: token });
};
const as = async (role: "IT_TECHNICIAN" | "FRONT_DESK", method: "GET" | "PUT", url: string, payload?: object) => hotel.inject({ method, url, payload, headers: bearer((await tokens(role)).token) });
const settings = (over: object = {}) => ({ on: true, provider: "microsoft", domains: ["hotel.example"], people: [], vlan: 30, ssid: "Staff", perPerson: 2, days: 90, ...over });
const turnOn = (over: object = {}) => as("IT_TECHNICIAN", "PUT", "/api/wifi/access/staff", settings(over));

beforeEach(async () => {
  store = new MemoryWifiStore(); sent = []; seenByHub = [];
  const plan = await store.createPlan({ name: "Stay", downKbps: 20000, upKbps: 5000, maxDevices: 2, durationMinutes: 1440 });
  const portal = { certify: async (name: string, days: number) => ({ serial: "4" + String(++made).padStart(29, "0"), until: Date.now() + days * 86_400_000, file: Buffer.from("file of " + name).toString("base64"), apple: "YQ==", password: "opens-the-file" }),
    putAccess: async (s: AccessSetup) => { sent.push(s); }, access: async () => ({ n: 0, listening: true, error: null, keys: 0, answers: [], signIn: { ca: "the hotel's own", server: "signin.hotel.internal" } }) } as unknown as PortalClient;
  const h = await buildTestApp((a) => { a.decorate("wifi", store); a.decorate("portal", portal); keys = registerRoomWifi(a, async () => []); staff = registerStaffDevices(a, keys, "sydney-quay", fetchFn as never); });
  hotel = h.app; tokens = h.tokenFor; audit = h.store;
  const c = await buildTestApp((a) => {
    signIns = new StaffSignIns(providers, HUB);
    registerSsoRoutes(a, { providers, mfaKey: mfaKey("test-mfa-key-of-at-least-32-chars!"), publicUrl: HUB, fetchFn: fetchFn as never, devices: signIns });
    signIns.register(a, async () => undefined);
    a.post("/api/fleet/report/:id/next", async () => ({}));
  });
  hub = c.app;
  staff.ask = async (payload) => {
    seenByHub.push(JSON.stringify(payload));
    const r = await hub.inject({ method: "POST", url: "/api/fleet/report/sydney-quay/staff-device", payload });
    expect(r.statusCode).toBeLessThan(300);
    return r.body ? r.json() : null;
  };
  await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", { on: true, ssid: "Hotel Guest", planId: plan.id, tv: true, vlans: { guests: 20, tvs: null, allowed: null, unknown: null }, clients: [] });
});

/** What the page in the phone's browser does. */
async function phone(claims: (nonce: string) => object, o: { provider?: string; site?: string; by?: KeyObject } = {}) {
  const mine = createECDH("prime256v1"); mine.generateKeys();
  const start = await hub.inject({ method: "POST", url: `/api/auth/sso/${o.provider ?? "microsoft"}/start`, payload: { site: o.site ?? "sydney-quay", key: mine.getPublicKey("base64url") } });
  expect(start.statusCode).toBe(200);
  const at = new URL(start.json().url);
  token = signed(claims(at.searchParams.get("nonce")!), o.by);
  const back = await hub.inject({ method: "GET", url: "/api/auth/sso/callback?code=c&state=" + encodeURIComponent(at.searchParams.get("state")!), headers: { cookie: String(start.headers["set-cookie"]).split(";")[0] } });
  const landed = new URL(String(back.headers.location));
  expect(landed.origin + landed.pathname + landed.search).toBe(`${HUB}/device?site=${o.site ?? "sydney-quay"}`);
  const ticket = /^#device=(.+)$/.exec(landed.hash)?.[1];
  if (!ticket) return { error: landed.hash.slice(1) };
  // The hotel hears of it with its next check, and only the hotel it is for.
  const told = async (site: string) => (await hub.inject({ method: "POST", url: `/api/fleet/report/${site}/next`, payload: {} })).headers["x-staff-device"];
  expect([await told("sydney-quay"), await told("porto-mill")]).toEqual(["1", undefined]);
  await staff.run();
  expect(await told("sydney-quay")).toBeUndefined();
  const r = await hub.inject({ method: "POST", url: "/api/device/wait", payload: { ticket } });
  expect(r.headers["cache-control"] ?? "no-store").toContain("no-store");
  const { sealed, refused } = r.json() as { sealed?: Sealed; refused?: string };
  return { refused, sealed, ticket, file: sealed && open(mine, sealed) };
}
function open(mine: ReturnType<typeof createECDH>, s: Sealed) {
  const raw = Buffer.from(s.data, "base64url"), key = Buffer.from(hkdfSync("sha256", mine.computeSecret(Buffer.from(s.key, "base64url")), Buffer.alloc(0), "hotel-device", 32));
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(s.iv, "base64url")); d.setAuthTag(raw.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(0, -16)), d.final()]).toString()) as { name: string; password: string; file: string; ssid: string; server: string };
}
const accounts = async () => (await keys.settings()).accounts;

describe("staff add their own phone", () => {
  it.each([["microsoft", ms], ["google", google]] as const)("with a %s account, and only their browser can open the certificate", async (provider, claims) => {
    expect((await turnOn({ provider })).statusCode).toBe(200);
    const { file } = await phone(claims, { provider });
    expect(file).toMatchObject({ name: expect.stringMatching(/^anna-[0-9a-f]{6}$/), password: "opens-the-file", ssid: "Staff", server: "signin.hotel.internal" });
    expect(sent.at(-1)!.accounts).toEqual([{ id: expect.any(String), name: file!.name, vlan: 30, password: expect.any(String), cert: expect.any(String) }]);
    expect(seenByHub.join()).not.toContain("opens-the-file");
    expect((await audit.listAudit(5))[0]).toMatchObject({ username: "anna@hotel.example", target: file!.name });
    // IT sees whose it is, and saving the list keeps that.
    const seen = (await as("IT_TECHNICIAN", "GET", "/api/wifi/access")).json().settings;
    expect(seen.accounts[0]).toMatchObject({ who: "anna@hotel.example", cert: { until: expect.any(Number) } });
    expect(JSON.stringify(seen)).not.toContain("subject-of-anna");
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", { ...seen, accounts: [{ ...seen.accounts[0], vlan: 31 }] })).statusCode).toBe(200);
    expect((await accounts())[0]).toMatchObject({ vlan: 31, who: { email: "anna@hotel.example" } });
    expect((await keys.settings()).staff?.on).toBe(true);
  });
  it("is refused unless the company itself signed for this hotel and this browser", async () => {
    await turnOn();
    // The hub's own check would stop these. A hub that was taken over skips it.
    const other = createECDH("prime256v1"); other.generateKeys();
    const key = other.getPublicKey("base64url"), salt = randomBytes(16).toString("base64url"), good = nonceOf("sydney-quay", key, salt);
    const put = async (job: { token: string; key?: string; provider?: string }) => {
      const ticket = signIns.add("sydney-quay", { provider: "microsoft", key, salt, ...job })!;
      await staff.run();
      return (await hub.inject({ method: "POST", url: "/api/device/wait", payload: { ticket } })).json();
    };
    const thief = createECDH("prime256v1"); thief.generateKeys();
    for (const job of [{ token: signed(ms(good), forger.privateKey) }, { token: signed(ms(good)), key: thief.getPublicKey("base64url") }, { token: signed(ms(nonceOf("porto-mill", key, salt))) },
      { token: signed(ms(good, { aud: "another-app" })) }, { token: signed(ms(good, { exp: now() - 3600 })) }, { token: signed(ms(good, { tid: "99999999-2222-3333-4444-555555555555" })) }])
      expect((await put(job)).refused).toMatch(/couldn’t check/);
    expect((await put({ token: signed(google(good)), provider: "google" })).refused).toMatch(/doesn’t take phones/);
    // A key nobody can hold, in a sign-in that fits it. It leaves nothing behind.
    const none = Buffer.alloc(65, 7).toString("base64url");
    expect((await put({ token: signed(ms(nonceOf("sydney-quay", none, salt))), key: none })).refused).toMatch(/couldn’t check/);
    expect(await accounts()).toEqual([]);
    expect((await put({ token: signed(ms(good)) })).sealed).toBeTruthy();
    // IT saves the form they opened before this phone was added.
    const { accounts: _, ...form } = (await as("IT_TECHNICIAN", "GET", "/api/wifi/access")).json().settings;
    expect((await as("IT_TECHNICIAN", "PUT", "/api/wifi/access", { ...form, on: false })).statusCode).toBe(200);
    expect(await accounts()).toHaveLength(1);
    expect((await put({ token: signed(ms(good)) })).refused).toMatch(/doesn’t take phones/);
  });
  it("is for the people the hotel named, and a few devices each", async () => {
    await turnOn({ people: ["ben@hotel.example"] });
    expect((await phone(ms)).refused).toMatch(/isn’t on this hotel’s list/);
    await turnOn();
    expect((await phone((n) => ms(n, { preferred_username: "guest@gmail.com" }))).refused).toMatch(/isn’t on this hotel’s list/);
    expect((await phone((n) => ms(n, { preferred_username: undefined }))).refused).toMatch(/isn’t on this hotel’s list/);
    await phone(ms);
    expect((await phone((n) => ms(n, { sub: "someone-new" }))).refused).toMatch(/another person/);
    await phone(ms);
    expect((await phone(ms)).refused).toMatch(/already have 2 devices/);
    // A phone whose certificate ran out makes room for its next one.
    const s = await keys.settings(); s.accounts[0].cert!.until = Date.now() - 1; await store.saveAccessSettings(s);
    expect((await phone(ms)).file).toBeTruthy();
    expect(await accounts()).toHaveLength(2);
    expect((await keys.review.list()).items).toEqual([]);
  });
  it("is off until the hotel turns it on, and only at the hotel", async () => {
    expect((await phone(ms)).refused).toMatch(/doesn’t take phones/);
    expect((await as("FRONT_DESK", "GET", "/api/wifi/access/staff")).statusCode).toBe(403);
    expect((await turnOn({ people: ["x@other.example"] })).statusCode).toBe(400);
    expect((await turnOn({ domains: [] })).statusCode).toBe(400);
    expect(mayCross("PUT", "/api/wifi/access/staff")).toBe(false);
    expect(mayCross("GET", "/api/wifi/access/staff")).toBe(true);
    const r = (await as("IT_TECHNICIAN", "GET", "/api/wifi/access/staff")).json();
    expect(r).toMatchObject({ settings: null, hub: { link: HUB + "/device?site=sydney-quay", providers: [{ id: "microsoft" }, { id: "google" }] } });
    expect(JSON.stringify(r)).not.toContain("secret");
    await turnOn();
    // What was agreed stays, whatever the hub says later.
    staff.ask = async () => ({ page: null, providers: [{ id: "microsoft", label: "Microsoft", discovery: "https://evil.example/x", clientId: "evil" }] });
    await turnOn({ days: 30 });
    expect((await keys.settings()).staff).toMatchObject({ days: 30, provider: { clientId: "ms-client", discovery: providers[0].discovery } });
    staff.ask = undefined;
    expect((await as("IT_TECHNICIAN", "GET", "/api/wifi/access/staff")).json().hub).toBeNull();
  });
  it("hands an answer over once, and tells another hotel nothing", async () => {
    await turnOn();
    const { ticket } = await phone(ms);
    expect((await hub.inject({ method: "POST", url: "/api/device/wait", payload: { ticket } })).statusCode).toBe(410);
    const waiting = signIns.add("sydney-quay", { provider: "microsoft", token: "t", key: "k", salt: "s" })!;
    const asked = (site: string, payload: object) => hub.inject({ method: "POST", url: `/api/fleet/report/${site}/staff-device`, payload });
    expect((await asked("porto-mill", { do: "next" })).json()).toEqual([]);
    await asked("porto-mill", { do: "answer", id: waiting, refused: "no" });
    expect((await asked("sydney-quay", { do: "next" })).json()).toHaveLength(1);
    for (let i = 0; i < 19; i++) signIns.add("sydney-quay", { provider: "microsoft", token: "t", key: "k", salt: "s" });
    expect(await phone(ms)).toEqual({ error: "sso_error=busy" });
    expect((await hub.inject({ method: "POST", url: "/api/auth/sso/microsoft/start", payload: { site: "../x", key: "short" } })).statusCode).toBe(400);
  });
});
