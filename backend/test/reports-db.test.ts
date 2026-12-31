import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Message } from "../src/alerts/email.js";
import type { Reading } from "../src/alerts/checks.js";
import { readAvailability, recordServices, registerAvailability } from "../src/availability.js";
import { lastPeriod, registerReports, slotsOf } from "../src/reports.js";
import { saveSample } from "../src/trends.js";
import { bearer, buildTestApp } from "./helpers.js";

describe("the period a report covers", () => {
  const show = (every: "day" | "week" | "month", now: Date, weekday = 1) => { const { from, to } = lastPeriod({ every, weekday, hour: 7 }, now); return [from.toDateString(), to.toDateString()]; };
  it("is the last one that ended, and waits for the hour to send it", () => {
    expect(show("day", new Date(2027, 0, 14, 7))).toEqual(["Wed Jan 13 2027", "Thu Jan 14 2027"]);
    expect(show("day", new Date(2027, 0, 14, 6, 59))).toEqual(["Tue Jan 12 2027", "Wed Jan 13 2027"]);
    expect(show("week", new Date(2027, 0, 14, 9))).toEqual(["Mon Jan 04 2027", "Mon Jan 11 2027"]);
    expect(show("week", new Date(2027, 0, 11, 6))).toEqual(["Mon Dec 28 2026", "Mon Jan 04 2027"]);
    expect(show("month", new Date(2027, 0, 1, 8))).toEqual(["Tue Dec 01 2026", "Fri Jan 01 2027"]);
    expect(show("month", new Date(2027, 0, 1, 3))).toEqual(["Sun Nov 01 2026", "Tue Dec 01 2026"]);
  });
});

