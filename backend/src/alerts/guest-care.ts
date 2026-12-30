import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import type { Observation } from "../fleet/report.js";
import type { Reading } from "./checks.js";
import type { Experience, RoomEvent } from "./experience.js";
import { receiverAddress } from "../guest-isolation.js";

const areas = ["wifi", "cast", "iptv", "room"] as const;
type Area = typeof areas[number];
type Monitor = { at: number | null; stale: boolean; services: Reading[] };
type Directory = { roomNumber:string; stayId:string; chromecastIp:string };
type Hardware = {
  tvs: {resetId:string|null; lastSeen:Date|null}[];
  tablet: {lastSeen:Date|null}|null;
  controls: Observation[];
  duplicate: boolean;
};
const dependencies = {
  wifi: ["portal-service","network-config-service"],
  cast: ["casting-proxy"],
  iptv: ["iptv-hls","feeds"],
  room: [],
};
const steps = {
  wifi:"Check the sign-in activity and confirm that the guest’s access plan is still valid.",
  cast:"Check the receiver assignment and discovery on guest Wi-Fi. Pair again from the room TV.",
  iptv:"Compare another channel on the same TV, then check the feed and player diagnostics.",
  room:"Check the tablet connection and the controller’s device mapping. Read the actual state before trying another command.",
};
const belongs = (e:RoomEvent,id:Area) => e.path===id || (id==="cast" && e.path==="launch");
const problem = (e:RoomEvent) => e.result==="failed" || e.result==="timeout";
const latest = (rows:RoomEvent[]) => rows.find(e=>e.result!=="pending" && e.result!=="missing" && e.path!=="launch");

export function triage(events:Map<string,RoomEvent[]>, now:number) {
  const affected:Record<Area,number>={wifi:0,cast:0,iptv:0,room:0};
  const queue=[];
  for(const [room,rows] of events) {
    const issues=areas.filter(id=>{
      const event=latest(rows.filter(e=>e.path===id));
      if(!event || !problem(event)) return false;
      if(now-event.at<=120000) affected[id]++;
      return true;
    });
    if(issues.length) queue.push({room,issues,at:rows.find(e=>issues.some(id=>id===e.path) && problem(e))!.at});
  }
  queue.sort((a,b)=>b.issues.length-a.issues.length || b.at-a.at);
  return {queue,affected};
}

