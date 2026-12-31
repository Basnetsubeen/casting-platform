import type { Hourly } from "../fleet/history.js";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { JourneyEvent, JourneyReport } from "../fleet/journeys.js";
import type { Snapshot } from "./checks.js";

const paths = {
  wifi: [
    "Wi-Fi",
    "Sign-in → gateway acceptance",
    120,
    "portal-service",
    "Check access policies and portal synchronisation.",
  ],
  cast: [
    "Casting",
    "Pairing → discovery authorised",
    300,
    "casting-proxy",
    "Check receiver assignment and discovery on guest Wi-Fi.",
  ],
  launch: [
    "Receiver",
    "Pairing → reported app launch",
    300,
    "casting-proxy",
    "Check receiver reporting. Guests may pair without launching an app.",
  ],
  iptv: [
    "IPTV",
    "HLS request → player started",
    90,
    "iptv-hls",
    "Compare feed health with the player and channel diagnostics below.",
  ],
  room: [
    "Room devices",
    "Command → matching controller state",
    60,
    "",
    "Check the room controller, device mapping and availability.",
  ],
} as const;
type Path = keyof typeof paths;
type Operation = Exclude<Path, "launch">;
export type RoomEvent = {path:Path; at:number; ms:number; slow:boolean; retried:boolean; result:"pending"|"ok"|"failed"|"timeout"|"missing"};
type Evidence = { scope?:string; room?: string; retried?: boolean };
type Point = Evidence & {
  at: number;
  result: "ok" | "failed" | "missing" | "timeout" | "restored" | "retryFailed";
  ms: number;
};
type Pending = Evidence & {
  at: number;
  checked?: boolean;
  retryAt?: number;
  recheck?: () => Promise<boolean>;
  matches?: (state: string, attributes: Record<string, unknown>) => boolean;
};
const windowMs = 900_000;
class Track {
  hours = new Map<number, Hourly["rows"][number]>();
  constructor(readonly service:Path){}
  get slowLimit(){return this.service==="wifi"?5000:this.service==="room"?30000:this.service==="iptv"?10000:Infinity}
  pending = new Map<string, Pending>();
  points: Point[] = [];
  cursor = 0;
  reading = 0;
  // Only count work that the proposed shorter success cooldown could admit.
  lastSuccess?:number;
  readonly holds=new Map<number,number>();
  held(at:number) {
    const minute=Math.floor(at/60000);
    if(this.lastSuccess===undefined || at-this.lastSuccess<15000 || at-this.lastSuccess>=30000)return;
    this.holds.set(minute,Math.min(12000,(this.holds.get(minute)??0)+1));
    for(const m of this.holds.keys())if(m<=minute-15 || m>minute)this.holds.delete(m);
  }
  retryAfter = 0;
  retryFailures = 0;
  busy = false;
  record(at: number, result: Point["result"], ms = 0, evidence?: Evidence) {
    if (result==="ok" || result==="restored") {
      if (this.retryFailures>1) this.retryAfter=Math.min(this.retryAfter,at+30000);
      this.retryFailures=0;
    }
    this.points[this.cursor] = { at, result, ms, scope:evidence?.scope, room: evidence?.room, retried: evidence?.retried };
    this.cursor = (this.cursor + 1) % 12000;
    // Count outcomes at completion. Replaying the rolling window on each
    // heartbeat would inflate the totals. Retry attempts are not journeys.
    if(result==="ok" || result==="failed" || result==="missing" || result==="timeout"){
      const hour=Math.floor(at/3600000)*3600000;
      let row=this.hours.get(hour);
      if(!row){
        row={hour,service:this.service,confirmed:0,failed:0,slow:0,recovered:0,unconfirmed:0,timedOut:0};
        this.hours.set(hour,row);
        if(this.hours.size>2)this.hours.delete(Math.min(...this.hours.keys()));
      }
      if(result==="timeout"){row.unconfirmed++;row.timedOut=(row.timedOut??0)+1;}
      else if(result==="missing")row.unconfirmed++;
      else if(result==="failed")row.failed++;
      else{
        row.confirmed++;
        if(ms>=this.slowLimit)row.slow++;
        if(evidence?.retried)row.recovered++;
      }
    }
    if (result === "ok" || result === "failed" || result==="timeout") this.reading++;
  }
}

