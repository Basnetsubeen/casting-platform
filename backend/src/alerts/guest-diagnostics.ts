import type { Experience } from "./experience.js";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { readSync } from "../iptv/guide-sync.js";
import { playerWindow, type IptvPlaybackDiagnostics } from "../iptv/playback.js";
import type { ChannelHealth } from "../iptv/routes.js";
import type { Snapshot } from "./checks.js";
import { JourneyMeter, impaired, volume, type Journey, type Quality } from "./quality.js";

const surfaces = [
  ["pair","Casting","casting-proxy","Check receiver assignments, pairing codes and discovery on guest Wi-Fi."],
  ["wifi","Guest Wi-Fi","portal-service","Check portal availability, active plans and gateway synchronisation."],
  ["tv","TV home","room-tvs","Check TV enrolment, landing page publication and network reachability."],
] as const;

// Measure page loads separately so a high rate of background GETs cannot
// dilute a sign-in or pairing failure. Keep only time buckets and counts.
export function observePages(app: FastifyInstance, meter: JourneyMeter, followUp: JourneyMeter) {
  const routes = new Map<string,Journey>([
    ["/api/rooms/:roomNumber/pairing-code","pair"],
    ["/api/portal/config","wifi"],
    ["/api/tv/home","tv"],
  ]);
  const sessions = new Map<string,Journey>([
    ["/api/sessions/:guestSessionId/authorize-proxy","pair"],
    ["/api/portal/status","wifi"],
    ["/api/iptv/channels","tv"],
    ["/api/iptv/hls/channels","tv"],
  ]);
  app.addHook("onResponse", async (req,reply) => {
    if (req.method !== "GET") return;
    const path = req.routeOptions.url ?? "";
    const id = routes.get(path);
    if (id) meter.record(id, reply.statusCode, reply.elapsedTime);
    const session = sessions.get(path);
    if (session) followUp.record(session, reply.statusCode, reply.elapsedTime);
  });
}

type Bin = Quality["current"]["wifi"];
const repeatedFailures = "Repeated failures";
function concern(b: Bin, before: Bin) {
  // A rejected login or stale code isn't a server fault.
  const n = b.ok + b.failed;
  const prev = before.ok + before.failed;
  if (b.failed >= 3 && b.failed >= n * .1) return repeatedFailures;
  if (volume(b) >= 8 && b.slow >= volume(b) * .25) return "Slow responses";
  if (prev >= 20 && n >= 10 && b.failed >= 2 && b.failed/n >= before.failed/prev + .05)
    return "Rising errors";
  if (volume(b) >= 10 && volume(before) >= 10 && b.refused >= volume(b)*.5 &&
      b.refused/volume(b) >= before.refused/volume(before)+.3) return "Unusual refusals";
}

export function diagnosePages(snapshot: Snapshot, pages: JourneyMeter, actions: JourneyMeter, followUp: JourneyMeter) {
  const loads = pages.snapshot(), requests = actions.snapshot(), sessions = followUp.snapshot();
  const readings = snapshot.readings ??= new Map();
  return surfaces.map(([id,name,service,advice]) => {
    const dependency = snapshot.services.find(s => s.id === service);
    const stages = [
      { name:"Page", meter:pages, data:loads },
      { name:id === "wifi" ? "Sign-in" : id === "tv" ? "Room action" : "Pairing", meter:actions, data:requests },
      { name:id === "wifi" ? "Session status" : id === "tv" ? "Channel list" : "Discovery authorisation", meter:followUp, data:sessions },
    ].map(({name:stage,meter,data},index) => {
      const b = data.current[id], before = data.previous[id];
      const issue = concern(b,before);
      const key = "experience:"+id+":"+index;
      const reading = String(meter.reading(id));
      if (!volume(b)) snapshot.skipped.push(key);
      else readings.set(key,reading);
      // The normal monitor already raises sustained action failures at >=10 samples.
      if (issue && !(index === 1 && impaired(b))) {
        snapshot.conditions.push({key,kind:"service",severity:"warning",page:"monitor",reading,
          title:name+" · "+stage+" · "+issue, detail:advice+" "+b.failed+" failed, "+b.slow+" slow, "+b.refused+" refused of "+volume(b)+" requests."});
      }
      return { name:stage, issue, total:volume(b), failed:b.failed, slow:b.slow, refused:b.refused, previous:volume(before) };
    });
    // /health confirms process liveness only. Surface server-side errors in
    // the same fleet signal without opening a second incident for the stage.
    if (id === "pair" && dependency?.state === "up") {
      const failure = stages.find(s => s.issue === repeatedFailures);
      if (failure) {
        dependency.state = "warning";
        dependency.detail = failure.name + " has repeated server errors. Check casting diagnostics.";
      }
    }
    return {name, stages, dependency:dependency?.state ?? "unknown", advice:
      dependency?.state === "down" || dependency?.state === "warning" ? dependency.detail+" "+advice : advice};
  });
}

