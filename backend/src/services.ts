import type { FastifyInstance, FastifyReply } from "fastify";
import { request } from "node:http";
import { z } from "zod";
import { requirePermission } from "./auth.js";

import { images, patchWindows } from "./fleet/image-report.js";

const ids = z.enum(["radius", "snmp", "pms"]);
const actions = z.enum(["start", "stop", "restart"]);
const response = z.object({
  service: ids,
  state: z.enum(["starting", "healthy", "degraded", "failed", "stopped"]),
  detail: z.string().max(100),
  starts: z.number().int().nonnegative(),
  since: z.string().datetime().nullable(),
  checked: z.string().datetime().nullable(),
  enabled: z.boolean(),
});
type Id = z.infer<typeof ids>;
type Action = z.infer<typeof actions>;
function control(id: Id, action?: Action) {
  return new Promise<z.infer<typeof response>>((resolve, reject) => {
    const req = request(
      {
        socketPath: "/run/catalog/" + id + "/service.sock",
        method: action ? "POST" : "GET",
        path: action ? "/" + action : "/",
        agent: false,
      },
      (res) => {
        let text = "";
        res.on("data", (buf) => {
          text += buf;
          if (text.length > 2048) req.destroy(Error("Invalid reply"));
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            const status = response.parse(JSON.parse(text));
            if (res.statusCode !== 200 || status.service !== id) throw Error("Unavailable");
            resolve(status);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    const timer = setTimeout(() => req.destroy(Error("Service timeout")), action ? 8000 : 2000);
    req
      .on("close", () => clearTimeout(timer))
      .on("error", reject)
      .end();
  });
}
export function registerServices(app: FastifyInstance, send = control) {
  registerWorkloads(app);
  registerReviews(app);
  const path = "/api/ops/services";
  const guard = { preHandler: requirePermission("system.view") };
  app.get(path, guard, async (_, reply) => {
    reply.header("cache-control", "no-store");
    return Promise.all(
      ids.options.map(async (service) => {
        try {
          return await send(service);
        } catch {
          return { service, state: "unavailable" };
        }
      }),
    );
  });
  const pending = new Set<string>();
  app.post(path + "/:service/:action", guard, async (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR")
      return reply.forbidden("Only property administrators can manage services.");
    const input = z.object({ service: ids, action: actions }).safeParse(req.params);
    if (!input.success || req.body !== undefined)
      return reply.badRequest("Use an approved service action without options.");
    const { service, action } = input.data;
    if (pending.has(service)) return reply.conflict("A change is already in progress.");
    pending.add(service);
    try {
      const audit = {
        username: req.account.username,
        method: "CONTROL",
        route: path,
        target: service + "/" + action,
      };
      await app.users.addAudit({ ...audit, status: 202 });
      try {
        return await send(service, action);
      } catch {
        return reply.serviceUnavailable(
          "Could not confirm the service change. Refresh its status before retrying.",
        );
      }
    } finally {
      pending.delete(service);
    }
  });
}

const workloadName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const operation = z.enum(["deploy", "start", "stop", "restart", "remove"]);
const forward = z.object({
  bind: z.string().max(15), host: z.number().int().min(20000).max(29999),
  target: z.number().int().min(1).max(65535), protocol: z.enum(["tcp", "udp"]),
}).strict();
const create = z.object({
  template: workloadName, revision: z.string().regex(/^[0-9a-f]{64}$/), name: workloadName,
  memory: z.number().int().min(32).max(32768), cpu: z.number().min(.1).max(16),
  network: z.string().regex(/^(none|console|hotel-net-[a-z][a-z0-9-]{0,39})$/),
  ip: z.string().max(15).regex(/^([0-9]{1,3}(\.[0-9]{1,3}){3})?$/),
  forwards: z.array(forward).max(16),
}).strict();
const zone = z.object({
  vlan:z.number().int().min(1).max(4094), trunk:z.string().regex(/^port[1-6]$/),
  address:z.string().max(19), device:z.string().max(15), network:z.string().max(64),
});
const serviceRule = z.object({
  via:z.string().regex(/^(port[1-6]|vlan[1-9][0-9]{0,3})$/),
  protocol:z.enum(["tcp","udp"]), action:z.enum(["forward","accept","drop"]),
  source:z.string().max(18).regex(/^[0-9.]+(\/[0-9]{1,2})?$/),
  target:z.number().int().min(1).max(65535), host:z.number().int().min(20000).max(29999),
}).strict();
const serviceZone = z.object({zone,rules:z.array(serviceRule).max(16)}).nullish();
const requestId = z.string().regex(/^[0-9a-f]{32}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const props = z.object({
  name:workloadName, uid:z.number().int().min(1).max(65535),
  memory:z.number().int().min(32).max(32768), cpu:z.number().min(.1).max(16),
  size:z.number().int().positive().max(512*1024*1024), rules:z.array(serviceRule).max(16),
});
const parent = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,9}$/);
const scan = z.object({
  passed:z.boolean(),unsupported:z.boolean(),database:z.number(),scanned:z.number(),
  image:z.string().max(71), scanner:z.string().max(71), findings:z.array(z.string().max(140)).max(8),
  counts:z.record(z.string(),z.number().int().nonnegative()),
});
const imageId = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const peer = serviceRule.pick({via:true,source:true,target:true});
const attachment = {service:ids,vlan:zone.shape.vlan,revision:digest};
const reviewAction = z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("connection"),service:ids}),
  z.strictObject({action:z.literal("attach"),...attachment,peers:z.array(peer).min(1).max(16)}),
  z.strictObject({action:z.literal("detach"),...attachment}),
  z.strictObject({action:z.literal("retire"),name:workloadName,image:imageId}),
  z.object({action:z.literal("rescan"),image:imageId}).strict(),
  z.object({action:z.literal("provision"),parent,vlan:zone.shape.vlan,address:z.string().max(18).regex(/^[0-9.]+\/[0-9]{1,2}$/)}).strict(),
  props.extend({action:z.literal("begin"),publisher:workloadName,signature:z.string().min(44).max(1368).regex(/^[a-zA-Z0-9+/]+={0,2}$/),vlan:zone.shape.vlan.nullable()}).strict(),
  z.object({action:z.literal("finish"),id:requestId}).strict(),
  z.object({action:z.literal("approve"),id:requestId,sha256:digest}).strict(),
  z.object({action:z.literal("reject"),id:requestId}).strict(),
]);
const chunk = z.object({id:requestId,offset:z.number().int().nonnegative(),data:z.string().min(4).max(699052)}).strict();
const reviewList = z.object({
  monitored:z.array(z.object({
    image:imageId,names:z.array(z.string().max(60)).max(128),
    state:z.enum(["clear","review","stale","scanning","pending","queued","failed"]),
    error:z.string().max(160).nullable(),scanned:z.number().int().nullable(),database:z.number().int().nullable(),
    counts:scan.shape.counts.nullable(),unsupported:z.boolean(),findings:scan.shape.findings,
  })).max(128),
  zones:z.array(zone).max(64), publishers:z.record(z.string(),digest), database:z.number().nullable(),
  uplinks:z.array(z.object({parent,trunk:zone.shape.trunk,first:zone.shape.vlan,last:zone.shape.vlan,pool:z.string().max(18)})).max(16),
  pending:z.array(props.extend({
    publisher:workloadName.optional(),keyHash:digest.optional(),scan:scan.nullish(),zone:zone.nullable(), id:requestId, sha256:digest.nullable(), mine:z.boolean(),
    expires:z.number().int(), submittedBy:z.string().max(200),
  })).max(6),
});
type ReviewActor = { id:string; name:string };
type Review = (z.infer<typeof reviewAction> | {action:"list"} |
  ({action:"chunk"} & z.infer<typeof chunk>)) & {actor:ReviewActor};