// Process-local, isolated per path. Credentials and correlation keys never go to
// logs, alerts or fleet. A lost report cannot confirm success or failure.
export class Experience {
  private salt = randomBytes(32);
  private events: Snapshot["events"] = [];
  private tracks = new Map<Path, Track>();
  constructor(
    private clock = Date.now,
    private allowed = () => true,
    private audit?: (id: Operation, result: "attempt" | "restored" | "failed") => void,
    receiverReports = false,
    private readonly profile = "",
  ) {
    for (const id of Object.keys(paths) as Path[]) {
      if (id !== "launch" || receiverReports) this.tracks.set(id, new Track(id));
    }
  }
  private key(key: string) {
    return createHmac("sha256", this.salt).update(key).digest("base64url");
  }
  private readonly run=randomUUID();
  private last?: JourneyReport;
  history(at:number):Hourly|undefined {
    if(this.last?.at!==at)return;
    const end=Math.floor(at/3600000)*3600000;
    const rows=Array.from(this.tracks.values()).flatMap(t=>Array.from(t.hours.values()))
      .filter(r=>r.hour===end || r.hour===end-3600000).map(r=>({...r}));
    return rows.length?{run:this.run,rows}:undefined;
  }
  fleet(rooms: { number: string; active: boolean }[]): JourneyReport | undefined {
    const sample = this.last;
    if (!sample || this.clock() - sample.at > 90000 || this.clock() < sample.at) return;
    const labels = new Map(rooms.filter((r) => r.active).map((r) => [this.key(r.number), r.number]));
    return {
      ...sample,
      events: sample.events.map((e) => ({ ...e, room: e.room ? (labels.get(e.room) ?? null) : null })),
    };
  }
  // Resolve only current stays. Neither receipt IDs nor stay identifiers leave this process.
  evidence(rooms: { roomNumber: string; stayId: string }[]) {
    const now = this.clock();
    const labels = new Map(rooms.map(r => [this.key(JSON.stringify([r.roomNumber,r.stayId])),r.roomNumber]));
    const events = new Map<string, RoomEvent[]>();
    for (const [path, track] of this.tracks) {
      const add = (p: Evidence & {at:number}, result:RoomEvent["result"], ms:number) => {
        if (!p.scope || p.at <= now-windowMs || p.at > now) return;
        const number=labels.get(p.scope);
        if (!number) return;
        const rows=events.get(number) ?? [];
        rows.push({path, at:p.at, result, ms, slow:result==="ok" && ms>=track.slowLimit, retried:!!p.retried});
        events.set(number,rows);
      };
      // Iterate the ring oldest first so simultaneous completions retain their order.
      for (let i=0; i<track.points.length; i++) {
        const p=track.points[(track.cursor+i)%track.points.length];
        if (p.result!=="retryFailed" && p.result!=="restored") add(p,p.result,p.ms);
      }
      for (const p of track.pending.values()) {
        const age=now-p.at;
        const limit=paths[path][2]*1000;
        if (age>limit) add({...p, at:p.at+limit},"timeout",limit);
        else add(p,"pending",age);
      }
    }
    for (const rows of events.values()) rows.reverse().sort((a,b)=>b.at-a.at);
    return events;
  }
  canRetry(id?: Operation) {
    if (!this.allowed()) return false;
    const track=id && this.tracks.get(id);
    return !track || track.retryFailures<2 || this.clock()>=track.retryAfter;
  }
  markRetried(id: Operation, key: string) {
    const entry = this.tracks.get(id)?.pending.get(this.key(key));
    if (entry) entry.retried = true;
  }
  begin(id: Path, key: string, matches?: Pending["matches"], room?: string | null, recheck?:Pending["recheck"], stayId?:string|null) {
    const track = this.tracks.get(id);
    if (!track) return;
    const digest = this.key(key),
      at = this.clock();
    const prior = track.pending.has(digest)
      ? digest
      : track.pending.size >= 4096
        ? track.pending.keys().next().value
        : undefined;
    if (prior) {
      const old=track.pending.get(prior)!;
      track.record(at, at-old.at>paths[id][2]*1000?"timeout":"missing", 0, old);
      track.pending.delete(prior);
    }
    track.pending.set(digest, { at, matches, recheck,
      scope:room && stayId ? this.key(JSON.stringify([room,stayId])) : undefined, room: room ? this.key(room) : undefined });
  }
  finish(id: Path, key: string, ok = true) {
    const track = this.tracks.get(id);
    if (!track || !track.pending.size) return;
    const digest = this.key(key),
      point = track.pending.get(digest);
    if (!point) return;
    track.pending.delete(digest);
    if(id==="wifi" && point.checked) point.retried=true;
    const at = this.clock(),
      ms = at - point.at;
    track.record(at, ms < 0 ? "missing" : ms > paths[id][2] * 1000 ? "timeout" : ok ? "ok" : "failed", ms, point);
  }
  cancel(id: Path, key: string) {
    this.tracks.get(id)?.pending.delete(this.key(key));
  }
  // An active-session query can race a new sign-in. Retire only receipts
  // already pending before that query, and only after it succeeds.
  wifiSnapshot() {
    const pending = this.tracks.get("wifi")!.pending;
    if (!pending.size) return;
    const before = new Map(pending);
    return (active: { id: string }[]) => {
      for (const session of active) before.delete(this.key(session.id));
      for (const [key, point] of before) {
        if (pending.get(key) === point) pending.delete(key);
      }
    };
  }
  // Capture identity before issuing the GET. A late read must never verify
  // a later command even when the two requested the same value.
  readback(key: string) {
    const pending = this.tracks.get("room")!.pending;
    if (!pending.size) return;
    const digest = this.key(key),
      before = pending.get(digest);
    if (!before?.matches) return;
    return (state: string, attributes: Record<string, unknown>, retried = false) => {
      if (pending.get(digest) !== before) return;
      if (before.matches!(state, attributes)) {
        if (retried) before.retried = true;
        this.finish("room", key);
        return true;
      }
      return false;
    };
  }
  // One local batch per path and cooldown. No operation is replayed and
  // regular confirmations arriving during the wait remove their own work.
  async recoverSilent(syncWifi?: () => Promise<boolean>) {
    const now=this.clock();
    const due=(id:"wifi"|"room")=>{
      const items=[];
      for (const [key,p] of this.tracks.get(id)!.pending) {
        if(now-p.at<(this.profile==="early-"+id?10000:15000)) break;
        if((p.checked && (!p.retryAt || now<p.retryAt)) || p.retried || now-p.at>paths[id][2]*1000-4000 || (id==="room" && !p.recheck)) continue;
        items.push({key,p});
      }
      // First checks take priority. Allow one final check after a transient
      // failure, only while the original operation is still pending.
      return id==="room" ? items.sort((a,b)=>Number(!!a.p.checked)-Number(!!b.p.checked)).slice(0,8) : items;
    };
    const wifi=due("wifi"),room=due("room");
    await Promise.all([
      syncWifi && wifi.length && this.retry("wifi",async()=>{
        for(const {p} of wifi) {
          p.retryAt=p.checked ? undefined : now+30000;
          p.checked=true;
        }
        return syncWifi();
      }),
      room.length && this.retry("room",async()=>{
        const results=await Promise.all(room.map(async({key,p})=>{
          if(this.tracks.get("room")!.pending.get(key)!==p)return true;
          p.retryAt=p.checked ? undefined : now+30000;
          p.checked=true;
          try { return await p.recheck!(); } catch { return false; }
        }));
        return results.every(Boolean);
      })
    ]);
  }
  async retry(id: Operation, work: () => Promise<boolean>) {
    const track = this.tracks.get(id)!;
    const now = this.clock();
    if (track.busy || !this.allowed()) return false;
    if (now < track.retryAfter) {track.held(now);return false;}
    track.lastSuccess=undefined;
    track.busy = true;
    track.retryAfter = now + 30000;
    let ok = false;
    try {
      this.audit?.(id, "attempt");
      ok = await work();
      return ok;
    } catch {
      return false;
    } finally {
      track.busy = false;
      // Only shorten the cooldown after a successful retry. A failed
      // retry, disabled recovery and concurrent work retain the original gates.
      if (ok) {
        track.lastSuccess=this.clock();
        if (this.profile==="burst-"+id) track.retryAfter=Math.min(track.retryAfter,track.lastSuccess+15000);
      }
      // Repeated receiver or player errors should not amplify an upstream outage.
      if (!ok && (id==="cast" || id==="iptv")) {
        track.retryFailures=Math.min(5,track.retryFailures+1);
        track.retryAfter=this.clock()+Math.min(300000,30000*2**(track.retryFailures-1));
      }
      this.events.unshift({
        at: Math.floor(this.clock() / 1000),
        name: paths[id][0] + " · service retry",
        action: ok ? "retryOK" : "retryFailed",
      });
      this.events.length = Math.min(this.events.length, 50);
      track.record(this.clock(), ok ? "restored" : "retryFailed");
      this.audit?.(id, ok ? "restored" : "failed");
    }
  }
  report(snapshot: Snapshot, devices?: { configured: boolean; recent: number; unavailable: number }) {
    const now = this.clock();
    if (this.events.length)
      snapshot.events = [...this.events, ...snapshot.events].sort((a, b) => b.at - a.at).slice(0, 100);
    const dependency = (key: string) => snapshot.services.find((s) => s.id === key);
    const gateway = dependency("network-config-service");
    const evidence: JourneyEvent[] = [];
    const rows = Array.from(this.tracks, ([id, t]) => {
      const [name, stage, seconds, service, guide] = paths[id];
      for (const [key, point] of t.pending) {
        const expires = point.at + seconds * 1000;
        if (now <= expires && point.at <= now) continue;
        t.pending.delete(key);
        t.record(Math.min(now, expires), now>expires?"timeout":"missing", 0, point);
      }
      const times: number[] = [];
      let recovered = 0;
      let failed = 0,
        timedOut = 0,
        unconfirmed = 0,
        retried = 0,
        restored = 0;
      const slowLimit = t.slowLimit;
      for (const p of t.points) {
        if (p.at <= now - windowMs || p.at > now) continue;
        const event = { at: p.at, room: p.room ?? null, path: id };
        if (p.result === "failed" || p.result === "missing" || p.result === "timeout")
          evidence.push({ ...event, result: p.result === "failed" ? "failed" : p.result === "timeout" ? "timedOut" : "unconfirmed" });
        if (p.result === "ok") {
          times.push(p.ms);
          if (p.retried) {
            recovered++;
            evidence.push({ ...event, result: "recovered" });
          }
          if (p.ms >= slowLimit) evidence.push({ ...event, result: "slow" });
        } else if (p.result === "failed") failed++;
        else if (p.result === "timeout") {timedOut++;unconfirmed++;}
        else if (p.result === "missing") unconfirmed++;
        else {
          retried++;
          if (p.result === "restored") restored++;
        }
      }
      times.sort((a, b) => a - b);
      const confirmed = times.length,
        total = confirmed + failed;
      const p95 = confirmed ? times[Math.ceil(confirmed * 0.95) - 1] : null;
      // Discovery and app launches include time spent choosing content.
      // Only flag latency on the three machine-controlled paths.
      const slow = times.filter((ms) => ms >= slowLimit).length;
      const issue =
        failed >= 3 && failed >= total * 0.1
          ? "Repeated failures"
          : timedOut>=3 && timedOut*100>=(total+timedOut)*(id==="launch"?80:25)
            ? "Missing confirmations"
          : confirmed >= 10 && slow >= confirmed * 0.25
            ? "Slow confirmations"
            : undefined;
      const key = "experience:path:" + id,
        reading = String(t.reading);
      const local = dependency(service);
      const cause =
        id !== "room" && gateway?.state === "down"
          ? gateway
          : id === "iptv" && dependency("feeds")?.state === "down"
            ? dependency("feeds")
            : local?.state === "down" || local?.state === "warning"
              ? local
              : undefined;
      const coverage = id === "room" ? devices : undefined;
      const cable=snapshot.cableImpact?.[id];
      const cooldown=t.retryFailures>=2 && t.retryAfter>now;
      const guidance=(cable ? cable.title+". "+cable.detail+" " : "")+
        (cooldown ? "Repeated retries failed. Next automatic retry eligible in "+Math.ceil((t.retryAfter-now)/1000)+" s. " : "");
      const advice = guidance + (
        coverage && !coverage.configured
          ? "Connect a room controller and map its devices to enable state checks."
          : (coverage
              ? coverage.recent +
                " devices checked in the last five minutes, " +
                coverage.unavailable +
                " unavailable. "
              : "") +
            (cause
              ? cause.name + " · " + cause.detail + " "
              : local?.state === "unknown"
                ? local.detail + ". "
                : "") +
            guide);
      if (!total && !issue) snapshot.skipped.push(key);
      else (snapshot.readings ??= new Map()).set(key, reading);
      if (issue) {
        snapshot.conditions.push({
          key,
          reading: issue==="Missing confirmations" ? reading+":"+Math.floor(now/30000) : reading,
          kind: "service",
          page: "monitor",
          severity: "warning",
          title: name + " · " + issue,
          detail: issue==="Missing confirmations" ? timedOut+" of "+(total+timedOut)+" journeys exceeded "+seconds+" seconds. "+advice : failed + " failed, " + slow + " slow of " + total + " observed outcomes. " + advice,
        });
        if (issue!=="Missing confirmations" && local?.state === "up") {
          local.state = "warning";
          local.detail = name + " · " + issue + ". " + guide;
        }
      }
      let status = "No activity";
      if (issue) status = issue;
      else if (coverage && !coverage.configured) status = "Not configured";
      else if (coverage?.unavailable) status = "Check devices";
      else if (cause || cable) status = "Check dependency";
      else if (failed) status = "Failures observed";
      else if (retried > restored) status = "Retry failed";
      else if (local?.state === "unknown") status = "Service unverified";
      else if (unconfirmed) status = "Incomplete evidence";
      else if (confirmed) status = "Confirmed";
      else if (t.pending.size) status = "Waiting";
      return {
        id,
        name,
        stage,
        confirmed,
        recovered,
        failed,
        slow,
        pending: t.pending.size,
        timedOut,
        unconfirmed,
        p95,
        retried,
        restored,
        advice,
        status,
      };
    });
    const retryEnabled =
      this.allowed() && (snapshot.recovery === "observe" || snapshot.recovery === "active");
    this.last = {
      at: now,
      retryEnabled,
      profile:/^(burst-(wifi|room|cast|iptv)|early-(room|wifi))$/.test(this.profile)?this.profile:"default",
      paths: rows.map(
        ({ id, confirmed, failed, pending, unconfirmed, timedOut, slow, recovered, retried, restored, p95 }) => ({
          id,
          holds:Math.min(12000,[...this.tracks.get(id)!.holds].reduce((n,[m,value])=>
            m>Math.floor(now/60000)-15 && m<=Math.floor(now/60000)?n+value:n,0)),
          confirmed,
          failed,
          pending,
          unconfirmed,
          timedOut,
          slow,
          recovered,
          retried,
          restored,
          p95,
        }),
      ),
      events: evidence.sort((a, b) => b.at - a.at).slice(0, 250),
    };
    return { paths: rows, retryEnabled };
  }
}
declare module "fastify" {
  interface FastifyInstance {
    experience?: Experience;
  }
}
