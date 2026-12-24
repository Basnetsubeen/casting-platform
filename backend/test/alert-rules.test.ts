import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serviceIds } from "../src/alerts/signals.js";
import { requireSignedIn } from "../src/auth.js";
import { deliver, registerAlertRules, TOPICS } from "../src/fleet/alert-rules.js";
import { isPublic, publicPost } from "../src/public-post.js";
import { bearer, buildTestApp } from "./helpers.js";

it("has a topic for everything a hotel can report", () => {
  const known = Object.values(TOPICS).flatMap((t) => Object.keys(t.services));
  expect(serviceIds.filter((s) => !known.includes(s))).toEqual([]);
  expect(new Set(known).size).toBe(known.length);
});

describe("web addresses", () => {
  it("only reaches the public internet", async () => {
    for (const a of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "192.168.1.1", "172.20.0.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::1", "2001:db8::1", "nonsense"]) expect([a, isPublic(a)]).toEqual([a, false]);
    for (const a of ["1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) expect([a, isPublic(a)]).toEqual([a, true]);
    await expect(publicPost("https://localhost/x", {})).rejects.toThrow("private network");
    await expect(publicPost("https://127.0.0.1/x", {})).rejects.toThrow("private network");
    await expect(publicPost("https://[::1]/x", {})).rejects.toThrow("private network");
    await expect(publicPost("http://example.com/x", {})).rejects.toThrow("https://");
  });
  it("posts JSON, and does not follow a redirect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "post-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=hook.test", "-addext", "subjectAltName=DNS:hook.test", "-keyout", join(dir, "k"), "-out", join(dir, "c")], { stdio: "ignore" });
    const cert = readFileSync(join(dir, "c")), got: string[] = [];
    const server = createServer({ key: readFileSync(join(dir, "k")), cert }, (req, res) => { let b = ""; req.on("data", (c) => (b += c)).on("end", () => { got.push(req.url + b); res.writeHead(req.url === "/moved" ? 302 : 200, { location: "/other" }).end(); }); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const at = `https://hook.test:${(server.address() as AddressInfo).port}`, over = { ca: cert, lookup: ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) => (o.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4))) as never };
    await publicPost(at + "/in", { text: "é" }, over);
    await expect(publicPost(at + "/moved", {}, over)).rejects.toThrow("answered 302");
    expect(got).toEqual(['/in{"text":"é"}', "/moved{}"]);
    server.close();
    rmSync(dir, { recursive: true });
  });
});

