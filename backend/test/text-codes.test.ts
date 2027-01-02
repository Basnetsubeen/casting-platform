import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerAreaRoutes } from "../src/area-routes.js";
import type { AreaInput } from "../src/areas.js";
import { registerPortalRoutes } from "../src/portal-routes.js";
import { COUNTRIES, dialled, registerTextCodes, twilio, type SendText, type TextSettings } from "../src/text-codes.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { bearer, buildTestApp } from "./helpers.js";

const LOBBY = "10.10.30.8", ELSEWHERE = "10.10.40.4", SECRET = "s".repeat(32);
const SETTINGS = { on: true, account: "AC" + "0".repeat(32), key: "SK" + "1".repeat(32), secret: SECRET, from: "+61400000000", countries: ["AU", "NZ"], perDay: 50 };
let app: FastifyInstance, store: MemoryWifiStore, it_: Record<string, string>, desk: Record<string, string>, sent: { to: string; text: string }[], answer: Awaited<ReturnType<SendText>> | Error, rows: Map<string, unknown>, areaId: string;

beforeEach(async () => {
  store = new MemoryWifiStore(); sent = []; answer = { ok: true }; rows = new Map();
  const db = { siteConfig: {
    findUnique: async ({ where }: { where: { id: string } }) => (rows.has(where.id) ? { payload: rows.get(where.id) } : null),
    upsert: async ({ where, update }: { where: { id: string }; update: { payload: unknown } }) => void rows.set(where.id, update.payload),
  } } as unknown as PrismaClient;
  const built = await buildTestApp((a) => {
    a.decorate("wifi", store);
    a.decorate("portal", { lookup: async (ip: string) => "aa:bb:cc:dd:ee:" + ip.split(".")[3].padStart(2, "0") } as never);
    a.decorate("reconciler", { kick: () => undefined } as unknown as WifiReconciler);
    registerTextCodes(a, db, async (_s, to, text) => { sent.push({ to, text }); if (answer instanceof Error) throw answer; return answer; });
    registerPortalRoutes(a, db);
    registerAreaRoutes(a);
  });
  app = built.app;
  it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token);
  desk = bearer((await built.tokenFor("FRONT_DESK")).token);
});
afterEach(() => { vi.useRealTimers(); });

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: object, headers = it_) => app.inject({ method, url, headers, payload });
const input = (over: Partial<AreaInput> = {}): AreaInput => ({ name: "Lobby", kind: "PUBLIC", bindings: [{ subnet: "10.10.30.0/24" }], portalId: null, methods: ["sms"], freePlanId: null, roomPlanIds: [], vip: [], rememberDays: 0, landingUrl: null, password: null, stayOnPage: false, brand: null, ...over });
async function open(over = {}) {
  await store.createPlan({ name: "Lobby", downKbps: 5000, upKbps: 1000, maxDevices: 2, durationMinutes: 60, priceCents: 0, isFreePlan: true });
  expect((await call("PUT", "/api/wifi/texts", { ...SETTINGS, ...over })).statusCode).toBe(200);
  areaId = (await store.createArea({ ...input(), secret: "s3cret" })).id;
}
const ask = (number = "0412 345 678", country = "AU", ip = LOBBY) => app.inject({ method: "POST", url: "/api/portal/sms", payload: { country, number }, remoteAddress: ip });
const enter = (code: string, ip = LOBBY) => app.inject({ method: "POST", url: "/api/portal/signin", payload: { method: "sms", code }, remoteAddress: ip });
const codeIn = (n = sent.length - 1) => /\b(\d{6})\b/.exec(sent[n].text)![1];

describe("phone numbers", () => {
  it("are read the way people write them, and only for the countries the hotel chose", () => {
    const au = ["AU"];
    for (const n of ["0412 345 678", "412345678", "+61 412 345 678", "0061412345678", "(0412) 345-678"]) expect([n, dialled("AU", n, au)]).toEqual([n, "+61412345678"]);
    for (const n of ["", "12", "+44 7700 900123", "0412 345 678 999 999", "0412x45678", "+0412345678", "*100#"]) expect([n, dialled("AU", n, au)]).toEqual([n, null]);
    expect(dialled("GB", "07700 900123", au)).toBeNull();
    expect(dialled("XX", "0412345678", ["XX"])).toBeNull();
  });
  it("keep their first zero where it belongs to the number", () => {
    expect(dialled("CI", "07 12 34 56 78", ["CI"])).toBe("+2250712345678");
  });
  it("don't let an expensive island through as the United States", () => {
    expect(dialled("US", "202 555 0143", ["US"])).toBe("+12025550143");
    for (const island of ["242 555 0143", "+1 876 555 0143", "1 809 555 0143"]) expect([island, dialled("US", island, ["US"])]).toEqual([island, null]);
    expect(dialled("JM", "658 555 0143", ["JM"])).toBe("+16585550143");
  });
  it("have a country list without the same code twice, unless countries share it", () => {
    expect(new Set(COUNTRIES.map((c) => c.iso)).size).toBe(COUNTRIES.length);
    expect(COUNTRIES.every((c) => /^[A-Z]{2}$/.test(c.iso) && /^[1-9]\d{0,2}$/.test(c.dial))).toBe(true);
    expect(COUNTRIES.find((c) => c.iso === "KZ")!.dial).toBe("7");
    expect(COUNTRIES.find((c) => c.iso === "BS")!.dial).toBe("1");
  });
});

