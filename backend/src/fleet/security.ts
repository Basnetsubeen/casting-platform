import { z } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { serviceId } from "../alerts/signals.js";
import { security, securityFindings } from "../alerts/security.js";
import { visibility } from "./access.js";
import { hotelId } from "./report.js";
import { dayOfThreats, latestRatings } from "./trends.js";

const guides = {
  firewall: "Compare the live gateway rules with the approved plan from the local console. Escalate unexpected changes before applying a rollback.",
  ssh: "Review the SSH journal and active support grants. Confirm recent maintenance with the engineer. Revoke any unrecognized grant in Site access.",
  login: "Review failed sign-ins and account locks with the duty manager. Verify the owner before resetting access.",
  denied: "Compare denied operations with the operator’s assigned role and site. Check recent privilege changes in the audit log.",
  blocked: "Open Protection in the site console. Identify the blocked devices and the reasons before unblocking any.",
  changed: "Compare the files in the casting-monitor journal with approved maintenance. Remove unrecognized accounts and SSH keys.",
  suspicious: "Treat this as a possible break-in. Preserve the journal, isolate the appliance from the internet and contact support.",
  media: "Check the headend and backup stream in IPTV diagnostics. Verify fresh segments before considering a worker restart.",
  cast: "Check room mapping and receiver connectivity. Verify the same-room session before clearing any pairing.",
  service: "Open service quality and check dependencies, recent changes and recovery history before restarting anything.",
  coverage: "Check the site reporter, watchdog and journal access. Missing measurements cannot establish that the site is safe.",
};
type Step = keyof typeof guides;
const parsed = z.object({
  security: security.nullish(),
  at: z.number().nullish(),
  services: z.array(z.object({ id: serviceId, state: z.enum(["up","warning","down","unknown"]) })).nullish(),
});
type Site = { supportHeldAt?: Date | null; supportHoldReason?: string | null; id: string; name: string; region: string; received: Date | null; healthReport: unknown; healthSimulated: boolean };
export function assessSecurity(row: Site, now: number) {
  const source = parsed.safeParse(row.healthReport);
  const fresh = (at?: number) => !!at && now-at <= 180000 && at <= now+10000;
  const data = source.success && row.received && fresh(+row.received) ? source.data : undefined;
  const sample = data?.security && fresh(data.security.at) ? data.security : null;
  const findings = sample ? securityFindings(sample).conditions : [];
  const partial = !sample || sample.ssh === null || sample.firewall === "unknown" ||
    sample.login === null || sample.denied === null;
  const faults = fresh(data?.at ?? undefined) ? (data?.services ?? []).filter(s => s.state === "warning" || s.state === "down") : [];
  const steps = new Set<Step>();
  for (const c of findings) steps.add(c.key.slice("security:".length) as Step);
  for (const s of faults) {
    if (s.id === "casting-proxy") steps.add("cast");
    else if (s.id.startsWith("iptv-") || s.id === "feeds") steps.add("media");
    else steps.add("service");
  }
  if (partial) steps.add("coverage");
  return { heldAt: row.supportHeldAt, holdReason: row.supportHoldReason, id:row.id, name:row.name, region:row.region, simulated:row.healthSimulated,
    sample, partial, findings: findings.map(c => ({ title:c.title, severity:c.severity })),
    faults, steps:[...steps], critical:!!row.supportHeldAt || findings.some(c=>c.severity==="critical") };
}

