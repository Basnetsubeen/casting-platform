import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { channelChecks, collect, tvDrop, webhookReading, type Snapshot } from "../src/alerts/checks.js";
import { AlertEngine } from "../src/alerts/engine.js";
import { registerMonitor } from "../src/alerts/monitor.js";
import { registerAudit } from "../src/audit.js";
import { noHealth } from "../src/iptv/routes.js";
import { Telemetry } from "../src/alerts/telemetry.js";
import { bearer, buildTestApp } from "./helpers.js";

it("uses distinct signal samples for opening and clearing and holds incidents during probe outages", () => {
  const channels = [{ id: "a", number: 7, source: "internal", backupSource: "private" }];
  const engine = new AlertEngine();
  const step = (sample: string, good = false, stale = false) => channelChecks(channels, {
    ...noHealth, probeStale: () => stale,
    view: () => ({ primary: { status: good ? "healthy" : "unhealthy", checkedAt: sample },
      backup: { status: "healthy", checkedAt: sample }, preferred: "backup" }),
  });
  const at = new Date();
  for (let i=0; i<3; i++) expect(engine.step(step("a"), [], at)).toEqual([]);
  const opened = engine.step(step("b"), [], at);
  expect(opened).toMatchObject([{ type:"open", condition: { severity:"warning", key:"signal:a:backup" } }]);
  expect(JSON.stringify(opened)).not.toContain("internal");
  const open = [{ id:"x", key:"signal:a:backup", clearedAt:null, openedAt:at }];
  expect(engine.step(step("c", true, true), open, at)).toEqual([]);
  expect(engine.step(step("c", true), open, at)).toEqual([]);
  expect(engine.step(step("c", true), open, at)).toEqual([]);
  expect(engine.step(step("d", true), open, at)).toMatchObject([{ type:"clear" }]);
});