export async function monitorImages() {
  return images.parse(await review({action:"monitor"}));
}

function review(input:Review | {action:"monitor"}) {
  const payload = JSON.stringify(input);
  return new Promise<unknown>((resolve,reject)=>{
    const req=request({
      socketPath:"/run/casting-workloads/control.sock", method:"POST", path:"/review", agent:false,
      headers:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload)},
    },res=>{
      let data="";
      res.on("data",part=>{data+=part; if(data.length>250000)req.destroy(Error("Oversized response"));});
      res.on("error",reject);
      res.on("end",()=>{
        try {
          const result=JSON.parse(data);
          if(res.statusCode===409) throw new WorkloadRefused(z.string().max(120).parse(result.message));
          if(res.statusCode!==200) throw Error("Manager unavailable");
          resolve(result);
        } catch(e){ reject(e); }
      });
    });
    const timer=setTimeout(()=>req.destroy(Error("Import timeout")),input.action==="monitor"?1200:90000);
    req.on("close",()=>clearTimeout(timer)).on("error",reject).end(payload);
  });
}

export function registerReviews(app:FastifyInstance, send=review) {
  app.route({
    method:["GET","PUT","POST"], url:"/api/ops/workloads/images",
    preHandler:requirePermission(req=>["connection","attach","detach","provision"].includes(
      (req.body as {action?:string}|null)?.action??"")?"network.manage":"system.view"), bodyLimit:720000,
    async handler(req,reply){
      const user=req.account;
      if(user?.role!=="ADMINISTRATOR" || user.id==="fleet-relay")
        return reply.forbidden("Sign in with a named property administrator account.");
      reply.header("cache-control","no-store");
      const actor={id:user.id,name:user.username};
      try {
        if(req.method==="GET") return {...reviewList.parse(await send({actor,action:"list"})),patches:patchWindows()};
        if(req.method==="PUT"){
          const part=chunk.safeParse(req.body);
          if(!part.success) return reply.badRequest("Invalid image part.");
          return z.object({offset:z.number().int()}).parse(await send({...part.data,actor,action:"chunk"}));
        }
        const parsed=reviewAction.safeParse(req.body);
        if(!parsed.success) return reply.badRequest("Check the image name, resource limits and network rules.");
        const cmd=parsed.data;
        if(cmd.action==="connection"){
          return z.strictObject({vlan:zone.shape.vlan.nullable(),revision:digest,policy:z.enum(["aligned","review"]).nullable()}).parse(await send({...cmd,actor}));
        }
        const ref="service" in cmd?cmd.service+"/"+cmd.vlan:cmd.action==="retire"?cmd.name:cmd.action==="rescan"?cmd.image:cmd.action==="begin"?cmd.name+"/"+cmd.publisher:cmd.action==="provision"?cmd.parent+"/"+cmd.vlan+"/"+cmd.address:cmd.id;
        const target="images/"+cmd.action+"/"+ref+(cmd.action==="approve"?"/"+cmd.sha256:"");
        req.auditTarget=target;
        await app.users.addAudit({username:user.username,method:"CONTROL",route:req.routeOptions.url!,target,status:202});
        const result=z.object({id:requestId.optional(),sha256:digest.optional(),name:workloadName.optional(),
          passed:z.boolean().optional(),network:z.string().max(64).optional(),image:z.string().max(71).nullish()}).parse(await send({...cmd,actor}));
        req.auditTarget=cmd.action==="rescan"?target:target+"/"+(result.image||result.sha256||result.network||result.id)+(result.passed===undefined?"":result.passed?"/passed":"/blocked");
        return result;
      } catch(e) {
        if(e instanceof WorkloadRefused)return reply.conflict(e.message);
        return reply.serviceUnavailable("Cannot confirm the image operation. Refresh the review queue.");
      }
    }
  });
}

