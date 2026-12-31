import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance,FastifyReply,FastifyRequest } from "fastify";
import { z } from "zod";
import { branch, hotelId, visibility } from "./fleet/access.js";
import { METRICS, type Metric } from "./trends.js";
import { reportContent } from "./fleet/guest-policy.js";
import { permissionsFor } from "./permissions.js";

const query=z.strictObject({
  focus:z.enum(["report","improve","wifi","casting","iptv","security","codes","rooms"]),
  days:z.union([z.literal(1),z.literal(7)]),
  ...branch,site:hotelId.optional(),brand:z.string().max(80).nullable().optional()
});
type Focus=z.infer<typeof query>["focus"];
const labels={
  guests:"Wi-Fi sessions",down:"Download Mbps",up:"Upload Mbps",casting:"Receivers playing",phones:"Active casting sessions",
  missingCast:"Receivers unreachable",channelsDown:"Channels without a healthy feed",missingTv:"TVs unreachable",
  missingPad:"iPads overdue",occupied:"Occupied rooms",rating:"Security rating",requests:"Open guest requests",
} as const;
type Key=keyof typeof labels;
const groups:Partial<Record<Focus,Key[]>>={
  wifi:["guests","down","up"], casting:["casting","phones","missingCast"], iptv:["channelsDown","missingTv"],
  rooms:["occupied","requests","missingPad","missingTv"],security:["rating"],codes:[]
};
const guide = {
  missingCast:"Check receiver power, switch ports and discovery from the affected guest VLAN before interrupting a cast.",
  channelsDown:"Compare the primary and backup probes. Verify multicast membership and decoding at a room TV.",
  missingTv:"Confirm the TV is expected to be awake. Compare neighbouring rooms on the same access switch.",
  missingPad:"Check charging, Wi-Fi association and the controller heartbeat before resetting a tablet.",
  rating:"Review the security findings and verify the inspection service and rule freshness.",
  guests:"Check DHCP capacity and captive sign-in success. Compare the change with occupancy.",
  down:"Compare uplink utilisation, packet loss and shaping against the contracted line speed.",
  up:"Check upload queues, upstream loss and line selection during the busiest period.",
  requests:"Check the oldest outstanding requests with the duty team."
};
type Check=keyof typeof guide;
type Stat={current:number|null;previous:number|null;peak:number|null;n:number;before:number;affected:number};
type Row={name:string;at:Date|null;simulated:boolean|null;real?:boolean;stats:Partial<Record<Key,Stat>>};
const mean=(a:number[])=>a.length ? a.reduce((sum,n)=>sum+n,0)/a.length : null;
const round=(x:number|null)=>x===null?null:Math.round(x*100)/100;
const fault=(k:Key)=>k.startsWith("missing") || k==="channelsDown";

// Identical metric order to the controller. Fleet prepends score and delay.
// Aggregate each property in SQL. Avoid sending raw samples or a giant
// cross product of hotels, timestamps and metrics to the API server.
function reading(fleet:boolean) {
  const col=(k:Metric)=>Prisma.raw('"values"['+(METRICS.indexOf(k)+(fleet?3:1))+']');
  return (k:Key)=>{
    if(k==="missingCast") return Prisma.sql`(${col("casts")}-${col("castsUp")})`;
    if(k==="missingTv") return Prisma.sql`(${col("tvs")}-${col("tvsUp")})`;
    if(k==="missingPad") return Prisma.sql`(${col("tablets")}-${col("tabletsUp")})`;
    return col(k);
  };
}
function metrics(keys:Key[],fleet:boolean,split:Date) {
  const value=reading(fleet);
  return Prisma.join(keys.map(k=>{
    const v=value(k);
    return Prisma.sql`${k}::text,json_build_object(
      'current',avg(${v}) FILTER (WHERE "at">=${split}),
      'previous',avg(${v}) FILTER (WHERE "at"<${split}),
      'peak',max(${v}) FILTER (WHERE "at">=${split}),
      'n',count(${v}) FILTER (WHERE "at">=${split}),
      'before',count(${v}) FILTER (WHERE "at"<${split}),
      'affected',count(*) FILTER (WHERE "at">=${split} AND ${v}>0))`;
  }));
}

