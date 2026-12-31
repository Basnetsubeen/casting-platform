import { createServer } from "node:http";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { collect, type Snapshot } from "../src/alerts/checks.js";
import { AlertEngine } from "../src/alerts/engine.js";
import { diagnosePages } from "../src/alerts/guest-diagnostics.js";
import { checkQuality, JourneyMeter } from "../src/alerts/quality.js";
import { Telemetry } from "../src/alerts/telemetry.js";
import { inventory } from "../src/fleet/report.js";
import { assess } from "../src/fleet/health.js";
import { noHealth } from "../src/iptv/routes.js";

const now = Date.now();
const gateway = "network-config-service";
const key = "service:" + gateway;
const db = {
  iptvChannel: { findMany: async () => [] }, roomTablet: { count: async () => 0 },
  roomTv: { findMany: async () => [] }, alert: { findFirst: async () => null },
} as unknown as PrismaClient;
let body: unknown;
let url: string;
const server = createServer((_, res) => res.end(JSON.stringify(body)));
beforeAll(async () => {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  url = "http://127.0.0.1:" + (server.address() as {port:number}).port;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
function sample(payload: unknown, name = gateway) {
  body = payload;
  return collect(db, noHealth, [{name, url, path:"/"}], now, 600);
}
it("flags overdue TV and Cast cleanup, clears on confirmation and exports no receipt to fleet", async () => {
  const row = {lastSeen:new Date(now), resetId:"private-value" as string | null, resetRequestedAt:new Date(now - 120001)};
  let occupied = 0;
  const local = {...db, roomTv:{findMany:async()=>[row],count:async()=>occupied}} as unknown as PrismaClient;
  const check = () => collect(local, noHealth, [], now, 600);
  const pending = await check();
  expect(pending.conditions.some(c => c.key === "turnover:tv")).toBe(true);
  const telemetry = new Telemetry();
  telemetry.record(now,pending);
  expect(telemetry.signals(now)?.services).toContainEqual({id:"room-tvs",state:"warning"});
  expect(JSON.stringify(pending)).not.toContain(row.resetId);
  expect(pending.conditions.find(c => c.key === "turnover:tv")?.severity).toBe("warning");
  occupied = 1;
  expect((await check()).conditions.find(c => c.key === "turnover:tv")?.severity).toBe("critical");
  row.resetId = null;
  expect((await check()).conditions.some(c => c.key === "turnover:tv")).toBe(false);
  const failed = await sample({ok:true,overdueStops:1},"device-manager");
  expect(failed.services).toContainEqual(expect.objectContaining({id:"device-manager",state:"warning"}));
});
function wan(a = true, b = true, checked = now) {
  const ids = ["private-a", "private-b"];
  return {
    simulation: false, pending: null,
    ports: ids.map(portId => ({portId, state:"up"})),
    config: { ports: ids.map(portId => ({portId, role:"WAN", staticWan:{}, uplink:{target:"private-target"}})) },
    uplinks: { error:null, links:[
      {id:ids[0], healthy:a, active:a, checked},
      {id:ids[1], healthy:b, active:!a && b, checked},
    ] },
  };
}
function fleet(s: Snapshot) {
  const t = new Telemetry();
  t.record(now,s);
  const counts = inventory({version:1, captured:new Date(now).toISOString(), rooms:[], devices:[], controls:[]});
  return assess(t.signals(now), counts, [], now);
}

it("scores a healthy standby, loss of either WAN and total upstream loss differently", async () => {
  const ok = await sample(wan());
  expect(ok.services[0].state).toBe("up");
  for (const v of [wan(true,false), wan(false,true)]) {
    const lost = await sample(v);
    expect(lost.services[0].state).toBe("warning");
    expect(lost.conditions).toContainEqual(expect.objectContaining({key,severity:"warning"}));
    expect(fleet(lost).healthScore).toBe(fleet(ok).healthScore! - 8);
  }
  const outage = await sample({...wan(false,false), pending:{deadline:now+60000}});
  expect(outage.services[0].state).toBe("down");
  expect(outage.conditions).toContainEqual(expect.objectContaining({key,severity:"critical"}));
  expect(fleet(outage).healthScore).toBe(fleet(ok).healthScore! - 25);
  expect(JSON.stringify([outage,fleet(outage)])).not.toContain("private");
});

it("holds outage evidence across absent, partial, duplicated, stale or future samples", async () => {
  const partial = wan(), duplicate = wan(), wrong = wan();
  partial.uplinks.links.pop();
  duplicate.uplinks.links[1].id = duplicate.uplinks.links[0].id;
  wrong.uplinks.links[1].id = "other";
  const open = [{id:"x", key, clearedAt:null, openedAt:new Date(now)}];
  const engine = new AlertEngine();
  const gaps = [partial, duplicate, wrong, {...wan(),uplinks:undefined}, wan(true,true,now-15001), wan(true,true,now+20000)];
  for (const g of gaps) {
    const s = await sample(g);
    expect(s.services[0].state).toBe("unknown");
    expect(s.skipped).toContain(key);
    expect(s.conditions.some(c=>c.key==="coverage:wan")).toBe(true);
    expect(engine.step(s,open,new Date(now)).some(a=>a.type==="clear" && a.id==="x")).toBe(false);
  }
  const healthy = await sample(wan(true,true,now-5));
  const cleared = (s:Snapshot) => engine.step(s,open,new Date(now)).some(a=>a.type==="clear" && a.id==="x");
  expect(cleared(healthy)).toBe(false);
  expect(cleared(healthy)).toBe(false);
  expect(cleared(await sample(wan()))).toBe(true);
});

it("keeps carrier, route, rollback and simulator evidence distinct",async()=>{
  const g = wan();
  g.uplinks.links[0].active = false;
  expect((await sample(g)).services[0].state).toBe("down");
  const error = await sample({...wan(),uplinks:{...wan().uplinks,error:"private-error"}});
  expect(error.services[0].state).toBe("warning");
  expect(JSON.stringify(error)).not.toContain("private");
  const physical = wan();
  physical.ports[1].state="down";
  expect((await sample(physical)).services[0].state).toBe("warning");
  physical.ports[0].state="down";
  expect((await sample({...physical,pending:{deadline:now+50000}})).services[0].state).toBe("down");
  expect((await sample({...physical,simulation:true})).services[0].detail).toMatch(/simulator/);
  expect((await sample({...physical,pending:{deadline:now-31000}})).services[0].detail).toMatch(/Rollback overdue/);
  expect((await sample({...wan(),config:{ports:[{role:"WAN",portId:"private-a"}]},uplinks:undefined})).services[0].state).toBe("up");
});

it("escalates failure of every reported HLS stream without escalating partial failover or idle workers",async()=>{
  const stream = (...states:string[]) => sample({running:0, channels:states.map(state=>({state,source:"private"}))},"iptv-hls");
  const all = await stream("failed","failed");
  expect(all.services[0].state).toBe("down");
  expect(all.conditions).toContainEqual(expect.objectContaining({key:"service:iptv-hls",severity:"critical"}));
  expect(fleet(all).flagged).toContain("iptv-hls");
  expect(JSON.stringify(all)).not.toContain("private");
  expect((await stream("ready","failed")).services[0].state).toBe("warning");
  expect((await stream()).services[0].state).toBe("up");
});

it("surfaces repeated Cast server errors in fleet without duplicating incidents or blaming expired codes",async()=>{
  for(const stage of [0,1,2]) {
    const meters = [new JourneyMeter(),new JourneyMeter(),new JourneyMeter()] as const;
    const read = async (ok=true) => {
      const s = await sample({ok},"casting-proxy");
      checkQuality(s, meters[1].snapshot(), undefined, meters[1]);
      diagnosePages(s,...meters);
      return s;
    };
    for(let i=0;i<10;i++) meters[stage].record("pair",401);
    expect((await read()).services[0].state).toBe("up");
    for(let i=0;i<3;i++) meters[stage].record("pair",503);
    const failed = await read();
    expect(failed.services[0].state).toBe("warning");
    expect(fleet(failed).serviceChecks).toContain("casting-proxy:warning");
    expect(failed.conditions.filter(c=>c.key.startsWith("experience:pair:") || c.key==="journey:pair")).toHaveLength(1);
    expect((await read(false)).services[0].state).toBe("down");
  }
});

it("rejects replayed failure evidence and duplicate configured WAN identities", async () => {
  const engine = new AlertEngine();
  const failed = await sample(wan(false,false,now-100));
  const observe = (s:Snapshot) => engine.step(s,[],new Date(now)).filter(a=>a.type==="open" && a.condition.key===key);
  expect(observe(failed)).toHaveLength(0);
  expect(observe(failed)).toHaveLength(0);
  expect(observe(await sample(wan(false,false)))).toHaveLength(1);
  const bad = wan();
  bad.config.ports[1].portId = bad.config.ports[0].portId;
  expect((await sample(bad)).services[0].state).toBe("unknown");
});

it("keeps a routing failure visible after the last successful snapshot expires", async () => {
  const old = wan(true,true,now-60000);
  const s = await sample({...old,uplinks:{...old.uplinks,error:"private-error"}});
  expect(s.services[0].state).toBe("unknown");
  expect(s.services[0].detail).toMatch(/routing update failed/i);
  expect(JSON.stringify(s)).not.toContain("private");
});

it("cannot clear an outage with future readings inside the HTTP timeout",async()=>{
  const engine = new AlertEngine();
  const open = [{id:"x", key, clearedAt:null, openedAt:new Date(now)}];
  for(const ahead of [1000,2000]) {
    const s = await sample(wan(true,true,now+ahead));
    expect(s.services[0].state).toBe("unknown");
    expect(engine.step(s,open,new Date(now)).some(a=>a.type==="clear")).toBe(false);
  }
  const inconsistent = await sample({...wan(),sampledAt:now-1});
  expect(inconsistent.services[0].state).toBe("unknown");
});

it("keeps route cleanup failures visible after returning to a single unmonitored WAN",async()=>{
  const state = {...wan(),config:{ports:[{role:"WAN",portId:"private-a"}]},
    uplinks:{links:[],error:"private-error"}};
  const s = await sample(state);
  expect(s.services[0].state).toBe("warning");
  expect(s.services[0].detail).toMatch(/routing update failed/i);
  expect(JSON.stringify(s)).not.toContain("private");
});

it("reports the configured backup at HLS startup even when ranked first, with no source leakage",async()=>{
  const channel = {id:"news",number:1,source:"udp://239.1.1.1:1234",backupSource:"udp://239.1.1.2:1234"};
  let queries = 0;
  const localDb = {...db,iptvChannel:{findMany:async()=>{queries++;return [channel];}}} as unknown as PrismaClient;
  const play = async (source:string,failover?:boolean) => {
    body = {running:1,channels:[{id:channel.id,source,state:"ready",failover}]};
    return collect(localDb,noHealth,[{name:"iptv-hls",url,path:"/status"}],now,600);
  };
  const alternate = await play(channel.backupSource);
  expect(queries).toBe(1);
  expect(alternate.services[0].state).toBe("warning");
  expect(fleet(alternate).serviceChecks).toContain("iptv-hls:warning");
  expect(JSON.stringify([alternate,fleet(alternate)])).not.toContain("239.1.1");
  // Returning to the configured primary can also mean moving to index 1.
  expect((await play(channel.source,true)).services[0].state).toBe("up");
});