it("collects real HTTP checks without exposing private addresses or classifying absent integrations as healthy", async () => {
  const server = createServer((req, res) => {
    const data = req.url === "/gateway" ? { simulation:false, pending:null, config: { ports:[{ role:"WAN",portId:"one" }] },
      ports:[{portId:"one", state:"down"}], secret:"private-value" }
      : req.url === "/ready" ? {ready:false} : req.url === "/status" ? {state:"error"} : {ok:true};
    res.end(JSON.stringify(data));
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try {
    const url = "http://127.0.0.1:" + (server.address() as {port:number}).port;
    const db = { iptvChannel:{findMany: async()=>[]}, roomTablet:{count:async()=>3}, roomTv:{findMany:async()=>[]}, alert:{findFirst:async()=>null} } as unknown as PrismaClient;
    const result = await collect(db, noHealth, [
      {name:"casting-proxy",url,path:"/health"}, {name:"network-config-service",url,path:"/gateway"},
      {name:"portal-service",url,path:"/ready"}, {name:"pms-service",url,path:"/status"},
      {name:"iptv-hls",path:"/status"},
    ], Date.now());
    expect(result.services.slice(0,6).map(s=>s.state)).toEqual(["up","down","down","down","unknown","warning"]);
    expect(JSON.stringify(result)).not.toContain("private-value");
    expect(result.conditions.map(s=>s.key)).toContain("service:network-config-service");
  } finally { server.closeAllConnections(); server.close(); }
});

it("alerts on failed and switched HLS streams even when the process and signal checks are healthy", async () => {
  const channels = [{ state: "ready", failover: true, source: "private-feed" }, { state: "failed", source: "private-feed" }];
  const server = createServer((_req, res) => res.end(JSON.stringify({ running: 1, channels })));
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try {
    const url = "http://127.0.0.1:" + (server.address() as {port:number}).port;
    const db = { iptvChannel:{findMany: async()=>[]}, roomTablet:{count:async()=>0}, roomTv:{findMany:async()=>[]}, alert:{findFirst:async()=>null} } as unknown as PrismaClient;
    const sample = () => collect(db, noHealth, [{ name:"iptv-hls", url, path:"/status" }], Date.now());
    const degraded = await sample();
    expect(degraded.conditions).toContainEqual(expect.objectContaining({ key:"service:iptv-hls", severity:"warning" }));
    expect(degraded.services[0].detail).toContain("1 stream has no playable source");
    expect(degraded.services[0].detail).toContain("1 stream is using an alternate feed");
    expect(JSON.stringify(degraded)).not.toContain("private-feed");
    channels.splice(0);
    expect((await sample()).services[0].state).toBe("up");
  } finally { server.closeAllConnections(); server.close(); }
});

it("reports webhook failures without treating untested delivery as successful", () => {
  expect(webhookReading(undefined)).toBeUndefined();
  expect(webhookReading("waiting")?.state).toBe("unknown");
  expect(webhookReading("invalid")?.state).toBe("warning");
  expect(webhookReading("retrying")).toMatchObject({id:"staff-webhook", state:"warning"});
  expect(webhookReading("delivered")?.state).toBe("up");
});

it("alerts when room TVs stop together, not when guests switch them off, and holds until most return", () => {
  const now = Date.now();
  const ago = (...minutes: number[]) => minutes.map(m => new Date(now - m * 60000));
  const on = (n: number) => ago(...Array(n).fill(0.5));
  expect(tvDrop([...on(4), ...ago(5, 5, 5, 5, 5, 5)], now)).toBe(6);
  expect(tvDrop([...on(6), ...ago(5, 5, 5, 5)], now)).toBe(0);
  expect(tvDrop(ago(5, 5, 5, 5), now)).toBe(0);
  expect(tvDrop([...on(6), ...ago(4, 9, 12, 15, 18, 22, 25, 28)], now)).toBe(0);
  expect(tvDrop([], now)).toBe(0);
  // Two hours into an open alert: still down, then most back.
  const since = now - 120 * 60000;
  expect(tvDrop([...on(4), ...ago(125, 125, 125, 125, 125, 125)], now, since)).toBe(6);
  expect(tvDrop([...on(9), ...ago(125)], now, since)).toBe(0);
});

it("waits for TVs to check in after a restart before judging a drop", async () => {
  const now = Date.now();
  const lastSeen = new Date(now - 300000);
  const db = { iptvChannel:{findMany:async()=>[]}, roomTablet:{count:async()=>0}, alert:{findFirst:async()=>null},
    roomTv:{findMany:async()=>Array(8).fill({ lastSeen })} } as unknown as PrismaClient;
  const key = "service:room-tvs";
  const early = await collect(db, noHealth, [], now, 60);
  expect(early.skipped).toContain(key);
  expect(early.conditions.map(c => c.key)).not.toContain(key);
  expect((await collect(db, noHealth, [], now, 600)).conditions).toContainEqual(expect.objectContaining({ key, severity:"critical", title:"Room TVs need attention" }));
});

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)("persists, audits and reopens incidents across process restarts with role checks", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  expect(new URL(url!).pathname).toBe("/fleet_scope_test");
  const db = new PrismaClient({ datasourceUrl:url });
  const key = "service:" + randomUUID();
  const snapshot: Snapshot = { services:[], events:[], recovery:"observe", conditions:[], skipped:[] };
  const sample = vi.fn(async () => snapshot);
  let monitor!: ReturnType<typeof registerMonitor>;
  const build = () => buildTestApp(a => { registerAudit(a); monitor = registerMonitor(a,db,sample); });
  const first = await build();
  const path = "/api/ops/monitor";
  try {
    snapshot.conditions = [{ key, kind:"service", title:"Test outage", severity:"critical", detail:"Test", page:"monitor" }];
    await Promise.all([monitor.tick(),monitor.tick()]);
    expect(sample).toHaveBeenCalledTimes(1);
    expect(await db.alert.count({ where:{key} })).toBe(0);
    await monitor.tick();
    const row = await db.alert.findFirstOrThrow({ where:{key} });
    expect((await first.app.inject({url:path})).statusCode).toBe(401);
    const viewer = bearer((await first.tokenFor("VIEWER")).token);
    const staff = bearer((await first.tokenFor("FRONT_DESK")).token);
    expect((await first.app.inject({url:path,headers:viewer})).json().open[0].id).toBe(row.id);
    const endpoint = path+"/"+row.id+"/acknowledge";
    const ack = (headers: typeof viewer, severity = "critical") => first.app.inject({
      method:"POST",url:endpoint,headers,payload:{reopenCount:0,severity},
    });
    expect((await ack(viewer)).statusCode).toBe(403);
    expect((await first.app.inject({method:"POST",url:endpoint,headers:staff})).statusCode).toBe(400);
    expect((await ack(staff,"warning")).statusCode).toBe(409);
    expect((await ack(staff)).statusCode).toBe(204);
    expect((await ack(staff)).statusCode).toBe(409);
    expect((await first.store.listAudit(10)).some(r=>r.status===204 && r.target.includes(row.id))).toBe(true);
    expect((await first.app.inject({url:path+"?brief=1",headers:viewer})).json().unacknowledged).toBe(0);
    await first.app.close();
    const next = await build();
    const fault = snapshot.conditions;
    snapshot.conditions = [];
    await monitor.tick();
    expect((await db.alert.findUniqueOrThrow({where:{id:row.id}})).clearedAt).toBeNull();
    await monitor.tick();
    expect((await db.alert.findUniqueOrThrow({where:{id:row.id}})).clearedAt).toBeTruthy();
    snapshot.conditions = fault;
    await monitor.tick(); await monitor.tick();
    expect(await db.alert.findMany({where:{key}})).toMatchObject([{id:row.id,ackAt:null,ackBy:null,reopenCount:1,clearedAt:null}]);
    const operator = bearer((await next.tokenFor("FRONT_DESK")).token);
    const acknowledge = (reopenCount:number) => next.app.inject({ method:"POST", url:endpoint, headers:operator,
      payload:{reopenCount,severity:"critical"} });
    expect((await acknowledge(0)).statusCode).toBe(409);
    expect((await acknowledge(1)).statusCode).toBe(204);
    await next.app.close();
  } finally {
    await db.alert.deleteMany({where:{key}}); await db.$disconnect();
  }
},15000);