describe("signing in with a text message", () => {
  it("sends a code to the phone, and that code gets this device online once", async () => {
    await open();
    expect((await app.inject({ url: "/api/portal/config", remoteAddress: LOBBY })).json()).toMatchObject({ methodTerms: false, methodSms: true, textCountries: [{ iso: "AU", dial: "61" }, { iso: "NZ", dial: "64" }] });
    expect((await ask()).statusCode).toBe(204);
    expect(sent).toEqual([{ to: "+61412345678", text: expect.stringContaining("Guest Wi-Fi") }]);
    const code = codeIn();
    // Another device can't use it, even with the right code.
    expect((await enter(code, "10.10.30.9")).statusCode).toBe(400);
    expect((await enter(code)).json()).toMatchObject({ online: true, planName: "Lobby" });
    expect((await enter(code)).statusCode).toBe(400);
    expect((await store.listSessions({ active: true }))[0]).toMatchObject({ method: "TERMS", areaId });
    // The number is used once and kept nowhere.
    expect(JSON.stringify([...rows.values(), await store.listSessions({})])).not.toContain("412345678");
  });

  it("gives five tries, and ten minutes", async () => {
    await open(); await ask();
    const code = codeIn(), wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) expect((await enter(wrong)).statusCode).toBe(400);
    expect((await enter(code)).statusCode).toBe(400);
    vi.useFakeTimers({ now: Date.now() + 31_000, toFake: ["Date"] });
    await ask();
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    expect((await enter(codeIn())).statusCode).toBe(400);
  });

  it("only works where the area allows it", async () => {
    await open();
    expect((await ask("0412 345 678", "AU", ELSEWHERE)).statusCode).toBe(403);
    expect((await enter("123456", ELSEWHERE)).statusCode).toBe(403);
    await store.updateArea(areaId, { methods: ["code"] });
    expect((await ask()).statusCode).toBe(403);
    expect(sent).toEqual([]);
  });

  it("isn't offered while texts are switched off", async () => {
    await open({ on: false });
    expect((await app.inject({ url: "/api/portal/config", remoteAddress: LOBBY })).json().methodSms).toBe(false);
    expect((await ask()).statusCode).toBe(403);
  });
});

describe("what texts can cost", () => {
  it("is limited for each device and each number", async () => {
    await open();
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    expect((await ask()).statusCode).toBe(204);
    expect((await ask()).statusCode).toBe(429); // half a minute between two
    for (let i = 0; i < 2; i++) { vi.setSystemTime(Date.now() + 31_000); expect((await ask("041234567" + i)).statusCode).toBe(204); }
    vi.setSystemTime(Date.now() + 31_000);
    expect((await ask("0412345679")).statusCode).toBe(429);
    // Other devices can't keep sending to one person either.
    expect((await ask("0412345678", "AU", "10.10.30.21")).statusCode).toBe(204);
    expect((await ask("0412345678", "AU", "10.10.30.22")).statusCode).toBe(204);
    expect((await ask("0412345678", "AU", "10.10.30.23")).statusCode).toBe(429);
    expect(sent).toHaveLength(5);
  });
  it("stops at the day's limit, however many devices ask at once", async () => {
    await open({ perDay: 3 });
    const all = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => ask("041234567" + n, "AU", "10.10.30.3" + n)));
    expect(all.map((r) => r.statusCode).sort()).toEqual([204, 204, 204, 503, 503, 503]);
    expect(sent).toHaveLength(3);
    expect((await call("GET", "/api/wifi/texts")).json().today).toBe(3);
  });
  it("never sends to a country that wasn't chosen", async () => {
    await open();
    expect((await ask("7700 900123", "GB")).statusCode).toBe(400);
    expect((await ask("+44 7700 900123")).statusCode).toBe(400);
    expect(sent).toEqual([]);
  });
});