export function diagnose(events:RoomEvent[], hardware:Hardware, monitor:Monitor, now:number, affected:Record<Area,number>) {
  const recent=(date:Date|null,limit:number)=>date && date.getTime()<=now && now-date.getTime()<=limit;
  const resetting=hardware.tvs.some(tv=>tv.resetId);
  const fresh=hardware.controls.filter(d=>recent(d.checked ? new Date(d.checked) : null,300000));
  const down=fresh.filter(d=>d.status==="unavailable");
  const tvs=hardware.tvs.filter(tv=>recent(tv.lastSeen,180000)).length;
  return areas.map(id=>{
    const rows=events.filter(e=>belongs(e,id));
    const last=latest(rows);
    const pending=rows.filter(e=>e.path===id && e.result==="pending").length;
    const recovered=rows.filter(e=>e.path===id && e.result==="ok" && e.retried).length;
    const launch=rows.find(e=>e.path==="launch");
    const context={
      wifi:"Only sign-ins linked to this stay can be traced.",
      cast:launch?.result==="ok" ? "Receiver reported an app launch." : "Discovery does not confirm an app launch.",
      iptv:hardware.tvs.length ? tvs+" of "+hardware.tvs.length+" paired screens reported in 3 min." : "No paired screen.",
      room:fresh.length+" of "+hardware.controls.length+" controls checked in 5 min. "+(!hardware.tablet ? "No enrolled iPad." : recent(hardware.tablet.lastSeen,300000) ? "iPad reported recently." : "No recent iPad report."),
    }[id];
    function verdict(rank:number, status:string, cause:string, next:string) {
      return {id,rank,status,cause,next,context,pending,recovered,at:last?.at ?? null};
    }
    if(id==="cast" && hardware.duplicate)
      return verdict(5,"Blocked","Multiple rooms share this receiver","Correct the receiver assignments before pairing. Keep room isolation enabled.");
    if(resetting && (id==="cast" || id==="iptv"))
      return verdict(5,"Blocked","TV reset awaiting confirmation","Reconnect the screen and verify checkout cleanup. Do not bypass the reset.");
    if(id==="room" && down.length)
      return verdict(4,"Unavailable",down.length+" room controls unavailable",steps.room);
    const dependency=monitor.stale ? undefined : dependencies[id].map(dep=>monitor.services.find(s=>s.id===dep && s.state==="down" && !s.incomplete)).find(Boolean);
    if(last && problem(last)) {
      const shared=now-last.at<=120000 && affected[id]>1 ? affected[id]+" rooms affected in 2 min. " : "";
      if(dependency && monitor.at && Math.abs(monitor.at-last.at)<=120000)
        return verdict(4,"Likely cause",dependency.name+" reported down",shared+"Check the service monitor before changing room settings.");
      const timeout=last.result==="timeout";
      return verdict(timeout?3:4,timeout?"Unconfirmed":"Failed",
        timeout?"Confirmation deadline passed":({wifi:"Gateway did not accept sign-in",cast:"Discovery authorisation failed",iptv:"Playback failed to start",room:"Control command failed"})[id],
        shared+steps[id]);
    }
    if(dependency) return verdict(2,"Site warning",dependency.name+" reported down","Check the service monitor. Impact on this room is unconfirmed.");
    if(pending) return verdict(1,"Waiting","Awaiting confirmation","Let the current operation finish before trying again.");
    if(!last) return verdict(0,"No evidence",rows.length?"Incomplete activity":"No observed activity",steps[id]);
    if(last.slow) return verdict(2,"Slow","Confirmed in "+(last.ms/1000).toFixed(1)+" s",steps[id]);
    return last.retried ? verdict(0,"Recovered","Confirmed after automatic recheck","No further action unless the issue returns.") :
      verdict(0,"Confirmed","Last operation confirmed","Check the timeline if the guest still reports a problem.");
  });
}

export function registerGuestCare(app:FastifyInstance, db:PrismaClient, experience:Experience, readings:()=>Monitor, observations:()=>Observation[]) {
  app.get("/api/ops/guest-care",{preHandler:requirePermission("system.view")},async(req,reply)=>{
    reply.header("Cache-Control","private, no-store");
    const query=z.strictObject({room:z.string().min(1).max(128).optional()}).safeParse(req.query);
    if(!query.success) return reply.badRequest("Choose a room.");
    const rooms:Directory[]=await db.room.findMany({where:{isActive:true},select:{roomNumber:true,stayId:true,chromecastIp:true},orderBy:{roomNumber:"asc"}});
    const {room}=query.data;
    const selected=rooms.find(r=>r.roomNumber===room);
    if(room && !selected) return reply.notFound("This room is not active.");
    const endpoints=selected && await db.room.findFirst({
      where:{roomNumber:room,stayId:selected.stayId,isActive:true},
      select:{tvs:{where:{tokenHash:{not:null}},select:{lastSeen:true,resetId:true}},tablet:{select:{lastSeen:true,tokenHash:true}}}
    });
    if(selected && !endpoints) return reply.conflict("Room status changed. Refresh to check again.");
    const now=Date.now(), monitor=readings(), events=experience.evidence(rooms);
    const {queue,affected}=triage(events,now);
    const base={at:now,sampled:monitor.at,stale:monitor.stale,automatic:experience.canRetry(),rooms:rooms.map(r=>r.roomNumber),queue};
    if(!selected || !endpoints) return {...base,report:null};
    const rows=events.get(selected.roomNumber) ?? [];
    const paths=diagnose(rows,{
      tvs:endpoints.tvs,tablet:endpoints.tablet?.tokenHash ? endpoints.tablet : null,
      controls:observations().filter(d=>d.room===room),
      duplicate:!!selected.chromecastIp && rooms.some(r=>r!==selected && receiverAddress(r.chromecastIp)===receiverAddress(selected.chromecastIp))
    },monitor,now,affected);
    return {...base,report:{room,paths,total:rows.length,events:rows.slice(0,60)}};
  });
}