describe("the bars in a report", () => {
  const labels = (from: Date, to: Date) => slotsOf(from, to).map((s) => s.label);
  it("stand for three hours, a day or a week, whatever the period needs", () => {
    expect(labels(new Date(2027, 0, 13), new Date(2027, 0, 14))).toEqual(["00:00", "03:00", "06:00", "09:00", "12:00", "15:00", "18:00", "21:00"]);
    expect(labels(new Date(2027, 0, 4), new Date(2027, 0, 11))).toEqual(["Mon 4", "Tue 5", "Wed 6", "Thu 7", "Fri 8", "Sat 9", "Sun 10"]);
    expect(labels(new Date(2027, 0, 1), new Date(2027, 1, 1))).toEqual(["1 to 7", "8 to 14", "15 to 21", "22 to 28", "29 to 31"]);
    expect(labels(new Date(2027, 1, 1), new Date(2027, 2, 1))).toEqual(["1 to 7", "8 to 14", "15 to 21", "22 to 28"]);
  });
  it("follow each other without a gap, also when the clocks change", () => {
    for (const [from, to] of [[new Date(2027, 2, 28), new Date(2027, 2, 29)], [new Date(2027, 9, 1), new Date(2027, 10, 1)], [new Date(2027, 3, 1), new Date(2027, 3, 8)]]) {
      const s = slotsOf(from, to);
      expect([+s[0].from, +s.at(-1)!.to]).toEqual([+from, +to]);
      s.slice(1).forEach((x, i) => expect(+x.from).toBe(+s[i].to));
    }
  });
});

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("availability and scheduled reports on PostgreSQL", () => {
  let db: PrismaClient, t: Awaited<ReturnType<typeof buildTestApp>>, admin: Record<string, string>, viewer: Record<string, string>, run: () => Promise<void>;
  let now = 0, sent: { to: string[]; m: Message }[] = [], trouble: string | null = null;
  const service = (id: string, state: Reading["state"]): Reading => ({ id, name: "Name of " + id, state, detail: "" });
  const day = (n: number, h = 12) => +new Date(2027, 0, n, h);
  const req = (method: string, path: string, payload?: object, headers = admin) => t.app.inject({ method: method as "GET", url: path, headers, payload });
  const plan = (o: object = {}) => ({ name: "Morning", every: "day", weekday: 1, hour: 7, sections: ["availability", "incidents", "usage"], recipients: ["manager@example.com"], on: true, ...o });
  const equipment = async () => ({ items: [{ id: "sw", name: "Core <switch>" }], days: { sw: [["2027-01-13", 1440, 1430], ["2027-01-12", 1440, 1440]] as [string, number, number][] } });
  const wipe = () => Promise.all([db.serviceDay.deleteMany(), db.reportPlan.deleteMany(), db.alert.deleteMany({ where: { key: "report-test" } }), db.siteConfig.deleteMany({ where: { id: "availability" } })]);
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    db = new PrismaClient({ datasourceUrl: url });
    t = await buildTestApp((app) => {
      registerAvailability(app, db, equipment, () => now);
      ({ run } = registerReports(app, db, { equipment, lines: async () => [{ name: "Fibre", down: 900, up: 400 }], mail: async (to, build) => {
        if (trouble) return { sent: false, error: trouble };
        sent.push({ to, m: build({ hotelName: "Harbour View", consoleUrl: "https://console.example.com" }) }); return { sent: true, error: null };
      } }, () => now));
    });
    admin = bearer((await t.tokenFor("ADMINISTRATOR")).token); viewer = bearer((await t.tokenFor("VIEWER")).token);
  });
  beforeEach(async () => { await wipe(); sent = []; trouble = null; now = day(14); });
  afterAll(async () => { await wipe(); await t.app.close(); await db.$disconnect(); });

  it("counts every check in its day, and keeps unknown apart from up and down", async () => {
    for (let i = 0; i < 97; i++) await recordServices(db, [service("casting-proxy", i % 2 ? "up" : "warning"), service("pms-service", "unknown")], day(13));
    for (let i = 0; i < 3; i++) await recordServices(db, [service("casting-proxy", "down")], day(13));
    await recordServices(db, [service("casting-proxy", "up")], day(14));
    const { items } = await readAvailability(db, equipment, new Date(2027, 0, 13), new Date(2027, 0, 14), now);
    expect(items.find((i) => i.id === "casting-proxy")).toMatchObject({ kind: "service", name: "Name of casting-proxy", percent: 97, target: 99.5, met: false, downMinutes: 1.5, allowedMinutes: 0.25, days: [["2027-01-13", 97]] });
    expect(items.find((i) => i.id === "pms-service")).toMatchObject({ percent: null, met: null, checked: 0 });
    expect(items.find((i) => i.id === "sw")).toMatchObject({ kind: "equipment", percent: 99.3, met: false, downMinutes: 10, checked: 100 });
  });
  it("never rounds a miss up to its target", async () => {
    await db.serviceDay.create({ data: { day: "2027-01-13", service: "cms", name: "Console", up: 99_999, down: 1 } });
    const { items } = await readAvailability(db, async () => ({ items: [], days: {} }), new Date(2027, 0, 13), new Date(2027, 0, 14), now);
    expect(items[0].percent).toBe(99.99);
  });
  it("lets only those who manage settings change a target", async () => {
    const body = { target: 99, targets: { "casting-proxy": 90 } };
    expect((await req("PUT", "/api/ops/availability/targets", body, viewer)).statusCode).toBe(403);
    expect((await req("PUT", "/api/ops/availability/targets", { ...body, target: 101 })).statusCode).toBe(400);
    expect((await req("PUT", "/api/ops/availability/targets", body)).statusCode).toBe(200);
    for (let i = 0; i < 10; i++) await recordServices(db, [service("casting-proxy", i ? "up" : "down"), service("cms", "up")], day(13));
    const seen = (await req("GET", "/api/ops/availability?days=7", undefined, viewer)).json();
    expect(seen.items.map((i: { id: string; met: boolean; target: number }) => [i.id, i.met, i.target])).toEqual([["casting-proxy", true, 90], ["sw", true, 99], ["cms", true, 99]]);
  });

  it("sends each finished period once, starting with the next one", async () => {
    expect((await req("POST", "/api/reports", plan(), viewer)).statusCode).toBe(403);
    expect((await req("POST", "/api/reports", plan({ recipients: ["nobody"] }))).statusCode).toBe(400);
    expect((await req("POST", "/api/reports", plan())).statusCode).toBe(201);
    expect((await req("POST", "/api/reports", plan())).statusCode).toBe(409);
    await run(); expect(sent).toHaveLength(0);
    await recordServices(db, [service("casting-proxy", "up")], day(14));
    now = day(15, 6); await run(); expect(sent).toHaveLength(0);
    now = day(15, 7); await run(); await run(); expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ["manager@example.com"], m: { subject: "[Harbour View] Morning, 14 January 2027" } });
    now = day(18, 9); await run(); await run(); expect(sent).toHaveLength(2);
    expect((await req("GET", "/api/reports")).json()[0]).toMatchObject({ error: null, sentAt: new Date(now).toISOString() });
  });
  it("tries a failed email again a few times, then waits for the next period", async () => {
    await req("POST", "/api/reports", plan());
    trouble = "The mail server refused the user name or password."; now = day(15, 8);
    for (let i = 0; i < 60; i++) { await run(); now += 5 * 60_000; }
    const [p] = await db.reportPlan.findMany();
    expect(p).toMatchObject({ error: trouble, tries: 0, sentAt: null, done: "2027-01-15" });
    trouble = null; await run(); expect(sent).toHaveLength(0);
    now = day(16, 8); await run(); expect(sent).toHaveLength(1);
  });
  it("stays quiet while it is switched off", async () => {
    const { id } = (await req("POST", "/api/reports", plan({ on: false }))).json();
    now = day(15, 8); await run(); expect(sent).toHaveLength(0);
    await req("PUT", "/api/reports/" + id, plan()); await run(); expect(sent).toHaveLength(0);
    now = day(16, 8); await run(); expect(sent).toHaveLength(1);
  });
  it("puts misses first, compares with the period before, and escapes names", async () => {
    await req("POST", "/api/reports", plan({ sections: ["availability", "incidents", "usage", "internet", "security", "events"] }));
    for (let i = 0; i < 10; i++) await recordServices(db, [service("casting-proxy", "up"), service("cms", i ? "up" : "down")], day(13));
    await db.alert.create({ data: { key: "report-test", kind: "iptv", severity: "critical", title: "Channel 5 has no signal", detail: "", page: "iptv", openedAt: new Date(day(13)), clearedAt: new Date(day(13) + 45 * 60_000) } });
    await saveSample(db, { guests: 40, casting: 10, threats: 2, blocked: 2, down: 80, up: 8 }, day(13)); await saveSample(db, { guests: 20, casting: 10, threats: 0, blocked: 0, down: 80, up: 8 }, day(12));
    const [{ id }] = (await req("GET", "/api/reports")).json(), seen = (await req("GET", `/api/reports/${id}/preview`)).json();
    const of = (title: string) => seen.sections.find((s: { title: string }) => s.title === title);
    expect(of("Availability").rows.map((r: { label: string; bad?: boolean }) => [r.label, !!r.bad])).toEqual([["Name of cms", true], ["Core <switch>", true], ["Name of casting-proxy", false]]);
    expect(of("Availability").note).toBe("2 of 3 missed their target.");
    expect(of("Incidents").rows).toContainEqual({ label: "Channel 5 has no signal", value: "45 min", bad: true });
    expect(of("Guests and casting").rows).toContainEqual({ label: "Signed-in devices, on average", value: "40", before: "20" });
    expect(of("Guests and casting").rows).toContainEqual({ label: "TVs online", value: "No reading" });
    expect(of("Internet").rows).toContainEqual({ label: "Fibre, last speed test", value: "900 down, 400 up Mbps" });
    expect(of("Meetings and events").rows).toEqual([]);
    expect(of("Guests and casting").chart).toMatchObject({ title: "Signed-in devices, on average", bars: expect.arrayContaining([{ label: "12:00", value: 40 }, { label: "09:00", value: null }]) });
    expect(of("Availability").chart).toEqual({ title: "Time down", unit: " min", bars: [{ label: "Core <switch>", value: 10, bad: true }, { label: "Name of cms", value: 0.5, bad: true }] });
    expect(of("Incidents").chart.bars.filter((b: { value: number }) => b.value)).toEqual([{ label: "12:00", value: 1 }]);
    expect(of("Security").chart).toMatchObject({ title: "Threats blocked" });
    expect(of("Meetings and events").chart).toBeUndefined();
    now = day(25); // Nothing was recorded on the 24th or the day before.
    const blank = (await req("GET", `/api/reports/${id}/preview`)).json().sections.find((s: { title: string }) => s.title === "Security");
    expect(blank).toEqual({ title: "Security", note: "Nothing was recorded in this time.", rows: [] });
    now = day(14);
    expect((await req("POST", `/api/reports/${id}/send`)).statusCode).toBe(200);
    expect(sent[0].m.html).toMatch(/Time down[^]*width="100%"[^]*bgcolor="#a3211a"/); expect(sent[0].m.html).not.toMatch(/<(svg|img|script|style)/);
    expect(sent[0].m.text).toContain("Time down: Core <switch> 10 min, Name of cms 0.5 min");
    expect(sent[0].m.html).toContain("Core &#60;switch&#62;"); expect(sent[0].m.text).toContain("Channel 5 has no signal: 45 min");
    expect((await req("POST", `/api/reports/${id}/send`)).statusCode).toBe(429);
  });
});