describe("when a text can't be sent", () => {
  it("blames the number only when the provider does", async () => {
    await open();
    answer = { ok: false, status: 400, code: 21211 };
    expect((await ask()).statusCode).toBe(400);
    for (const bad of [{ ok: false as const, status: 401, code: 20003 }, new Error("timeout")]) {
      answer = bad;
      expect((await ask("0412345678", "AU", bad instanceof Error ? "10.10.30.41" : "10.10.30.42")).statusCode).toBe(503);
    }
    const seen = (await call("GET", "/api/wifi/texts")).json();
    expect(seen.problem.text).toContain("didn’t answer");
    answer = { ok: true };
    await ask("0412345670", "AU", "10.10.30.43");
    expect((await call("GET", "/api/wifi/texts")).json().problem).toBeNull();
  });
});

describe("the settings", () => {
  it("never show the secret again, and keep it when it is left out", async () => {
    await open();
    const { secret: _s, ...rest } = SETTINGS, r = await call("PUT", "/api/wifi/texts", { ...rest, perDay: 60 });
    expect(r.json()).toMatchObject({ settings: { perDay: 60 }, hasSecret: true, ready: true });
    expect(r.body + (await call("GET", "/api/wifi/texts")).body).not.toContain(SECRET);
    expect((rows.get("text-codes") as TextSettings).secret).toBe(SECRET);
    // A secret belongs to its key.
    expect((await call("PUT", "/api/wifi/texts", { ...rest, key: "SK" + "2".repeat(32) })).statusCode).toBe(400);
  });
  it("are for network staff, and are checked", async () => {
    for (const [m, u] of [["GET", ""], ["PUT", ""], ["POST", "/test"]] as const) expect((await call(m, "/api/wifi/texts" + u, m === "GET" ? undefined : {}, desk)).statusCode).toBe(403);
    for (const bad of [{ account: "AC1" }, { key: "x" }, { from: "a name that is too long" }, { from: "12345678" }, { countries: [] }, { countries: ["XX"] }, { perDay: 0 }, { secret: "short" }, { more: 1 }])
      expect([bad, (await call("PUT", "/api/wifi/texts", { ...SETTINGS, ...bad })).statusCode]).toEqual([bad, 400]);
    for (const from of ["+61400000000", "GrandHotel", "MG" + "a".repeat(32)]) expect((await call("PUT", "/api/wifi/texts", { ...SETTINGS, from })).statusCode).toBe(200);
  });
  it("can be tried with one text", async () => {
    expect((await call("POST", "/api/wifi/texts/test", { number: "+61412345678" })).statusCode).toBe(409);
    await open();
    expect((await call("POST", "/api/wifi/texts/test", { number: "+61412345678" })).statusCode).toBe(204);
    answer = { ok: false, status: 401, code: 20003 };
    expect((await call("POST", "/api/wifi/texts/test", { number: "+61412345678" })).json().message).toContain("20003");
    expect((await call("POST", "/api/wifi/texts/test", { number: "+447700900123" })).statusCode).toBe(400);
  });
  it("must be there before an area can use them, with a free plan", async () => {
    expect((await call("POST", "/api/wifi/areas", input())).json().message).toContain("text messages");
    expect((await call("PUT", "/api/wifi/texts", SETTINGS)).statusCode).toBe(200);
    expect((await call("POST", "/api/wifi/areas", input())).json().message).toContain("plan");
    await store.createPlan({ name: "Lobby", downKbps: 5000, upKbps: 1000, maxDevices: 2, durationMinutes: 60, priceCents: 0, isFreePlan: true });
    expect((await call("POST", "/api/wifi/areas", input())).statusCode).toBe(201);
  });
});

it("asks the provider over HTTPS with the key, and follows nobody elsewhere", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const reply = (status: number, body: unknown) => async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response(JSON.stringify(body), { status }); };
  const s = SETTINGS as TextSettings;
  expect(await twilio(s, "+61412345678", "Hi", reply(201, { sid: "SM1" }))).toEqual({ ok: true });
  expect(seen[0].url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${s.account}/Messages.json`);
  expect(seen[0].init).toMatchObject({ method: "POST", redirect: "error", headers: { authorization: "Basic " + Buffer.from(s.key + ":" + s.secret).toString("base64") } });
  expect(Object.fromEntries(seen[0].init.body as URLSearchParams)).toEqual({ To: "+61412345678", From: "+61400000000", Body: "Hi" });
  await twilio({ ...s, from: "MG" + "a".repeat(32) }, "+61412345678", "Hi", reply(201, {}));
  expect(Object.fromEntries(seen[1].init.body as URLSearchParams)).toMatchObject({ MessagingServiceSid: "MG" + "a".repeat(32) });
  expect(await twilio(s, "+1", "Hi", reply(400, { code: 21211, message: "private" }))).toEqual({ ok: false, status: 400, code: 21211 });
  expect(await twilio(s, "+1", "Hi", async () => new Response("<html>", { status: 502 }))).toEqual({ ok: false, status: 502, code: null });
});