it("requires distinct backup observations, holds alerts on probe gaps and flags partial coverage", () => {
  const channels = [{ id: "7", number: 7, source: "privateSource", backupSource: "privateAlternate" }];
  const scan = (primaryAt: string, backupAt: string, state: "healthy" | "unchecked" | "unhealthy" = "unhealthy") =>
    channelChecks(channels, { ...noHealth, view: () => ({
      primary:{status:"healthy",checkedAt:primaryAt}, backup:{status:state,checkedAt:backupAt}, preferred:"primary",
    }) });
  const engine = new AlertEngine();
  const now = new Date();
  expect(engine.step(scan("1","a"), [], now)).toEqual([]);
  expect(engine.step(scan("2","a"), [], now)).toEqual([]);
  const fault = scan("3","b");
  expect(fault.feeds.standbyLost).toBe(1);
  expect(JSON.stringify(fault)).not.toContain("private");
  expect(engine.step(fault, [], now)).toMatchObject([{type:"open",condition:{severity:"warning",key:"signal:7:standby"}}]);
  const open = [{id:"x",key:"signal:7:standby",clearedAt:null,openedAt:now}];
  const gap = scan("4","c","unchecked");
  expect(gap.conditions[0].key).toBe("coverage:iptv");
  expect(gap.feeds.unchecked).toBe(1);
  expect(engine.step(gap, open, now)).toEqual([]);
  expect(engine.step(scan("5","d","healthy"),open,now)).toEqual([]);
  expect(engine.step(scan("6","d","healthy"),open,now)).toEqual([]);
  expect(engine.step(scan("7","e","healthy"),open,now)).toMatchObject([{type:"clear"}]);
});

it("does not report connecting or invalid PMS states and unseen devices as healthy", async () => {
  let state = "connecting";
  const server = createServer((_req,res) => res.end(JSON.stringify({state})));
  await new Promise<void>(done => server.listen(0,"127.0.0.1",done));
  try {
    const url = "http://127.0.0.1:" + (server.address() as {port:number}).port;
    const db = { iptvChannel:{findMany:async()=>[]}, roomTablet:{count:async({where}:any)=>where.lastSeen ? 0 : 1},
      alert:{findFirst:async()=>null}, roomTv:{findMany:async()=>[{lastSeen:null}]}} as unknown as PrismaClient;
    const inspect = () => collect(db,noHealth,[{name:"pms-service",url,path:"/status"}],Date.now(),600);
    const first = await inspect();
    expect(first.services[0].state).toBe("warning");
    expect(first.services.filter(s=>["room-tvs","tablets"].includes(s.id)).map(s=>s.state)).toEqual(["unknown","unknown"]);
    state = "broken";
    expect((await inspect()).services[0].state).toBe("down");
    state = "connected";
    expect((await inspect()).services[0].state).toBe("up");
  } finally { server.closeAllConnections(); server.close(); }
});

