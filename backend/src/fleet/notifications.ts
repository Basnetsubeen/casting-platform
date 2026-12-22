import type { Prisma, PrismaClient } from "@prisma/client";
import { defaultSilence,reportingService } from "./guest-policy.js";
import { z } from "zod";
import { smtp, type Send } from "../alerts/email.js";

const recipients=z.string().transform(v=>v.split(",").map(s=>s.trim())).pipe(z.array(z.email()).min(1).max(10));
export const smtpTransport=z.object({
  FLEET_SMTP_HOST:z.string().regex(/^[a-zA-Z0-9.-]+$/),
  FLEET_SMTP_PORT:z.coerce.number().int().min(1).max(65535),
  FLEET_SMTP_FROM:z.email(),
  FLEET_SMTP_USER:z.string().default(""),FLEET_SMTP_PASSWORD:z.string().default(""),
});
const transport=smtpTransport.extend({FLEET_ALERT_TO:recipients,FLEET_URGENT_TO:recipients});
export const mailReady=()=>transport.safeParse(process.env).success;

type Tx=Prisma.TransactionClient;
async function audit(tx:Tx,event:string,ids:string[],ok=true){
  await tx.auditEvent.createMany({data:ids.map(id=>({method:"AUTO",username:"Fleet automation",
    route:"/fleet/automation/email",target:event+" · "+id,status:ok?200:503}))});
}

export async function enqueue(tx:Tx,id:string,urgent:boolean,simulation:boolean) {
  if(simulation) return audit(tx,"Simulation email suppressed",[id]);
  const key=id+(urgent?"-urgent":"-opening");
  await tx.fleetNotice.create({data:{id:key,incidentId:id,state:"pending",urgent}});
  await audit(tx,"Email queued",[key]);
}

// One bounded digest per destination per cycle. Never deliver guest data,
// service details or links supplied by a reporter. Expired leases are retried.
export async function dispatch(db:PrismaClient,send:Send=smtp,env:NodeJS.ProcessEnv=process.env,now=new Date()){
  const parsed=transport.safeParse(env);
  if (!parsed.success) return;
  const cfg=parsed.data;
  for(const urgent of [true,false]){
    const batch=await db.$transaction(async tx=>{
      const rows=await tx.$queryRaw<{id:string; attempts:number; skip:boolean}[]>`
        SELECT n.id,n.attempts,(i.closed IS NOT NULL OR i."ackAt" IS NOT NULL OR i.simulated OR i."goodAt" IS NOT NULL OR
          (i.service=${reportingService} AND (h."keyHash" IS NULL OR h.received IS NULL OR
            COALESCE((p.settings->>'silenceMinutes')::int,${defaultSilence}::int)=0 OR
            h.received>${now}::timestamp-make_interval(mins=>COALESCE((p.settings->>'silenceMinutes')::int,${defaultSilence}::int)))) OR
          (NOT n.urgent AND i.escalated IS NOT NULL)) AS skip
        FROM "FleetNotice" n JOIN "FleetIncident" i ON i.id=n."incidentId"
        LEFT JOIN "FleetHotel" h ON h.id=i."hotelId"
        LEFT JOIN "HotelGuestPolicy" p ON p."hotelId"=i."hotelId"
        WHERE n.state='pending' AND n.due<=${now} AND n.urgent=${urgent}
        ORDER BY n.due LIMIT 100 FOR UPDATE OF n SKIP LOCKED`;
      const skipped=rows.filter(r=>r.skip || r.attempts>=4).map(r=>r.id);
      if(skipped.length) {
        await tx.fleetNotice.updateMany({where:{id:{in:skipped}},data:{state:"closed"}});
        await audit(tx,"Email no longer eligible",skipped);
      }
      const keys=rows.filter(r=>!r.skip && r.attempts<4).map(r=>r.id);
      if(keys.length){
        await tx.fleetNotice.updateMany({where:{id:{in:keys}},data:{attempts:{increment:1},due:new Date(+now+180000)}});
        await audit(tx,"Email sending",keys);
      }
      return keys;
    });
    if(!batch.length) continue;
    const subject=urgent?"Urgent fleet incidents":"Fleet early warnings";
    const text=batch.length+" incident(s) require review. Sign in to Hotel fleet and open Automation.";
    let accepted=false;
    try{
      const refused=await send({host:cfg.FLEET_SMTP_HOST,port:cfg.FLEET_SMTP_PORT,
        security:cfg.FLEET_SMTP_PORT===465?"tls":"starttls",from:cfg.FLEET_SMTP_FROM,
        user:cfg.FLEET_SMTP_USER,password:cfg.FLEET_SMTP_PASSWORD,hotelName:"Fleet",consoleUrl:"",
        recipients:urgent?cfg.FLEET_URGENT_TO:cfg.FLEET_ALERT_TO,thresholdMinutes:0,warnings:true},
        {subject,text,html:"<p>"+text+"</p>"});
      accepted=refused.length===0;
    }catch{ /* Avoid logging transport credentials or receiver details. */ }
    await db.$transaction(async tx=>{
      if(accepted) await tx.fleetNotice.updateMany({where:{id:{in:batch}},data:{state:"sent"}});
      else await tx.fleetNotice.updateMany({where:{id:{in:batch},attempts:{gte:4}},data:{state:"failed"}});
      await audit(tx,accepted?"Email accepted":"Email delivery failed",batch,accepted);
    });
  }
}