/** The same averages, hour by hour or in six-hour steps, for the charts. Each hotel counts once in a step. */
async function overTime(db:PrismaClient,keys:Key[],fleet:boolean,filter:Prisma.Sql,split:Date,end:Date,days:number) {
  const value=reading(fleet), step=(days===1?1:6)*3600, count=days*24*3600/step;
  const slot=Prisma.sql`floor((extract(epoch FROM s."at")-${+split/1000}::float8)/${step}::int)::int`;
  const means=Prisma.join(keys.map(k=>Prisma.sql`avg(${value(k)})::float8`));
  const each=Prisma.join(keys.map((_,i)=>Prisma.sql`avg(v[${i+1}::int])`));
  const rows=await db.$queryRaw<{slot:number;v:(number|null)[]}[]>(Prisma.sql`
    SELECT slot,array[${each}]::float8[] AS v FROM (
      SELECT ${slot} AS slot,array[${means}] AS v FROM ${fleet?Prisma.sql`"FleetSample" s JOIN (SELECT id FROM "FleetHotel" ${filter}) h ON h.id=s."hotelId"`:Prisma.sql`"HotelSample" s`}
      WHERE s."at">=${split} AND s."at"<${end}${fleet?Prisma.sql` AND s."hour">=${new Date(+split-3600000)}`:Prisma.empty}
      GROUP BY 1${fleet?Prisma.sql`,s."hotelId"`:Prisma.empty}) x GROUP BY slot`);
  const at=new Map(rows.map(r=>[r.slot,r.v]));
  return {times:Array.from({length:count},(_,i)=>+split+i*step*1000),
    lines:keys.map((_,k)=>Array.from({length:count},(_,i)=>round(at.get(i)?.[k]??null)))};
}

// A configured local model may sort already-supported checks. It cannot
// author numbers, see names or prompts, run commands or change policy.
let running=false, next=0;
type Evidence = {coverage:"low"|"adequate"; trend:"unknown"|"up"|"down"|"flat"; recurrence:"frequent"|"occasional"|"none"};
export async function prioritise(checks:Check[],request=fetch,signals:Partial<Record<Check,Evidence>>={}) {
  const mode=process.env.AURORA_BRIEF_MODEL;
  if (checks.length<2 || (mode!=="1"&&mode!=="desktop") || running || Date.now()<next) return "rules";
  running=true;
  next=Date.now()+5000;
  try {
    const host=mode==="desktop"?"host.docker.internal":"127.0.0.1";
    const response=await request("http://"+host+":11434/api/generate",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(4500),headers:{"content-type":"application/json"},
      body:JSON.stringify({model:"gemma3:4b",stream:false,keep_alive:"2m",options:{temperature:0,num_predict:40,num_ctx:1024},
        prompt:"Choose the first hotel troubleshooting check for an engineer. Prioritize frequent outages with adequate evidence over isolated incidents or traffic changes. Return JSON with first from candidates. "+
          JSON.stringify({candidates:checks,signals}),
        format:{type:"object",properties:{first:{type:"string",enum:checks}},required:["first"],additionalProperties:false}})
    });
    if(!response.ok||!response.body){await response.body?.cancel();return "fallback";}
    const reader=response.body.getReader();
    const decoder=new TextDecoder();
    let raw="";
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      raw+=decoder.decode(value,{stream:true});
      if(raw.length>8192){await reader.cancel();return "fallback";}
    }
    const chosen=JSON.parse(JSON.parse(raw).response).first;
    if(!checks.includes(chosen))return "fallback";
    checks.splice(checks.indexOf(chosen),1);checks.unshift(chosen);
    return "local";
  } catch { return "fallback"; }
  finally { running=false; }
}

export function analyse(rows:Row[],keys:Key[],expected:number,now:number,fleet:boolean) {
  const stale=rows.filter(r=>!r.at||now-+r.at>(fleet?90:15)*60_000).length;
  const mixed=rows.some(r=>r.simulated) && rows.some(r=>r.real || r.simulated===false);
  const checks=new Set<Check>();
  const signals:Partial<Record<Check,Evidence>>={};
  const problems:{hotel:string;metric:string;affected:number;readings:number}[]=[];
  const facts=keys.map(k=>{
    const values=rows.map(row=>row.stats[k]!);
    const current=values.filter(v=>v.n && v.current!==null);
    const matched=current.filter(v=>v.before>=expected*.75 && v.n>=expected*.75 && v.previous!==null);
    const delta=mixed?null:mean(matched.map(v=>v.current!-v.previous!));
    const affected=fault(k)?values.reduce((a,v)=>a+v.affected,0):0;
    if(affected){
      checks.add(k as Check);
      for(const row of rows){
        const v=row.stats[k]!;
        if(v.affected)problems.push({hotel:row.name,metric:labels[k],affected:v.affected,readings:v.n});
      }
    }
    if(delta!==null && ((k==="rating" && delta<=-5) || (k==="guests" && delta<=-5) ||
       (k==="requests" && delta>=3) || ((k==="down"||k==="up") && delta>=10))) checks.add(k);
    const measured=values.reduce((n,v)=>n+v.n,0);
    const coverage=Math.min(100,Math.round(100*measured/(Math.max(1,rows.length)*expected)));
    if (checks.has(k as Check)) signals[k as Check]={
      coverage:coverage>=75?"adequate":"low",
      trend:delta===null?"unknown":delta>0?"up":delta<0?"down":"flat",
      recurrence:!affected?"none":affected>=measured/4?"frequent":"occasional"
    };
    return {label:labels[k],average:round(mean(current.map(v=>v.current!))),
      peak:round(current.reduce<number|null>((a,v)=>v.peak===null?a:Math.max(a??v.peak,v.peak),null)),
      delta:round(delta),matched:matched.length,sites:current.length,
      coverage};
  });
  problems.sort((a,b)=>b.affected-a.affected || a.hotel.localeCompare(b.hotel));
  return {facts,stale,mixed,checks:[...checks],signals,problems:problems.slice(0,6)};
}

