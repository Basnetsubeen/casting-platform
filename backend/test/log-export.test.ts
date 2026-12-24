import net from "node:net";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliver, format, registerLogExport, type LogEvent, type LogExport } from "../src/log-export.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
const event: LogEvent = { at: new Date("2026-12-24T01:02:03.004Z"), kind: "threat", id: "2000001", title: "Bad | thing\n<13>1 forged", level: "critical", fields: { action: "blocked", category: "a=b", source: "10.10.40.5", port: 443, website: null } };

describe("log lines", () => {
  it("are standard syslog with JSON", () => {
    const line = format(event, { name: "hotel-a", format: "json" });
    expect(line).toMatch(/^<34>1 2026-12-24T01:02:03\.004Z hotel-a gateway - threat - \{/);
    expect(JSON.parse(line.slice(line.indexOf("{")))).toEqual({ kind: "threat", id: "2000001", title: "Bad | thing <13>1 forged", level: "critical", action: "blocked", category: "a=b", source: "10.10.40.5", port: 443 });
  });
  it("are CEF that hostile text can't break", () => {
    expect(format(event, { name: "hotel-a", format: "cef" }).split(" - ").at(-1)).toBe(
      "CEF:0|Hotel gateway|Console|1|2000001|Bad \\| thing <13>1 forged|10|rt=1798074123004 act=blocked cat=a\\=b src=10.10.40.5 dpt=443");
  });
  it("carry their length over TCP", async () => {
    let got = "", ended = () => {}; const all = new Promise<void>((r) => (ended = r));
    const server = net.createServer((c) => c.on("data", (d) => (got += d)).on("end", () => { c.end(); ended(); }));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    await deliver({ transport: "tcp", host: "127.0.0.1", port } as LogExport, ["één", "two"]);
    await all; // closing any sooner drops a connection the server hasn't picked up yet
    await new Promise<void>((r) => server.close(() => r()));
    expect(got).toBe("5 één3 two");
    await expect(deliver({ transport: "tcp", host: "127.0.0.1", port } as LogExport, ["x"])).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });
});

describe.skipIf(!url)("log export on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url }), start = Date.parse("2031-01-01T00:00:00Z");
  let now = start, fail = false, down = false, lines: string[] = [], threats: object[] = [];
  let app: any, it_: any, desk: any, log: ReturnType<typeof registerLogExport>;
  const call = (method: string, path = "", payload?: object, headers = it_) => app.inject({ method, url: "/api/security/log-export" + path, headers, payload });
  const read = () => lines.splice(0).map((l) => JSON.parse(l.slice(l.indexOf("{"))));
  const clean = async () => {
    await db.siteConfig.deleteMany({ where: { id: { startsWith: "log-export" } } });
    await db.auditEvent.deleteMany({ where: { username: "log-test" } }); await db.alert.deleteMany({ where: { key: "log-test" } });
  };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    await clean();
    const built = await buildTestApp((a) => { log = registerLogExport(a, db, async (path) => {
      if (down) throw new Error("down");
      return path === "/events" ? { threats } : { networks: [{ id: "port2", mayOpen: false }, { id: "port5", mayOpen: true }] };
    }, async (_s, l) => { if (fail) throw Object.assign(new Error("x"), { code: "ECONNREFUSED" }); lines.push(...l); }, () => now); });
    app = built.app; it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token); desk = bearer((await built.tokenFor("FRONT_DESK")).token);
  });
  afterAll(async () => { await clean(); await app?.close(); await db.$disconnect(); });

  it("is for network staff, and needs a server before it starts", async () => {
    expect((await call("GET", "", undefined, desk)).statusCode).toBe(403);
    expect((await call("PUT", "", { enabled: true })).json().message).toBe("Enter the log server first.");
    expect((await call("PUT", "", { ca: "nope" })).statusCode).toBe(400);
    await log.run(); expect(lines).toEqual([]);
  });
  it("sends each event once, keeps its place when the server is away, and never names a guest's device", async () => {
    await db.auditEvent.create({ data: { username: "log-test", method: "PUT", route: "/old", status: 200, at: new Date(start - 1000) } });
    expect((await call("PUT", "", { enabled: true, host: "logs.example.com" })).statusCode).toBe(200);
    const threat = { sid: 7, at: start + 1, last: start + 1000, count: 1, title: "Bad", category: "c", severity: "critical", blocked: true, outgoing: true, network: "port2", device: { ip: "10.10.20.9" }, remote: "192.0.2.1", port: 80, host: "guest.example" };
    threats = [threat, { ...threat, network: "port5", device: { ip: "10.10.40.5" }, host: "staff.example" }];
    await db.auditEvent.create({ data: { username: "log-test", method: "PUT", route: "/api/rooms/:roomNumber/guest", target: "/api/rooms/101/guest?name=Someone", status: 200, at: new Date(start + 2000) } });
    await db.alert.create({ data: { key: "log-test", kind: "service", severity: "critical", title: "Down", detail: "d", page: "/", openedAt: new Date(start + 1500), clearedAt: new Date(start + 2500) } });
    now = start + 10_000; fail = true; await log.run();
    expect((await call("GET")).json()).toMatchObject({ sent: 0, lastError: "Nothing accepts logs at logs.example.com, port 6514." });
    fail = false; await log.run();
    const got = read();
    expect(got.map((e) => [e.kind, e.action ?? e.route, e.source, e.website])).toEqual([["threat", "blocked", undefined, undefined], ["threat", "blocked", "10.10.40.5", "staff.example"],
      ["alert", "opened", undefined, undefined], ["change", "/api/rooms/:roomNumber/guest", undefined, undefined], ["alert", "cleared", undefined, undefined]]);
    expect(JSON.stringify(got)).not.toMatch(/10\.10\.20\.9|Someone|101|guest\.example/);
    now += 15_000; await log.run(); expect(lines).toEqual([]);
    // The same threat again is news, with its new total.
    threats = [{ ...threat, count: 5, last: start + 20_000 }]; now += 15_000; await log.run();
    expect(read()).toMatchObject([{ kind: "threat", count: 5 }]);
  });
  it("sends the rest while security events can't be read, then catches up", async () => {
    down = true; now += 15_000;
    await db.auditEvent.create({ data: { username: "log-test", method: "POST", route: "/x", status: 403, at: new Date(now - 5000) } });
    await log.run(); expect(read()).toMatchObject([{ kind: "change", level: "low" }]);
    expect((await call("GET")).json().lastError).toMatch(/Security events can't be read/);
    down = false; threats = [{ ...threats[0], sid: 9, last: now - 4000 }]; await log.run();
    expect(read()).toMatchObject([{ id: "9" }]); expect((await call("GET")).json().lastError).toBeNull();
  });
});