const workload = z.object({
  serviceZone,
  ip: z.string().max(15).optional(), managed: z.boolean().optional(),
  forwards: z.array(forward).max(16).optional(),
  name: workloadName,
  image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  state: z.enum(["approved", "created", "running", "restarting", "exited", "dead", "paused", "blocked"]),
  health: z.enum(["starting", "healthy", "unhealthy", "none"]),
  network: z.string().max(64),
  memory: z.number().int().positive(),
  cpu: z.number().positive(),
  persistent: z.boolean(),
  /** The gateway network chosen in the console. `problem` is null when the container can run on it. */
  vlan: z.number().int().nullable().default(null),
  address: z.string().max(15).nullable().default(null),
  problem: z.enum(["choose", "gone", "changed"]).nullable().default(null),
});
const place = z.object({ vlan: z.number().int().min(1).max(4094), address: z.ipv4().nullable() }).strict();
const template = workload.pick({ serviceZone:true, name:true, image:true, cpu:true, memory:true, persistent:true }).extend({
  blocked:z.boolean().optional(), revision: create.shape.revision, networks: z.array(create.shape.network).max(12),
  bindings: z.array(forward.shape.bind).max(8),
  services: z.array(forward.pick({ target:true, protocol:true }).extend({ label:z.string().max(40) })).max(16),
});
/** The appliance's own reason, in words for staff. */
export class WorkloadRefused extends Error {}
type Task = { action: "create"; spec: z.infer<typeof create> } | { action: "templates" } | { name: string; action: z.infer<typeof operation> }
  | { name: string; network: z.infer<typeof place> };