type Guard=(req:FastifyRequest,reply:FastifyReply)=>Promise<unknown>;
export function registerBrief(app:FastifyInstance,db:PrismaClient,fleet:boolean,guard:Guard) {
  app.post(fleet?"/api/fleet/brief":"/api/ops/brief",{preHandler:guard,bodyLimit:1024},async(req,reply)=>{
    reply.header("cache-control","no-store");
    const q=query.safeParse(req.body);
    if(!q.success)return reply.badRequest("Select a topic and a reporting period.");
    const {focus,days,brand,...scope}=q.data;
    if(!fleet && (brand!==undefined||Object.keys(scope).length))return reply.badRequest("This controller serves one site.");
    const now=Date.now(),duration=days*86400000,start=new Date(now-2*duration),split=new Date(now-duration),end=new Date(now);
    req.auditTarget=(fleet?"/api/fleet/brief/":"/api/ops/brief/")+focus+"/"+days+"d"+(scope.site?"/"+scope.site:"");
    if(focus==="codes"){
      if(fleet)return {summary:"Open the selected hotel’s controller to check Wi-Fi code activity with local permissions.",at:now};
      if(!permissionsFor(req.account!.role).includes("guests.manage"))return reply.forbidden("Guest management permission is required.");
      const [issued,used,revoked,online]=await db.$transaction([
        db.wifiCode.count({where:{createdAt:{gte:split,lt:end}}}),
        db.wifiCode.count({where:{firstUsedAt:{gte:split,lt:end}}}),
        db.wifiCode.count({where:{revokedAt:{gte:split,lt:end}}}),
        db.wifiSession.count({where:{codeId:{not:null},endedAt:null,expiresAt:{gt:end},startedAt:{lte:end}}})
      ]);
      return {at:now,summary:issued+" issued · "+used+" first used · "+revoked+" revoked. "+online+" active code-based sessions now.",
        note:"Events are counted independently. First uses may include codes issued earlier. Source · local access records."};
    }
    const keys=groups[focus]??Object.keys(labels) as Key[];
    const projected=metrics(keys,fleet,split);
    const filter=fleet ? visibility(req.account!,scope).sql(brand) : Prisma.empty;
    const rows = await db.$queryRaw<Row[]>(fleet ? Prisma.sql`
      WITH allowed AS (SELECT id,name FROM "FleetHotel" ${filter})
      SELECT h.name,max(s."at") AS "at",bool_or(s.simulated) AS simulated,bool_or(NOT s.simulated) AS "real",json_build_object(${projected}) AS stats
      FROM allowed h LEFT JOIN "FleetSample" s ON s."hotelId"=h.id AND s."hour">=${new Date(+start-3600000)} AND s."at">=${start} AND s."at"<${end}
      GROUP BY h.id,h.name` : Prisma.sql`
      SELECT 'This hotel' AS name,max("at") AS "at",false AS simulated,json_build_object(${projected}) AS stats
      FROM "HotelSample" WHERE "at">=${start} AND "at"<${end}`);
    if(!rows.length)return reply.notFound("No accessible hotels in this selection.");
    const expected=days*24*(fleet?1:12);
    const {facts,stale,mixed,checks,problems,signals}=analyse(rows,keys,expected,now,fleet);
    const {times,lines}=await overTime(db,keys,fleet,filter,split,end,days);
    const journeys=fleet && scope.site && (focus==="improve"||focus==="report") && !mixed
      ? await reportContent(db,scope.site,!!rows[0].simulated,end,days===7) : undefined;
    const source=mixed?"rules":await prioritise(checks,fetch,signals);
    const top=problems[0];
    const summary=top ? top.hotel+" · "+top.metric+" in "+top.affected+" of "+top.readings+" readings."
      : !facts.some(f=>f.sites) ? "No readings for this question in the selected period."
      : facts.filter(f=>f.sites).slice(0,3).map(f=>f.label+" averaged "+f.average).join(" · ")+".";
    const steps=checks.map(k=>guide[k]);
    if(stale || facts.some(f=>f.coverage<75))steps.unshift("Verify reporting and missing samples before drawing conclusions.");
    if(focus==="improve" && top)steps.push("Track the affected reading count after the fix. Compare an equal period with similar occupancy before rolling out changes.");
    return {at:now,summary,source,journeys,times,facts:facts.map((f,i)=>({...f,line:lines[i]})),problems,steps,sites:rows.length,stale,simulated:rows.some(r=>r.simulated),mixed,
      latest:rows.reduce((a,r)=>Math.max(a,Number(r.at)),0)||null,
      note:(fleet?"Hourly fleet samples. Averages give each reporting property equal weight. Peak is the highest single property reading.":"Five-minute samples from this controller.")+
        " Change compares the preceding equal period, using sites with at least 75% coverage in both periods. Gaps are unknown."};
  });
}
