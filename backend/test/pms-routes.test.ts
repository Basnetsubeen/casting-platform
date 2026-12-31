import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { PmsServiceError } from "../src/pms/client.js";
import { personalizedWelcome, staffGuestFields } from "../src/pms/settings.js";
import { MemoryPmsStore } from "../src/pms/store.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { bearer, buildTestApp, FakePmsClient } from "./helpers.js";

const fias = { mode: "connect", host: "10.0.0.5", port: 5010, keepAliveSec: 60, charset: "utf-8" } as const;
const ohip = { gatewayUrl: "https://ohip.example.com", clientId: "id", appKey: "key", hotelId: "H1", pollSec: 120 };
const checkIn = {
  type: "checkIn",
  room: "0101",
  reservationId: "R1",
  guest: { title: "Mr", firstName: "Sam", lastName: "Taylor" },
  departure: "2026-12-10T11:00:00Z",
};

let app: FastifyInstance;
let client: FakePmsClient;
let store: MemoryPmsStore;
let admin: Record<string, string>;
let viewer: Record<string, string>;
let desk: Record<string, string>;

beforeEach(async () => {
  client = new FakePmsClient();
  store = new MemoryPmsStore(["101", "102"]);
  const built = await buildTestApp(
    (a) => {
      a.decorate("wifi", new MemoryWifiStore());
      a.decorate("reconciler", { kick: () => {} } as unknown as WifiReconciler);
    },
    { pms: { client, store } },
  );
  app = built.app;
  admin = bearer((await built.tokenFor("IT_TECHNICIAN")).token);
  viewer = bearer((await built.tokenFor("VIEWER")).token);
  desk = bearer((await built.tokenFor("FRONT_DESK")).token);
});

const put = (payload: object) => app.inject({ method: "PUT", url: "/api/pms/config", headers: admin, payload });
const getConfig = async () => (await app.inject({ url: "/api/pms/config", headers: admin })).json();
const newToken = async () => (await app.inject({ method: "POST", url: "/api/pms/webhook/token", headers: admin })).json().token as string;
const webhook = (payload: unknown, token?: string, ip = "192.0.2.10") =>
  app.inject({
    method: "POST",
    url: "/api/pms/webhook",
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    payload: payload as object,
    remoteAddress: ip,
  });