export function assessPlayer({current:c,previous:p}:ReturnType<typeof playerWindow>) {
  const n = c.started+c.unavailable, last = p.started+p.unavailable;
  const loss = n ? c.unavailable/n : 0;
  const prior = last ? p.unavailable/last : 0;
  const issue = c.unavailable >= 3 && loss >= .2 ? "Playback failures"
    : c.fallback >= 3 && c.fallback >= n*.2 ? "Frequent failover"
    : n >= 10 && last >= 10 && c.unavailable >= 2 && loss >= prior + .05 ? "Rising failures" : null;
  return { starts:c.started, attempts:n, fallback:c.fallback, failed:c.unavailable, issue,
    success:n ? Math.round(100*(1-loss)) : null, previous:last ? Math.round(100*(1-prior)) : null };
}

export async function diagnoseChannels(snapshot: Snapshot, db: PrismaClient, health:ChannelHealth,
  playback:IptvPlaybackDiagnostics, now:number) {
  const [channels,guide,job] = await Promise.all([
    db.iptvChannel.findMany({ where:{isActive:true}, orderBy:{number:"asc"},
      select:{id:true,number:true,name:true,kind:true,source:true,backupSource:true,guideId:true} }),
    db.iptvGuideProgramme.groupBy({by:["guideId"],where:{endsAt:{gt:new Date(now)}},_max:{endsAt:true}}),
    readSync(db),
  ]);
  const horizon = new Map(guide.map(g => [g.guideId,g._max.endsAt?.getTime()]));
  const windows = playback.windows(new Set(channels.map(c=>c.id)),now);
  const readings = snapshot.readings ??= new Map();
  const stale = health.probeStale() || health.interfaceFound?.() === false;
  const rows = channels.map(channel => {
    const {id,number,name,kind,guideId} = channel;
    const signal = health.view(channel);
    const primary = stale ? "unchecked" : signal.primary.status;
    const backup = !channel.backupSource ? null : stale ? "unchecked" : signal.backup?.status ?? "unchecked";
    const inspect = (role:"primary"|"backup") => {
      const feed = signal[role];
      const key = "stream:"+id+":"+role;
      const q = feed?.quality;
      if (stale || !feed?.checkedAt || feed.status!=="healthy" || !q) {
        if (role==="primary" || channel.backupSource) snapshot.skipped.push(key);
        return null;
      }
      const reading = feed.checkedAt;
      if (!q.faults.length && (q.lossPct===null || q.sound==="unchecked" || (kind==="TV" && q.picture==="unchecked"))) {
        snapshot.skipped.push(key);
      } else readings.set(key,reading);
      if (q.faults.length) snapshot.conditions.push({
        key,kind:"iptv",page:"iptv",severity:"warning",reading,
        title:"Channel "+number+" · "+role+" · "+q.faults.join(", "),
        detail:(q.faults.some(f=>f==="Packet loss" || f==="High jitter")
          ? "Check multicast delivery and the headend uplink." : "Check the encoder and incoming programme.")+
          (signal.qualitySwitch ? " Preferred feed is "+signal.qualitySwitch+"." : " Verify both feeds before switching."),
      });
      return {...q,checkedAt:reading};
    };
    const quality = {primary:inspect("primary"),backup:inspect("backup")};
    const sample = windows.get(id) ?? playerWindow();
    const player = assessPlayer(sample);
    const key = "player:"+id;
    const reading = String(sample.current.at);
    const advice = primary==="unhealthy" ? "Check the primary headend feed and interface."
      : primary==="unchecked" ? "Verify the probe and multicast interface before diagnosing playback."
      : backup==="unhealthy" ? "Restore the standby feed."
      : quality.primary?.faults.length || quality.backup?.faults.length
        ? "Check multicast delivery for loss or jitter. Check the encoder for picture and audio faults."
      : player.issue ? "Signal present. Check receiver codecs, conversion capacity and the TV network." : "";
    if (!sample.current.at) snapshot.skipped.push(key);
    else readings.set(key,reading);
    if (player.issue) snapshot.conditions.push({ key,kind:"iptv",page:"iptv",reading,
      severity:player.failed>=3 && !player.starts ? "critical":"warning",title:"Channel "+number+" · "+player.issue,
      detail:player.failed+" failures in "+player.attempts+" attempts and "+player.fallback+" failovers. "+advice });
    return {number,name,kind,primary,backup,quality,qualitySwitch:stale ? undefined : signal.qualitySwitch,advice,...player,
      until:guideId ? horizon.get(guideId) ?? 0 : null};
  });
  const short = rows.filter(r=>r.until!==null && r.until < now + 2*3600000);
  if (short.length) snapshot.conditions.push({key:"guide:coverage",kind:"iptv",page:"iptv",severity:"warning",
    title:"Programme listings running low",detail:short.length+" mapped channels have less than two hours left. Check guide IDs and refresh XMLTV."});
  if (job.enabled && (job.failures>=2 || now > job.next+5*60000))
    snapshot.conditions.push({key:"guide:sync",kind:"iptv",page:"iptv",severity:"warning",
      title:"Programme guide refresh needs attention",detail:"Check the provider and guide mappings. Last saved listings retained."});
  return rows;
}
export type Diagnostics = { journeys?: ReturnType<Experience["report"]>; pages:ReturnType<typeof diagnosePages>; channels:Awaited<ReturnType<typeof diagnoseChannels>> };