function workloads(task?: Task) {
  const data = task && "network" in task ? JSON.stringify(task.network) : task?.action === "create" ? JSON.stringify(task.spec) : undefined;
  const schema = task && "action" in task && task.action === "templates" ? z.array(template) : z.array(workload);
  return new Promise<z.infer<typeof schema>>((resolve, reject) => {
    const req = request({
      socketPath: "/run/casting-workloads/control.sock",
      method: task && "network" in task ? "PUT" : !task || task.action === "templates" ? "GET" : "POST",
      headers: data ? { "Content-Length": Buffer.byteLength(data), "Content-Type": "application/json" } : {},
      path: !task ? "/" : "network" in task ? "/" + task.name + "/network" : "name" in task ? "/" + task.name + "/" + task.action : "/" + task.action,
      agent: false,
    }, (res) => {
      let body = "";
      res.on("data", chunk => {
        body += chunk;
        if (body.length > 262144) req.destroy(Error("Oversized reply"));
      });
      res.on("error", reject);
      res.on("end", () => {
        try {
          if (res.statusCode === 409) throw new WorkloadRefused(z.object({ message: z.string().max(200) }).parse(JSON.parse(body)).message);
          if (res.statusCode !== 200) throw Error("Workload unavailable");
          resolve(schema.max(64).parse(JSON.parse(body)));
        } catch (e) { reject(e); }
      });
    });
    const timer = setTimeout(() => req.destroy(Error("Workload timeout")), task ? 90000 : 15000);
    req.on("close", () => clearTimeout(timer)).on("error", reject).end(data);
  });
}

export function registerWorkloads(app: FastifyInstance, dispatch = workloads) {
  const path = "/api/ops/workloads";
  const guard = { preHandler: requirePermission("system.view") };
  app.get(path, guard, async (_, reply) => {
    reply.header("cache-control", "no-store");
    try { return await dispatch(); }
    catch { return reply.serviceUnavailable("Custom containers require an enabled appliance host."); }
  });
  app.get(path + "/templates", guard, async (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR") return reply.forbidden("Property administrator required.");
    reply.header("cache-control", "no-store");
    try { return await dispatch({ action: "templates" }); }
    catch { return reply.serviceUnavailable("Check the appliance template catalog."); }
  });
  app.post(path, { ...guard, bodyLimit: 4096 }, async (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR") return reply.forbidden("Property administrator required.");
    const parsed = create.safeParse(req.body);
    if (!parsed.success) return reply.badRequest("Check the container name, resources and network.");
    const spec = parsed.data;
    await app.users.addAudit({ username:req.account.username, method:"CONTROL", route:path,
      target: spec.name + "/create/" + spec.template + "/" + spec.network, status:202 });
    try { return await dispatch({ action:"create", spec }); }
    catch (e) {
      if (e instanceof WorkloadRefused) return reply.conflict(e.message);
      return reply.serviceUnavailable("Refresh the inventory before retrying creation.");
    }
  });
  app.post(path + "/:name/:action", guard, async (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR") return reply.forbidden("Property administrator required.");
    const parsed = z.object({ name: workloadName, action: operation }).safeParse(req.params);
    if (!parsed.success || req.body !== undefined) return reply.badRequest("Choose a registered container and action.");
    const { name, action } = parsed.data;
    await app.users.addAudit({ username: req.account.username, method: "CONTROL", route: path,
      target: name + "/" + action, status: 202 });
    return run(reply, parsed.data);
  });
  const run = async (reply: FastifyReply, task: Task) => {
    try { return await dispatch(task); }
    catch (e) {
      if (e instanceof WorkloadRefused) return reply.conflict(e.message);
      return reply.serviceUnavailable("Action unconfirmed. Refresh and check the appliance workload journal.");
    }
  };
  app.put(path + "/:name/network", guard, async (req, reply) => {
    if (req.account?.role !== "ADMINISTRATOR") return reply.forbidden("Property administrator required.");
    const name = z.object({ name: workloadName }).safeParse(req.params), network = place.safeParse(req.body);
    if (!name.success || !network.success) return reply.badRequest("Choose a network, and an address such as 10.60.0.5 or none.");
    await app.users.addAudit({ username: req.account.username, method: "CONTROL", route: path,
      target: name.data.name + "/network VLAN " + network.data.vlan, status: 202 });
    return run(reply, { name: name.data.name, network: network.data });
  });
}
