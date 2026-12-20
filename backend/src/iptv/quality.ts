import { z } from "zod";
import type { Health } from "./routes.js";

const interval=z.object({
  missing:z.number().int().nonnegative(), lossPct:z.number().min(0).max(100).nullable(), jitterMs:z.number().nonnegative().nullable(),
});
const sample = z.object({
  blackoutMs:z.number().int().min(0).max(7000).optional(),
  halves:z.array(interval).length(2).optional(),
  method:z.enum(["RTP","TS"]), packets:z.number().int().nonnegative(), missing:z.number().int().nonnegative(),
  lossPct:z.number().min(0).max(100).nullable(), jitterMs:z.number().nonnegative().nullable(),
  picture:z.enum(["moving","black","frozen","absent","unchecked"]),
  sound:z.enum(["present","absent","silent","unchecked"]),
});
export type StreamQuality = z.infer<typeof sample> & { faults:string[]; confirmed:string[] };

export function measure(input:unknown, checkedAt:string, previous?:Health): StreamQuality | undefined {
  const parsed=sample.safeParse(input);
  if (!parsed.success) return;
  const {halves,blackoutMs,...q}=parsed.data;
  const gap=Date.parse(checkedAt)-Date.parse(previous?.checkedAt ?? "");
  if (gap===0) return previous?.quality;
  const faults:string[]=[];
  if (q.lossPct!==null && q.lossPct>=1 && q.missing>=3) faults.push("Packet loss");
  if (q.jitterMs!==null && q.jitterMs>=40) faults.push("High jitter");
  if (q.picture==="black") faults.push("Black screen");
  if (q.picture==="frozen") faults.push("Frozen video");
  if (q.picture==="absent") faults.push("Missing video");
  if (q.sound==="absent") faults.push("Missing audio");
  if (q.sound==="silent") faults.push("Audio silence");
  const last=gap>0 && gap<=7*60_000 && previous?.status==="healthy" ? previous.quality : undefined;
  // Require the full-window threshold and independent evidence from
  // both halves. A single burst cannot confirm itself on repeated polls.
  const sustained = (f:string) => halves?.every(h =>
    f==="Packet loss" ? h.lossPct!==null && h.lossPct>=1 && h.missing>=3 :
    f==="High jitter" && h.jitterMs!==null && h.jitterMs>=40);
  // Only a simultaneous loss of picture AND sound spanning two full
  // media intervals qualifies. Keep separate-sample confirmation otherwise.
  const blackout=(blackoutMs??0)>=3500 && q.picture==="black" && q.sound==="silent";
  return { ...q,faults,confirmed:faults.filter(f=>last?.faults.includes(f) || sustained(f) ||
    (blackout && (f==="Black screen" || f==="Audio silence"))) };
}

export function forKind(reading:Health,kind?:string):Health {
  const q=reading.quality;
  if (!q || kind!=="RADIO") return reading;
  const relevant=(s:string)=>!["Missing video","Black screen","Frozen video"].includes(s);
  return {...reading,quality:{...q,faults:q.faults.filter(relevant),confirmed:q.confirmed.filter(relevant)}};
}

// Keep a working feed unless the replacement was recently decoded, has
// headroom on transport thresholds, and has no suspected faults of its own.
export function qualityTarget(primary:Health, backup:Health|null, kind:string|undefined, now:number): "primary" | "backup" | undefined {
  if (!backup || primary.status!=="healthy" || backup.status!=="healthy") return;
  const a=now-Date.parse(primary.checkedAt??""), b=now-Date.parse(backup.checkedAt??"");
  if (!(a>=0 && b>=0 && Math.max(a,b)<=90_000 && Math.abs(a-b)<=45_000)) return;
  const clear=(q?:StreamQuality)=>q && !q.faults.length && q.sound==="present" &&
    (kind==="RADIO" || q.picture==="moving") && q.lossPct!==null && q.lossPct<0.5 &&
    (q.jitterMs===null || q.jitterMs<25);
  if (primary.quality?.confirmed.length && clear(backup.quality) &&
    (!primary.quality.confirmed.includes("High jitter") || backup.quality!.jitterMs!==null)) return "backup";
  if (backup.quality?.confirmed.length && clear(primary.quality) &&
    (!backup.quality.confirmed.includes("High jitter") || primary.quality!.jitterMs!==null)) return "primary";
}