it("reports traffic inspection without naming devices, and never calls it healthy while off or starting", async () => {
  let status: Record<string, unknown> = { state: "off", error: null, infected: 0, rules: { error: null } };
  const server = createServer((_req, res) => res.end(JSON.stringify({ ...status, isolated: [{ mac: "02:00:00:00:00:50" }] })));
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const db = { iptvChannel:{findMany:async()=>[]}, roomTablet:{count:async()=>0}, roomTv:{findMany:async()=>[]}, alert:{findFirst:async()=>null} } as unknown as PrismaClient;
    const sample = async (change = {}) => {
      status = { ...status, ...change };
      const result = await collect(db, noHealth, [{ name:"security-service", url, path:"/status" }], Date.now());
      expect(JSON.stringify(result)).not.toContain("02:00");
      return result;
    };
    expect((await sample()).services[0]).toMatchObject({ state: "unknown", detail: "Inspection is off" });
    const starting = await sample({ state: "starting" });
    expect(starting.services[0].state).toBe("unknown");
    expect(starting.skipped).toContain("service:security-service");
    expect((await sample({ state: "running" })).services[0].state).toBe("up");
    expect((await sample({ infected: 2 })).services[0]).toMatchObject({ state: "warning", detail: expect.stringContaining("2 devices") });
    expect((await sample({ infected: 0, rules: { error: "Update failed" } })).services[0].state).toBe("warning");
    const rules = {count: 25000, updated: Date.now(), error: null};
    expect((await sample({policy:{threats:"off"}, standard:{threats:"block"}, rules})).services[0].state).toBe("up");
    for (const patch of [{count:0},{updated:null},{updated:Date.now()+180000},{updated:Date.now()-49*3600000}]) {
      expect((await sample({rules:{...rules,...patch}})).services[0].state).toBe("warning");
    }
    expect((await sample({rules,traffic:{loaded:16000,failed:1}})).services[0].state).toBe("warning");
    expect((await sample({traffic:{loaded:0,failed:0}})).services[0].state).toBe("warning");
    expect((await sample({traffic:{loaded:100,failed:0},ruleShortfall:200})).services[0].state).toBe("warning");
    expect((await sample({traffic:{loaded:100,failed:0},ruleShortfall:null,reloadUnconfirmed:true})).services[0].state).toBe("warning");
    expect((await sample({traffic:{loaded:100,failed:0},reloadUnconfirmed:false})).services[0].state).toBe("up");
    expect((await sample({standard:{threats:"off"}})).services[0].state).toBe("up");
    expect((await sample({ state: "down" })).services[0].state).toBe("down");
  } finally { server.closeAllConnections(); server.close(); }
});

it("the device's own checks alert on ports, heat and the internet, and leave the rest to their own alerts", async () => {
  let problems: { id: string; level: string; what: string }[] = [];
  const server = createServer((_req, res) => res.setHeader("content-type", "application/json").end(JSON.stringify({ light: { state: "x" }, problems })));
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try {
    const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const db = { iptvChannel:{findMany:async()=>[]}, roomTablet:{count:async()=>0}, roomTv:{findMany:async()=>[]}, alert:{findFirst:async()=>null} } as unknown as PrismaClient;
    const sample = async (next: typeof problems) => { problems = next; return (await collect(db, noHealth, [{ name:"device-status", url, path:"/status" }], Date.now())).services[0]; };
    expect(await sample([])).toMatchObject({ name: "Device and ports", state: "up" });
    expect(await sample([{ id: "port:port5", level: "attention", what: "Port 5: Slow link at 100 Mbps" }])).toMatchObject({ state: "warning", detail: "Port 5: Slow link at 100 Mbps. Open Configuration, Device and ports." });
    expect((await sample([{ id: "port:port3", level: "fault", what: "Port 3: No cable" }, { id: "internet", level: "offline", what: "The internet doesn’t answer" }])).state).toBe("down");
    expect((await sample([{ id: "service:cms", level: "attention", what: "The staff console has stopped" }, { id: "firewall", level: "alarm", what: "Firewall" }])).state).toBe("up");
  } finally { server.closeAllConnections(); server.close(); }
});