describe("PMS config", () => {
  it("returns the defaults before anything is saved", async () => {
    expect(await getConfig()).toEqual({
      adapter: "manual",
      clientSecretSet: false,
      webhookTokenSet: false,
      nameFormat: "{TITLE} {First} {LAST}",
      welcomeSentence: "Welcome {Name}",
      ignoreZeros: true,
      guestBill: "off",
      roomStatus: false,
    });
  });

  it("GET config never returns the OHIP secret", async () => {
    const res = await put({ adapter: "ohip", ohip: { ...ohip, clientSecret: "s3cret" } });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("s3cret");
    const body = await getConfig();
    expect(body).toMatchObject({ adapter: "ohip", ohip, clientSecretSet: true });
    expect(JSON.stringify(body)).not.toContain("s3cret");
    expect(client.pushed.at(-1)).toEqual({ adapter: "ohip", ohip: { ...ohip, clientSecret: "s3cret" } });
  });

  it("PUT keeps the stored secret when the field is left out", async () => {
    await put({ adapter: "ohip", ohip: { ...ohip, clientSecret: "s3cret" } });
    expect((await put({ adapter: "ohip", ohip: { ...ohip, pollSec: 60 } })).statusCode).toBe(200);
    expect((await put({ adapter: "ohip", ohip: { ...ohip, clientSecret: "  " } })).statusCode).toBe(200);
    expect((await store.settings()).ohipSecret).toBe("s3cret");
    expect(client.pushed.at(-1)).toEqual({ adapter: "ohip", ohip: { ...ohip, clientSecret: "s3cret" } });
  });

  for (const [field, value] of [["gatewayUrl", "https://attacker.example.com"], ["clientId", "other"]] as const) {
    it(`won't reuse the stored OHIP secret for a changed ${field}`, async () => {
      await put({ adapter: "ohip", ohip: { ...ohip, clientSecret: "s3cret" } });
      client.pushed = [];
      const changed = { ...ohip, [field]: value, clientSecret: "" };
      for (const url of ["/api/pms/config", "/api/pms/test"]) {
        const res = await app.inject({ method: url.endsWith("test") ? "POST" : "PUT", url, headers: admin, payload: { adapter: "ohip", ohip: changed } });
        expect(res.statusCode, url).toBe(400);
        expect(res.json().message).toBe("Enter the OHIP client secret");
      }
      expect(client.tested).toEqual([]);
      expect(client.pushed).toEqual([]);
      expect((await store.settings()).ohip).toEqual(ohip);
    });
  }

  it("asks for the OHIP secret when none is stored", async () => {
    const res = await put({ adapter: "ohip", ohip });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe("Enter the OHIP client secret");
  });

  it("refuses a plain-http OHIP gateway and a blank name format", async () => {
    expect((await put({ adapter: "ohip", ohip: { ...ohip, gatewayUrl: "http://ohip.example.com", clientSecret: "x" } })).statusCode).toBe(400);
    expect((await put({ adapter: "manual", nameFormat: "   " })).statusCode).toBe(400);
  });

  it("saves and warns when pms-service is not reachable", async () => {
    client.down = true;
    const res = await put({ adapter: "fias", fias, welcomeSentence: " Hello {Name} " });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ adapter: "fias", fias, welcomeSentence: "Hello {Name}", warning: "Saved, but the PMS service is not reachable" });
    expect((await store.settings()).adapter).toBe("fias");
  });

  it("sends no interface to pms-service for manual and webhook", async () => {
    await put({ adapter: "webhook" });
    expect(client.pushed.at(-1)).toEqual({ adapter: "none" });
  });
});

