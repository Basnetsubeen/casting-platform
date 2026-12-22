import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { blank, impaired, journeys, quality, volume, type Quality, type Journey } from "../alerts/quality.js";
import type { UserRecord } from "../users.js";
import { visibility } from "./access.js";

export const searchQuality=z.strictObject({
  q:z.string().trim().max(100).default(""),
  filter:z.enum(["all","risk","capacity","missing","trial","simulated","live"]).default("all"),
  page:z.coerce.number().int().min(1).max(100000).default(1),
  service:z.enum(journeys).default("wifi"),
  release:z.string().max(32).optional(),
});
type Input=z.infer<typeof searchQuality>;
type Row={id:string;name:string;brand:string|null;region:string;received:Date|null;sample:unknown};
export function summarize(rows:Row[],input:Input,now:number) {
  const {service,filter,page}=input;
  const rates=blank();
  type Group={release:string;simulated:boolean;hotels:number;confirmed:number;pressure:number;faults:number;
    current:Quality["current"][Journey]};
  const groups=new Map<string,Group>();
  let includedSimulations=0, complete=0, reporting=0, simulated=0, active=0, risk=0, capacity=0, trial=0;
  const matches=[];
  for(const row of rows) {
    const parsed=quality.safeParse(row.sample);
    const s=parsed.success && row.received && now-row.received.getTime()<=180000 &&
      parsed.data.at<=now+10000 && now-parsed.data.at<=180000 ? parsed.data:null;
    const host=s?.host;

    const pressure=!!host && [host.diskFree,host.memoryFree].some(n=>n!==null && n<10);
    const pending=host?.confirmed===false;
    const problems=s?journeys.filter(j=>impaired(s.current[j])):[];
    const attention=pressure || pending || problems.length>0;
    // Compare the same service independently for real and simulated properties.
    // These groups follow search, before the drill-down filters below.
    if(s && host?.release) {
      const key=host.release+(s.simulated?"-demo":"");
      const group=groups.get(key)??{release:host.release,simulated:!!s.simulated,hotels:0,confirmed:0,
        pressure:0,faults:0,current:blank()[service]};
      group.hotels++;
      if(host.confirmed) group.confirmed++;
      if(pressure) group.pressure++;
      if(problems.includes(service)) group.faults++;
      for(const field of ["ok","failed","refused","slow"] as const) group.current[field]+=s.current[service][field];
      groups.set(key,group);
    }
    if(input.release && input.release!==host?.release) continue;
    complete++;
    if(attention) risk++;
    if(pressure) capacity++;
    if(pending) trial++;
    if(s) reporting++;
    if(s?.simulated) simulated++;
    if(filter==="live" && (!s || s.simulated) || filter==="risk" && !attention || filter==="capacity" && !pressure || filter==="trial" && !pending ||
       filter==="missing" && s || filter==="simulated" && !s?.simulated) continue;
    if(s) {
      if(s.simulated) includedSimulations++;
      if(journeys.some(j=>volume(s.current[j])>0)) active++;
      for(const j of journeys) for(const key of ["ok","failed","refused","slow"] as const) {
        rates[j][key]+=s.current[j][key];
      }
    }
    matches.push({id:row.id,name:row.name,brand:row.brand,region:row.region,attention,problems,pressure,
      at:s?.at,minutes:s?.minutes,simulated:s?.simulated,host,
      current:s?.current[service],previous:s && s.minutes>=30 ? s.previous[service]:null});
  }
  matches.sort((a,b)=>Number(b.attention)-Number(a.attention) ||
    (b.current?.failed??-1)-(a.current?.failed??-1) || a.id.localeCompare(b.id));
  const cohorts=[...groups.values()].sort((a,b)=>b.hotels-a.hotels || a.release.localeCompare(b.release,undefined,{numeric:true}));
  return {includedSimulations,complete,reporting,simulated,risk,capacity,trial,active,rates,cohorts:cohorts.slice(0,25),
    releases:[...new Set(cohorts.map(g=>g.release))],groupCount:cohorts.length,
    total:matches.length,rows:matches.slice((page-1)*25,page*25)};
}

export async function readQuality(db:PrismaClient,user:UserRecord,input:Input) {
  const scope=visibility(user).sql();
  // Never load room inventories, device IDs, guest information or the score history.
  const rows=await db.$queryRaw<Row[]>`
    SELECT id,name,brand,region,received,CASE WHEN "keyHash" IS NOT NULL THEN "healthReport"->'quality' END AS sample
    FROM "FleetHotel" ${scope}`;
  const q=input.q.toLowerCase();
  return summarize(q?rows.filter(r=>[r.name,r.brand,r.id,r.region].some(v=>v?.toLowerCase().includes(q))):rows,input,Date.now());
}
