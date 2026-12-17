import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CheckResult } from "./engine.js";

const percent = z.number().int().min(0).max(100);
export const resources = z.strictObject({
  release: z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/).nullable(),
  slot: z.enum(["A","B"]).nullable(),
  confirmed: z.boolean().nullable(),
  diskFree: percent.nullable(), memoryFree: percent.nullable(),
  uptime: z.number().int().min(0).max(2147483647).nullable(),
});
export type Resources = z.infer<typeof resources>;
const handlers = new Map<string,Journey>([
  ["/api/portal/signin","wifi"], ["/api/pair","pair"], ["/api/iptv/watch","watch"],
  ["/api/tablet/actions","tablet"], ["/api/tv/room/actions","tv"],
] as const);
export const journeys = ["wifi","pair","watch","playback","tablet","tv"] as const;
export type Journey = typeof journeys[number];
const labels = {wifi:"Wi-Fi sign-in",pair:"Cast pairing",watch:"TV stream requests",
  playback:"Player start reports",tablet:"Tablet actions",tv:"TV room actions"};
const count = z.number().int().min(0).max(100_000_000);
const bucket = z.strictObject({ok:count, refused:count, failed:count, slow:count})
  .refine(b=>b.slow<=b.ok+b.failed+b.refused);
const totals = z.record(z.enum(journeys),bucket);
export const quality = z.strictObject({
  at:z.number().int().positive(), minutes:z.number().int().min(0).max(30),
  current:totals, previous:totals, host:resources.nullable(), simulated:z.literal(true).optional(),
});
export type Quality = z.infer<typeof quality>;
export const blank = () => Object.fromEntries(journeys.map(k=>[k,{ok:0,failed:0,refused:0,slow:0}])) as Quality["current"];
export const volume = (b:Quality["current"][Journey]) => b.ok+b.refused+b.failed;
export const impaired = (b:Quality["current"][Journey]) =>
  volume(b)>=10 && (b.failed/volume(b)>=0.1 || b.slow/volume(b)>=0.25);

const minute=60_000;
// No request body, IP, query string, ticket, room or guest identifier is retained.
// A rolling window only counts each minute once, including after repeated polls.
export class JourneyMeter {
  private bins = new Map<number,Quality["current"]>();
  private first:number;
  private updates=new Map<Journey,number>();
  reading(id:Journey) { return this.updates.get(id); }
  private last:number;
  constructor(private clock:()=>number=Date.now) {
    this.first=this.last=Math.floor(clock()/minute);
  }
  private advance(at:number) {
    const key=Math.floor(at/minute);
    if (key<this.last) {this.first=key;this.bins.clear();this.updates.clear();}
    if (key!==this.last) for(const m of this.bins.keys()) if(key-m>=30)this.bins.delete(m);
    this.last=key;
    return key;
  }
  record(name:Journey,status:number,ms=0) {
    const now=this.clock();
    const key=this.advance(now);
    this.updates.set(name,now);
    let bin=this.bins.get(key);
    if (!bin) this.bins.set(key,bin=blank());
    const b=bin[name];
    if (status>=500) b.failed++;
    else if(status>=200 && status<300) b.ok++;
    else b.refused++;
    if(ms>=2000) b.slow++;
  }
  snapshot(host:Resources|null=null):Quality {
    const at=this.clock(), key=this.advance(at);
    const current=blank(), previous=blank();
    for(const [m,bin] of this.bins) {
      const dest=key-m<15?current:previous;
      for(const j of journeys) for(const field of ["ok","failed","refused","slow"] as const) dest[j][field]+=bin[j][field];
    }
    return {at,minutes:Math.min(30,key-this.first),current,previous,host};
  }
}

export function observe(app:FastifyInstance,meter:JourneyMeter) {
  app.addHook("onResponse",async(req,reply)=>{
    if(req.method!=="POST") return;
    const route=req.routeOptions.url;
    const name=handlers.get(route??"");
    if(name) meter.record(name,reply.statusCode,reply.elapsedTime);
    // Count only accepted terminal player events. Intermediate retries and
    // fallback notices are part of the same tune, not extra failures.
    if(route==="/api/iptv/playback" && reply.statusCode===204) {
      const event=(req.body as {event?:unknown}|null)?.event;
      if(event==="started" || event==="unavailable") meter.record("playback",event==="started"?200:503);
    }
  });
}

// Reuse the local monitor's durable episode, acknowledgement and email path.
// Polling a second time without any new events is not independent evidence.
export function checkQuality(result:CheckResult,sample:Quality,hostAt?:number,meter?:JourneyMeter) {
  const readings=result.readings??=new Map();
  for(const id of journeys) {
    const b=sample.current[id], k="journey:"+id, n=volume(b);
    if(n<10) {result.skipped.push(k);continue;}
    const reading=String(meter?.reading(id)??[b.ok,b.failed,b.refused,b.slow].join("/"));
    readings.set(k,reading);
    if(impaired(b)) result.conditions.push({key:k,kind:"service",severity:"warning",page:"monitor",reading,
      title:labels[id]+" needs review",detail:n+" recent outcomes, "+b.failed+" failures and "+b.slow+" slow responses. Review service quality."});
  }
  for(const field of ["diskFree","memoryFree"] as const) {
    const pct=sample.host?.[field], key="capacity:"+field;
    if(pct==null || !hostAt) {result.skipped.push(key);continue;}
    const reading=String(hostAt);
    readings.set(key,reading);
    if(pct<10) result.conditions.push({key,kind:"service",severity:pct<5?"critical":"warning",reading,
      title:field==="diskFree"?"Appliance storage running low":"Appliance memory running low",
      detail:pct+"% available. Check capacity and recent workload before updating.",page:"monitor"});
  }
}
