import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerIptvExport } from "../src/iptv/export.js";
import { publishGuide } from "../src/iptv/guide.js";
import { nextAddress, readHeadend, registerHeadend } from "../src/iptv/headend.js";
import { bearer, buildTestApp } from "./helpers.js";

// Opt in with a fresh, migrated loopback test database. Never inherit DATABASE_URL.
const url = process.env.FLEET_SCOPE_TEST_URL;

it("hands out free addresses in order", () => {
  expect(nextAddress(new Set())).toBe("239.255.32.1");
  expect(nextAddress(new Set(["239.255.32.1", "239.255.32.2"]))).toBe("239.255.32.3");
  expect(nextAddress(new Set(Array.from({ length: 254 }, (_, i) => `239.255.32.${i + 1}`)))).toBe("239.255.33.1");
});

describe.skipIf(!url)("the headend on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  // Stands in for the host service: accepts settings, unless told to refuse, and serves a guide.
  const seen = { config: null as any, refuse: "", guide: {} as object, puts: 0 };
  let delayStatus: ((release: () => void) => void) | undefined;
  const host = createServer((req, res) => {
    let text = ""; req.on("data", (c) => (text += c)).on("end", () => {
      const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      if (req.url === "/config") { if (seen.refuse) return send(400, { message: seen.refuse }); seen.puts++; seen.config = JSON.parse(text); return send(200, { config: seen.config }); }
      if (req.url === "/guide") return send(200, seen.guide);
      if (delayStatus && req.url === "/status") {
        const hold = delayStatus;
        delayStatus = undefined;
        return hold(() => send(200, { revision: "", inputs: [] }));
      }
      return send(200, { revision: seen.config?.revision ?? "", inputs: [] });
    });
  });
  let app: any, it_: any, editor: any, headend: ReturnType<typeof registerHeadend>;
  const call = (method: string, path: string, payload?: object, headers = it_) => app.inject({ method, url: path, headers, payload });
  const input = (id: string, address: string) => ({ id, name: "Signal " + id, enabled: true, source: { type: "ip", address, port: 5000, rtp: false, interfaceName: null } });
  const clean = async () => {
    await db.siteConfig.deleteMany({ where: { id: { in: ["headend", "iptv"] } } });
    await db.iptvChannel.deleteMany({ where: { name: { startsWith: "HE " } } });
    await db.iptvGuideProgramme.deleteMany({ where: { OR: [{ guideId: { startsWith: "headend:" } }, { guideId: "he.feed" }] } });
  };
  beforeAll(async () => {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(url!).hostname);
    await clean();
    await new Promise<void>((r) => host.listen(0, "127.0.0.1", r));
    const built = await buildTestApp((a) => { registerIptvExport(a, db); headend = registerHeadend(a, db, { socketPath: "", url: `http://127.0.0.1:${(host.address() as AddressInfo).port}` }); });
    app = built.app; it_ = bearer((await built.tokenFor("IT_TECHNICIAN")).token); editor = bearer((await built.tokenFor("CONTENT_EDITOR")).token);
  });
  afterAll(async () => { await clean(); await app?.close(); host.close(); await db.$disconnect(); });

  it("adds channels to the TV network and the lineup in one step", async () => {
    expect((await call("POST", "/api/headend/channels", { channels: [{ inputId: "roof", sid: 1, name: "HE One", kind: "TV" }] })).json().message).toMatch(/port that leads to the TVs/);
    const saved = await call("PUT", "/api/headend", { version: 0, output: { interfaceName: "tv0", rtp: false }, inputs: [input("roof", "239.1.1.1"), input("line", "239.1.1.2")] });
    expect(saved.statusCode, saved.body).toBe(200);
    // Signal checks follow the headend to the same port.
    expect((await db.siteConfig.findUnique({ where: { id: "iptv" } }))?.payload).toMatchObject({ interfaceName: "tv0" });
    const added = await call("POST", "/api/headend/channels", { channels: [{ inputId: "roof", sid: 1, name: "HE One", kind: "TV", number: 9100 }, { inputId: "roof", sid: 2, name: "HE Jazz/Blues", kind: "RADIO", number: 9100 }] }, editor);
    expect(added.statusCode, added.body).toBe(201);
    expect(added.json().services.map((s: any) => [s.name, s.address, s.channel.number])).toEqual([["HE One", "239.255.32.1", 9100], ["HE Jazz Blues", "239.255.32.2", 9101]]);
    expect(await db.iptvChannel.findUnique({ where: { number: 9101 } })).toMatchObject({ kind: "RADIO", source: "udp://239.255.32.2:5000", isActive: true });
    expect((await call("POST", "/api/headend/channels", { channels: [{ inputId: "roof", sid: 1, name: "HE One", kind: "TV" }] })).json().message).toMatch(/already in the lineup/);
  });

  it("saves nothing when the service refuses, and catches two people editing at once", async () => {
    const before = await readHeadend(db);
    seen.refuse = "Two inputs use the same tuner";
    const refused = await call("PUT", "/api/headend", { version: before.version, output: {}, inputs: before.inputs });
    expect([refused.statusCode, refused.json().message]).toEqual([400, "Two inputs use the same tuner"]);
    seen.refuse = "";
    expect(await readHeadend(db)).toEqual(before);
    expect((await call("PUT", "/api/headend", { version: before.version + 5, output: {}, inputs: [] })).statusCode).toBe(409);
    expect((await call("PUT", "/api/headend", { version: before.version, output: {}, inputs: [] })).json().message).toMatch(/still uses that input/);
    expect((await call("PUT", "/api/headend", { version: before.version, output: {}, inputs: [] }, editor)).statusCode).toBe(403);
  });

  it("moves the lineup with the headend when the packet format changes", async () => {
    const h = await readHeadend(db);
    expect((await call("PUT", "/api/headend", { version: h.version, output: { rtp: true }, inputs: h.inputs })).json().services[0].channel.number).toBe(9100);
    expect((await db.iptvChannel.findUnique({ where: { number: 9100 } }))?.source).toBe("rtp://239.255.32.1:5000");
  });

  it("sets a backup signal", async () => {
    const { services } = await readHeadend(db);
    await call("PATCH", `/api/headend/channels/${services[0].id}`, { backup: { inputId: "line", sid: 7 } });
    expect(seen.config.services[0].backup).toEqual({ inputId: "line", sid: 7 });
  });

  it("keeps the broadcast guide apart from an uploaded one", async () => {
    const { services: [s] } = await readHeadend(db), now = Date.now(), at = (h: number) => new Date(now + h * 3_600_000).toISOString();
    seen.guide = { [s.id]: [{ startsAt: at(-0.5), endsAt: at(1), title: "News", description: null, age: null }, { startsAt: at(1), endsAt: at(2), title: "Film", description: "Long", age: 15 }] };
    expect(await headend.syncGuide()).toBe(2); expect(await headend.syncGuide()).toBe(2);
    await db.iptvChannel.create({ data: { number: 9200, name: "HE Feed", kind: "TV", source: "udp://239.9.9.9:1", guideId: "he.feed", isActive: true } });
    await db.$transaction((tx) => publishGuide(tx, { rows: [{ guideId: "he.feed", startsAt: new Date(now), endsAt: new Date(now + 3_600_000), title: "Feed", description: null }], invalid: [] }, now, true));
    expect((await db.iptvGuideProgramme.findMany({ where: { guideId: "headend:" + s.id }, orderBy: { startsAt: "asc" } })).map((r) => r.title)).toEqual(["News", "Film"]);
  });

  it("exports the lineup and guide", async () => {
    const list = await call("GET", "/api/admin/iptv/export/channels.m3u", undefined, editor);
    expect(list.body).toContain('tvg-chno="9100" group-title="TV",HE One\nrtp://239.255.32.1:5000\n');
    expect((await call("GET", "/api/admin/iptv/export/channels-vlc.m3u")).body).toContain("rtp://@239.255.32.1:5000");
    expect((await call("GET", "/api/admin/iptv/export/channels.xspf")).body).toContain("<title>HE Jazz&#47;Blues</title>".replace("&#47;", "/"));
    expect((await call("GET", "/api/admin/iptv/export/guide.xml")).body).toMatch(/<title>News<\/title><\/programme>/);
    expect((await call("GET", "/api/admin/iptv/export/toString")).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/admin/iptv/export/channels.m3u" })).statusCode).toBe(401);
  });

  it("hands settings back to a service that lost them", async () => {
    const { revision } = await readHeadend(db), puts = seen.puts;
    await headend.reconcile(); expect(seen.puts).toBe(puts);
    seen.config = null; await headend.reconcile(); expect(seen.config.revision).toBe(revision);
  });

  it("does not replay an older configuration over an edit while the status request is in flight", async () => {
    const old = await readHeadend(db);
    const paused = new Promise<() => void>(resolve => { delayStatus = resolve; });
    const recovery = headend.reconcile();
    const release = await paused;
    try {
      const edit = await call("PUT", "/api/headend", { version: old.version, output: { ttl: 7 }, inputs: old.inputs });
      expect(edit.statusCode).toBe(200);
    } finally {
      release();
      await recovery;
    }
    expect(seen.config.revision).toBe((await readHeadend(db)).revision);
    expect(seen.config.output.ttl).toBe(7);
  });

  it("takes a channel off the TVs, the lineup and the guide together", async () => {
    const { services: [s] } = await readHeadend(db);
    const left = await call("DELETE", `/api/headend/channels/${s.id}`);
    expect(left.json().services).toHaveLength(1);
    expect(await db.iptvChannel.findUnique({ where: { number: 9100 } })).toBeNull();
    expect(await db.iptvGuideProgramme.count({ where: { guideId: "headend:" + s.id } })).toBe(0);
  });
});