const url = process.env.FLEET_SCOPE_TEST_URL;
describe.skipIf(!url)("rules", () => {
  const db = new PrismaClient({ datasourceUrl: url }), at = Date.now(), tag = "a" + randomUUID().slice(0, 7), mine = { startsWith: tag };
  const time = (min: number) => new Date(at + min * 60_000);
  let posts: [string, { text: string }][], mails: { to: string[]; subject: string; text: string }[], broken = false, ctx: Awaited<ReturnType<typeof buildTestApp>>, admin: { authorization: string };
  const d = { env: { FLEET_MFA_KEY: "k".repeat(32), FLEET_SMTP_HOST: "mail.test", FLEET_SMTP_PORT: "587", FLEET_SMTP_FROM: "a@b.co" } as NodeJS.ProcessEnv,
    send: async (s: { recipients: string[] }, m: { subject: string; text: string }) => { mails.push({ to: s.recipients, ...m }); return []; }, post: async (u: string, b: unknown) => { if (broken) throw new Error("Couldn’t connect to it."); posts.push([u, b as { text: string }]); } };
  const rule = { name: "Asia duty", enabled: true, unitId: tag + "asia", topics: ["internet", "offline"], urgentOnly: false, channel: "chat", target: "https://chat.test/secret-token" };
  const call = (method: "GET" | "POST" | "PUT", path: string, payload?: object) => ctx.app.inject({ method, url: "/api/fleet/alert-rules" + path, headers: admin, ...(payload ? { payload } : {}) });
  const incident = (hotelId: string, service: string, over: object = {}) => db.fleetIncident.create({ data: { hotelId: tag + hotelId, service, slot: `${tag}${hotelId}:${service}`, opened: time(1), reason: "from the hotel: 239.1.1.1", score: 50, simulated: false, status: "New", ...over } });
  beforeAll(async () => {
    ctx = await buildTestApp((a) => registerAlertRules(a, db, async (req, reply) => { await requireSignedIn(req, reply); }, d as never));
    admin = bearer((await ctx.tokenFor("ADMINISTRATOR")).token);
  });
  const clear = async () => { await db.fleetIncident.deleteMany({ where: { hotelId: mine } }); await db.fleetAlertRule.deleteMany({ where: { unitId: mine } }); await db.fleetHotel.deleteMany({ where: { id: mine } }); await db.fleetUnit.deleteMany({ where: { id: mine } }); };
  beforeEach(async () => {
    posts = []; mails = []; broken = false;
    await clear();
    await db.fleetUnit.createMany({ data: ["world", "asia", "eu"].map((name) => ({ id: tag + name, name: tag + name, kind: "REGION" })) });
    await db.fleetHotel.createMany({ data: [["one", "Hotel <One>", "asia"], ["two", "Hotel Two", "eu"]].map(([id, name, unitId]) => ({ id: tag + id, name, region: "", unitId: tag + unitId, units: [tag + "world", tag + unitId] })) });
  });
  afterAll(async () => { await clear(); await db.$disconnect(); });

  it("tells the right people once, then says when it is fixed", async () => {
    await incident("one", "nftables", { opened: time(-60) }); // older than the rule
    expect((await call("POST", "", rule)).statusCode).toBe(200);
    const bad = await incident("one", "dnsmasq");
    await incident("one", "tablets"); // another topic
    await incident("one", "systemd-networkd", { simulated: true });
    await incident("two", "dnsmasq"); // another region
    await deliver(db, time(2), d as never);
    await deliver(db, time(9), d as never);
    expect(posts).toEqual([["https://chat.test/secret-token", { text: "1 alert (Asia duty)\n• Hotel <One>: address service" }]]);
    await db.fleetIncident.update({ where: { id: bad.id }, data: { closed: time(10) } });
    await deliver(db, time(11), d as never);
    await deliver(db, time(19), d as never);
    expect(posts.slice(1).map((p) => p[1].text)).toEqual(["1 fixed (Asia duty)\n• Hotel <One>: address service, fixed"]);
  });

  it("waits for urgent ones, by email, and puts a big outage in one message", async () => {
    await call("POST", "", { ...rule, unitId: tag + "world", urgentOnly: true, channel: "email", target: "a@x.co, b@x.co", topics: ["offline"] });
    await db.fleetHotel.createMany({ data: Array.from({ length: 40 }, (_, i) => ({ id: tag + "h" + i, units: [tag + "world"], name: `Hotel ${String(i).padStart(2, "0")}`, region: "" })) });
    for (let i = 0; i < 40; i++) await incident("h" + i, "fleet-reporting");
    await deliver(db, time(2), d as never);
    expect(mails).toEqual([]);
    await db.fleetIncident.updateMany({ where: { hotelId: mine }, data: { escalated: time(3) } });
    await deliver(db, time(4), d as never);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: ["a@x.co", "b@x.co"], subject: "40 alerts, 40 urgent (Asia duty)" });
    expect(mails[0].text.split("\n")).toHaveLength(17);
    expect(mails[0].text).toContain("and 25 more");
  });

  it("keeps trying when the other side is down, and shows why", async () => {
    await call("POST", "", rule);
    await incident("one", "dnsmasq");
    broken = true;
    await deliver(db, time(2), d as never);
    expect((await call("GET", "")).json().rules.find((r: { unitId: string }) => r.unitId.startsWith(tag))).toMatchObject({ failures: 1, error: "Couldn’t connect to it.", sent: 0 });
    broken = false;
    await deliver(db, time(3), d as never); // still waiting its turn
    expect(posts).toHaveLength(0);
    await deliver(db, time(7), d as never);
    expect(posts).toHaveLength(1);
    expect((await call("GET", "")).json().rules.find((r: { unitId: string }) => r.unitId.startsWith(tag))).toMatchObject({ failures: 0, error: null, sent: 1 });
  });

  it("sends each summary once when two hubs run at the same time", async () => {
    await call("POST", "", rule);
    await incident("one", "dnsmasq");
    await Promise.all([1, 2, 3].map(() => deliver(db, time(2), d as never)));
    expect(posts).toHaveLength(1);
  });

  it("never shows a saved web address, keeps it when it is left out, and refuses bad ones", async () => {
    const made = (await call("POST", "", rule)).json();
    expect(made.target).toBe("chat.test");
    expect((await db.fleetAlertRule.findFirstOrThrow({ where: { unitId: mine } })).target).not.toContain("secret");
    const { target: _, ...rest } = rule;
    expect((await call("PUT", "/" + made.id, { ...rest, name: "Renamed" })).json()).toMatchObject({ name: "Renamed", target: "chat.test" });
    expect((await call("POST", `/${made.id}/test`)).statusCode).toBe(200);
    expect(posts[0]).toEqual(["https://chat.test/secret-token", { text: "Test from Renamed\n• Alerts from this rule will arrive here." }]);
    for (const over of [{ target: "http://chat.test/x" }, { target: undefined }, { unitId: "gone" }, { topics: [] }, { channel: "email", target: "nobody" }]) expect((await call("POST", "", { ...rule, ...over })).statusCode).toBe(400);
    expect((await call("PUT", "/" + made.id, { ...rest, channel: "email" })).statusCode).toBe(400); // a web address is not an email address
    expect((await call("POST", `/${made.id}/delete`)).statusCode).toBe(200);
    expect((await call("POST", `/${made.id}/delete`)).statusCode).toBe(404);
  });
});