describe("POST /api/pms/test", () => {
  it("test passes settings to pms-service without saving", async () => {
    const res = await app.inject({ method: "POST", url: "/api/pms/test", headers: admin, payload: { adapter: "fias", fias } });
    expect(res.json()).toEqual({ ok: true, message: "Connected" });
    expect(client.tested).toEqual([{ adapter: "fias", fias }]);
    expect((await store.settings()).adapter).toBe("manual");
    expect(client.pushed).toEqual([]);
  });

  it("test uses the stored OHIP secret when the field is blank", async () => {
    await put({ adapter: "ohip", ohip: { ...ohip, clientSecret: "s3cret" } });
    await app.inject({ method: "POST", url: "/api/pms/test", headers: admin, payload: { adapter: "ohip", ohip: { ...ohip, clientSecret: "" } } });
    expect(client.tested.at(-1)).toEqual({ adapter: "ohip", ohip: { ...ohip, clientSecret: "s3cret" } });
  });

  it("has nothing to test for manual, and reports pms-service down", async () => {
    const res = await app.inject({ method: "POST", url: "/api/pms/test", headers: admin, payload: { adapter: "manual" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe("Nothing to test for this interface");
    client.down = true;
    const down = await app.inject({ method: "POST", url: "/api/pms/test", headers: admin, payload: { adapter: "fias", fias } });
    expect(down.json()).toEqual({ ok: false, message: "PMS service is not reachable" });
    client.down = false;
    client.test = async () => {
      throw new PmsServiceError(500, "Internal error");
    };
    const refused = await app.inject({ method: "POST", url: "/api/pms/test", headers: admin, payload: { adapter: "fias", fias } });
    expect(refused.json()).toEqual({ ok: false, message: "Internal error" });
  });
});

describe("POST /api/pms/resync", () => {
  it("passes a conflict through and reports pms-service down", async () => {
    expect((await app.inject({ method: "POST", url: "/api/pms/resync", headers: admin })).statusCode).toBe(202);
    client.resyncResult = "conflict";
    const res = await app.inject({ method: "POST", url: "/api/pms/resync", headers: admin });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("No PMS interface is running");
    client.down = true;
    expect((await app.inject({ method: "POST", url: "/api/pms/resync", headers: admin })).statusCode).toBe(503);
  });
});

describe("GET /api/pms/status", () => {
  it("reports manual as off", async () => {
    const res = await app.inject({ url: "/api/pms/status", headers: viewer });
    expect(res.json()).toEqual({ adapter: "manual", state: "off", message: null, lastEventAt: null, lastResyncAt: null });
  });

  it("status falls back when pms-service is down", async () => {
    await put({ adapter: "fias", fias });
    expect((await app.inject({ url: "/api/pms/status", headers: viewer })).json()).toMatchObject({ adapter: "fias", state: "connected" });
    client.down = true;
    expect((await app.inject({ url: "/api/pms/status", headers: viewer })).json()).toMatchObject({
      adapter: "fias",
      state: "error",
      message: "PMS service is not reachable",
    });
  });

  it("shows the webhook as connected after a call, waiting before", async () => {
    await put({ adapter: "webhook" });
    expect((await app.inject({ url: "/api/pms/status", headers: viewer })).json()).toMatchObject({ state: "off", message: "Waiting for webhook calls" });
    const token = await newToken();
    await webhook(checkIn, token);
    const body = (await app.inject({ url: "/api/pms/status", headers: viewer })).json();
    expect(body).toMatchObject({ adapter: "webhook", state: "connected" });
    expect(body.lastEventAt).toBeTruthy();
  });
});

describe("POST /api/pms/webhook", () => {
  beforeEach(async () => {
    await put({ adapter: "webhook" });
  });

  it("stores only a hash of the token and returns it once", async () => {
    const token = await newToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const s = await store.settings();
    expect(s.webhookTokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(await getConfig())).not.toContain(token);
    expect((await getConfig()).webhookTokenSet).toBe(true);
  });

  it("webhook rejects a missing or wrong token", async () => {
    await newToken();
    expect((await webhook(checkIn)).statusCode).toBe(401);
    expect((await webhook(checkIn, "wrong")).statusCode).toBe(401);
    expect(store.byRoom.get("101")!.reservationId).toBeNull();
  });

  it.each([
    [{language:"es-MX",bookingLocale:"en-US",bookingCountry:"JP"}, "es-MX"],
    [{language:"",bookingLocale:"ne_NP",bookingCountry:"JP"}, "ne_NP"],
    [{bookingCountry:"jp"}, "und-JP"],
    [{}, null],
  ] as const)("keeps the most specific booking language for %j", async (fields, expected) => {
    const res = await webhook({ ...checkIn, guest:{ ...checkIn.guest, ...fields } }, await newToken());
    expect(res.statusCode).toBe(202);
    expect(store.byRoom.get("101")!.guestLanguage).toBe(expected);
  });

  it("applies a valid check-in", async () => {
    const res = await webhook(checkIn, await newToken());
    expect(res.statusCode).toBe(202);
    expect(store.byRoom.get("101")).toMatchObject({ reservationId: "R1", guestDisplayName: "MR Sam TAYLOR", guestSource: "PMS" });
  });

  it("webhook answers 503 when the event fails to apply, so the sender retries", async () => {
    const token = await newToken();
    store.setGuest = async () => {
      throw new Error("database down");
    };
    const res = await webhook(checkIn, token);
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toMatch(/Taylor/i);
    expect(store.events.at(-1)).toMatchObject({ result: "ERROR" });
  });

  it("webhook rejects a bad body", async () => {
    const token = await newToken();
    for (const body of [{ type: "resyncEnd", complete: true }, { ...checkIn, room: "x".repeat(50) }, { type: "checkOut", room: "101" }, ["Taylor"]]) {
      const res = await webhook(body, token);
      expect(res.statusCode).toBe(400);
      expect(res.json().message).toBe("Invalid PMS event");
    }
    expect(store.events).toEqual([]);
  });

  it("webhook is refused while another interface is selected", async () => {
    const token = await newToken();
    await put({ adapter: "fias", fias });
    const res = await webhook(checkIn, token);
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toBe("The webhook interface is not enabled");
  });

  it("webhook locks out after repeated bad tokens", async () => {
    const token = await newToken();
    for (let i = 0; i < 10; i++) expect((await webhook(checkIn, "nope")).statusCode).toBe(401);
    expect((await webhook(checkIn, token)).statusCode).toBe(429);
    expect((await webhook(checkIn, token, "192.0.2.99")).statusCode).toBe(202);
  });
});

describe("GET /api/pms/events", () => {
  it("the event log shows the name of a guest who is still in the room, and none after checkout", async () => {
    await put({ adapter: "webhook" });
    const token = await newToken();
    await webhook(checkIn, token);
    let rows = (await app.inject({ url: "/api/pms/events?room=101", headers: desk })).json();
    expect(rows).toEqual([expect.objectContaining({ type: "checkIn", room: "101", reservationId: "R1", result: "APPLIED", guestName: "MR Sam TAYLOR" })]);
    expect(JSON.stringify(store.events)).not.toMatch(/Taylor/i);

    await webhook({ type: "checkOut", room: "101", reservationId: "R1" }, token);
    rows = (await app.inject({ url: "/api/pms/events", headers: viewer })).json();
    expect(rows.map((r: { type: string }) => r.type)).toEqual(["checkOut", "checkIn"]);
    expect(rows.every((r: { guestName: unknown }) => r.guestName === null)).toBe(true);
    expect((await app.inject({ url: "/api/pms/events?room=102", headers: viewer })).json()).toEqual([]);
  });

  it("shows guest names only to roles with guests.manage", async () => {
    await put({ adapter: "webhook" });
    await webhook(checkIn, await newToken());
    const rows = (await app.inject({ url: "/api/pms/events?room=101", headers: viewer })).json();
    expect(rows).toEqual([expect.objectContaining({ type: "checkIn", reservationId: "R1", guestName: null })]);
    expect(JSON.stringify(rows)).not.toMatch(/Taylor/i);
  });

  it("needs system.view and config.manage", async () => {
    expect((await app.inject({ url: "/api/pms/events" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/pms/config", headers: viewer })).statusCode).toBe(403);
  });
});

describe("rooms and TV", () => {
  it("guest-experience uses the welcome sentence", async () => {
    expect(await personalizedWelcome(store, "MR Sam TAYLOR", "Hotel Lumen")).toBe("Welcome MR Sam TAYLOR");
    await store.saveSettings({ ...(await store.settings()), welcomeSentence: "Welcome to {Hotel}, {Name}" });
    expect(await personalizedWelcome(store, "MR Sam TAYLOR", "Hotel Lumen")).toBe("Welcome to Hotel Lumen, MR Sam TAYLOR");
    expect(await personalizedWelcome(store, null, "Hotel Lumen")).toBeNull();
  });

  it("staff checkout clears the PMS fields", () => {
    expect(staffGuestFields(null, "MR Sam TAYLOR")).toEqual({
      guestDisplayName: null,
      guestTitle: null,
      guestFirstName: null,
      guestLastName: null,
      guestLanguage: null,
      guestVip: null,
      reservationId: null,
      guestDeparture: null,
      guestSource: null,
    });
  });

  it("a new staff-entered name is a plain manual guest without the old reservation", () => {
    expect(staffGuestFields("  Sam Taylor ", "MR Sam TAYLOR")).toEqual({
      guestDisplayName: "Sam Taylor",
      guestSource: "MANUAL",
      guestTitle: null,
      guestFirstName: null,
      guestLastName: null,
      guestLanguage: null,
      guestVip: null,
      reservationId: null,
      guestDeparture: null,
    });
  });

  it("an unchanged staff-entered name keeps the PMS guest as it is", () => {
    expect(staffGuestFields("MR Sam TAYLOR", "MR Sam TAYLOR")).toEqual({ guestDisplayName: "MR Sam TAYLOR" });
  });
});