it("a failing guest network raises one alert, and a test that couldn’t run raises none and clears none", async () => {
  let body: unknown, status = 200;
  const server = createServer((_req, res) => { res.statusCode = status; res.setHeader("content-type", "application/json").end(JSON.stringify(body)); });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try {
    const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const db = { iptvChannel:{findMany:async()=>[]}, roomTablet:{count:async()=>0}, roomTv:{findMany:async()=>[]}, alert:{findFirst:async()=>null} } as unknown as PrismaClient;
    const net = (id: string, state: string, ...bad: string[]) => ({ id, name: "Private name", signIn: true, state, say: "Private words", checks: [{ id: "address", ok: true, say: "" }, ...bad.map(id => ({ id, ok: false, say: "10.1.2.3" }))] });
    const sample = async (networks: unknown[] | null, read = true) => { body = { report: networks && { last: { read, networks } } }; return collect(db, noHealth, [{ name:"guest-check", url, path:"/guest-check" }], Date.now()); };
    const alert = (s: Awaited<ReturnType<typeof sample>>) => s.conditions.find(c => c.key === "service:guest-check");
    const ok = await sample([net("a", "ok")]);
    expect(ok.services[0].state).toBe("up");
    expect(ok.skipped).not.toContain("service:guest-check");
    const old = { ...net("b", "ok"), checks: [{ id: "names", ok: null }] };
    for (const list of [[net("a", "ok"), net("b", "skipped")], [old], [net("a", "skipped")]]) {
      const partial = await sample(list);
      expect(partial.services[0].state).toBe("warning");
      expect(partial.skipped).toContain("service:guest-check");
      expect(partial.conditions).toContainEqual(expect.objectContaining({ key: "coverage:guest", severity: "warning", page: "guest-test" }));
      expect(alert(partial)).toBeUndefined();
    }
    expect(alert(await sample([old, net("a", "failed", "staff")]))?.severity).toBe("critical");

    const bad = await sample([net("a", "failed", "page", "closed"), net("b", "failed", "page"), net("c", "ok")]);
    expect(alert(bad)).toMatchObject({ severity: "critical", title: "Guest networks need attention", page: "guest-test",
      detail: "2 of 3 guest networks failed a test: the sign-in page, internet without signing in. Open Network, Guest test." });
    expect(JSON.stringify(alert(bad))).not.toMatch(/Private|10\.1/);
    expect(alert(await sample([net("a", "failed", "space")]))).toMatchObject({ severity: "warning" });

    // Nothing learned: an open alert stays open and no new one appears.
    for (const none of [await sample(null), await sample([], false)]) {
      expect(none.services[0].state).toBe("unknown");
      expect(none.skipped).toContain("service:guest-check");
    }
    status = 502;
    expect((await sample([])).services[0].state).toBe("unknown");
    status = 200;
    // No guest networks at all is an answer.
    expect((await sample([])).skipped).not.toContain("service:guest-check");

    // The hub hears of a result, and never of a missing one: that would lower every hotel’s score that has no such test.
    const t = new Telemetry(), now = Date.now();
    t.record(now, bad);
    expect(t.signals(now)?.services).toContainEqual({ id: "guest-check", state: "down" });
    t.record(now, await sample(null));
    expect(t.signals(now)?.services.some(s => s.id === "guest-check")).toBe(false);
  } finally { server.closeAllConnections(); server.close(); }
});

it("raises a separate cable incident during a WAN outage and preserves it when the gateway stops answering", async () => {
  const now = Date.now();
  let connected = true;
  const server = createServer((_req, res) => {
    if (!connected) {
      res.writeHead(503).end();
      return;
    }
    res.end(
      JSON.stringify({
        simulation: false,
        pending: null,
        ports: [{ portId: "port1", state: "down" }],
        config: {
          ports: [
            { portId: "port1", role: "WAN" },
            { portId: "port2", role: "HOTSPOT" },
          ],
        },
        loopGuard: {
          phase: "live",
          sampledAt: now,
          checked: ["port1", "port2"],
          rows: [{ port: "port2", peer: "port1", status: "isolated" }],
        },
      }),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const db = {
      iptvChannel: { findMany: async () => [] },
      roomTablet: { count: async () => 0 },
      roomTv: { findMany: async () => [] },
      alert: { findFirst: async () => null },
    } as unknown as PrismaClient;
    const inspect = () => collect(db, noHealth, [{ name: "network-config-service", url, path: "/gateway" }], now);
    const sample = await inspect();
    expect(sample.services[0].state).toBe("down");
    expect(sample.cableImpact?.cast?.key).toBe("cable:pair:port1:port2");
    expect(sample.conditions.map((c) => c.key)).toContain("cable:pair:port1:port2");
    connected = false;
    expect((await inspect()).skipped).toContain("cable:");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