const configured = () => process.env.FLEET_LOCAL_TRIAGE === "1";
let busy = false;
let next = 0;
export async function recommend(row: ReturnType<typeof assessSecurity>, request = fetch) {
  const options = row.steps;
  const outcome = (source: string, first?: Step) => ({
    source, at:row.sample?.at ?? null,
    steps: (first ? [first,...options.filter(s=>s!==first)] : options).map(key=>({key, text:guides[key]})),
  });
  if (!options.length || !configured()) return outcome("rules");
  if (busy || Date.now()<next) return outcome("busy");
  busy = true;
  next = Date.now()+5000;
  try {
    // Never send site metadata, user input, detailed logs, addresses or credentials.
    // The model can prioritize only a vetted playbook. It has no tool interface.
    const endpoint = process.env.FLEET_MODEL_HOST === "desktop" ? "host.docker.internal" : "127.0.0.1";
    const fields = row.sample;
    const evidence = { login:fields?.login, denied:fields?.denied, ssh:fields?.ssh,
      firewall:fields?.firewall, faults:row.faults, candidates:options };
    const res = await request("http://"+endpoint+":11434/api/generate", {
      method:"POST", redirect:"error", signal:AbortSignal.timeout(30000),
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({ model:"gemma3:4b", stream:false, keep_alive:"2m",
        options:{ temperature:0, num_predict:48, num_ctx:1024 },
        prompt:"Select the most urgent first check for a hotel operator. Prioritize evidence of security trouble over service warnings, and service warnings over missing telemetry. Return JSON with first from candidates. "+JSON.stringify(evidence),
        format:{ type:"object", properties:{first:{type:"string",enum:options}}, required:["first"], additionalProperties:false },
      }),
    });
    if (!res.ok || !res.body) { await res.body?.cancel(); return outcome("unavailable"); }
    const reader=res.body.getReader();
    let raw="";
    const decoder=new TextDecoder();
    while(true) {
      const {done,value}=await reader.read();
      if(done) break;
      raw+=decoder.decode(value,{stream:true});
      if(raw.length>8192) { await reader.cancel(); return outcome("unavailable"); }
    }
    const envelope=z.object({response:z.string().max(256),done:z.literal(true)}).parse(JSON.parse(raw));
    const answer=z.strictObject({first:z.enum(options)}).parse(JSON.parse(envelope.response));
    if (options.includes("suspicious") && answer.first !== "suspicious") return outcome("policy","suspicious");
    if (!options.includes("suspicious") && options.includes("firewall") && answer.first !== "firewall") return outcome("policy","firewall");
    if (row.findings.length && !["suspicious","firewall","changed","ssh","login","denied","blocked"].includes(answer.first))
      return outcome("policy");
    return outcome("local",answer.first);
  } catch { return outcome("unavailable"); }
  finally { busy=false; }
}

type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
const select = {id:true,name:true,region:true,received:true,healthReport:true,healthSimulated:true};
export function registerSecurity(app: FastifyInstance, db: PrismaClient, read: Check) {
  const root="/api/fleet/hotels/";
  app.get(root+"portfolio/security",{preHandler:read},async(req,reply)=>{
    reply.header("Cache-Control","no-store");
    if(req.account!.role==="VIEWER") return reply.forbidden();
    const params=z.strictObject({ q:z.string().trim().max(100).default(""),
      page:z.coerce.number().int().min(1).max(100000).default(1),
      filter:z.enum(["all","review","missing"]).default("all") }).safeParse(req.query);
    if(!params.success) return reply.badRequest("Invalid filter");
    const {q,page,filter}=params.data;
    const needle=q.toLowerCase(), now=Date.now();
    const scope=visibility(req.account!).sql();
    // Project only the two bounded observations, never room or directory records.
    const sites=await db.$queryRaw<Site[]>`
      SELECT id,name,region,received,"healthSimulated","supportHeldAt","supportHoldReason",
        jsonb_build_object('at',"healthReport"->'at','services',"healthReport"->'services',
          'security',"healthReport"->'security') AS "healthReport"
      FROM (SELECT id,name,region,received,"healthSimulated","supportHeldAt","supportHoldReason","healthReport","keyHash" IS NOT NULL AS enrolled
            FROM "FleetHotel" ${scope}) h WHERE enrolled`;
    const rows=sites.filter(h=>!needle || [h.id,h.name,h.region].some(s=>s.toLowerCase().includes(needle)))
      .map(h=>assessSecurity(h,now));
    const review=rows.filter(r=>r.heldAt || r.findings.length), missing=rows.filter(r=>r.partial);
    const matches=filter==="review"?review:filter==="missing"?missing:rows;
    matches.sort((a,b)=>Number(b.critical)-Number(a.critical)||b.findings.length-a.findings.length||
      b.faults.length-a.faults.length||a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
    const shown=matches.slice((page-1)*50,page*50), ids=shown.map(r=>r.id),
      [ratings,days]=await Promise.all([latestRatings(db,ids,now),dayOfThreats(db,ids,now)]);
    return {admin:req.account!.role==="ADMINISTRATOR",total:rows.length,review:review.length,missing:missing.length,matched:matches.length,
      rows:shown.map(r=>({...r,rating:ratings.get(r.id) ?? null,day:days.get(r.id) ?? null})),local:configured()};
  });
  app.post(root+":id/triage",{preHandler:read},async(req,reply)=>{
    reply.header("Cache-Control","no-store");
    if(req.account!.role==="VIEWER") return reply.forbidden();
    const id=(req.params as {id:string}).id;
    if(!hotelId.safeParse(id).success || !z.strictObject({}).safeParse(req.body).success) return reply.badRequest();
    const site=await db.fleetHotel.findFirst({where:{AND:[visibility(req.account!).where,{id,keyHash:{not:null}}]},select});
    if(!site) return reply.notFound();
    const assessment=assessSecurity(site,Date.now());
    const result=await recommend(assessment);
    await db.auditEvent.create({data:{method:"REVIEW",route:"/fleet/security/triage",username:req.account!.username,
      target:[id,result.source,...result.steps.map(s=>s.key)].join(" · "),status:200}});
    return result;
  });
}
