import { it, expect, vi } from "vitest";
import { registerServices, registerWorkloads, registerReviews, WorkloadRefused } from "../src/services.js";
import { registerAudit } from "../src/audit.js";
import { buildTestApp, bearer } from "./helpers.js";

it("restricts service changes and records actions before dispatch and their outcome", async () => {
  const send = vi.fn(async () => {
    throw Error("private details");
  });
  const { app, tokenFor } = await buildTestApp((a) => {
    registerAudit(a);
    registerServices(a, send);
  });
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token),
      view = bearer((await tokenFor("VIEWER")).token),
      tech = bearer((await tokenFor("IT_TECHNICIAN")).token);
    const path = "/api/ops/services";
    const post = (url: string, headers = admin, payload?: object) =>
      app.inject({ url: path + url, method: "POST", headers, payload });
    expect((await post("/radius/start", tech)).statusCode).toBe(403);
    expect((await post("/pms/stop", view)).statusCode).toBe(403);
    expect((await post("/db/restart")).statusCode).toBe(400);
    expect((await post("/snmp/exec")).statusCode).toBe(400);
    expect((await post("/snmp/start", admin, { options: ["other"] })).statusCode).toBe(400);
    expect(send).not.toHaveBeenCalled();
    const result = await post("/radius/restart");
    expect(result.statusCode).toBe(503);
    expect(result.body).not.toContain("private details");
    expect(send).toHaveBeenCalledWith("radius", "restart");
    const audit = await app.users.listAudit(20);
    expect(audit.some((e) => e.target === "radius/restart" && e.status === 202)).toBe(true);
    expect(audit.some((e) => e.target === path + "/radius/restart" && e.status === 503)).toBe(true);
    expect((await app.inject({ url: path, headers: view })).json()).toHaveLength(3);
  } finally {
    await app.close();
  }
});

it("restricts custom image actions to audited profile references", async () => {
  const dispatch = vi.fn(async () => []);
  const { app, tokenFor } = await buildTestApp((a) => {
    registerAudit(a);
    registerWorkloads(a, dispatch);
  });
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
    const tech = bearer((await tokenFor("IT_TECHNICIAN")).token);
    const path = "/api/ops/workloads";
    const post = (url: string, headers = admin, payload?: object) =>
      app.inject({ url: path + url, method: "POST", headers, payload });
    expect((await post("/agent/deploy", tech)).statusCode).toBe(403);
    expect((await post("/agent/exec")).statusCode).toBe(400);
    expect((await post("/agent/deploy", admin, { image: "test:latest" })).statusCode).toBe(400);
    expect(dispatch).not.toHaveBeenCalled();
    expect((await post("/agent/deploy")).statusCode).toBe(200);
    expect(dispatch).toHaveBeenCalledWith({ name: "agent", action: "deploy" });
    const spec = { template:"connector", revision:"a".repeat(64), name:"pms-east",
      cpu:.25, memory:128, network:"hotel-net-test", ip:"",
      forwards:[{bind:"127.0.0.1",host:20001,target:8081,protocol:"tcp"}] };
    expect((await post("",tech,spec)).statusCode).toBe(403);
    expect((await app.inject({url:path+"/templates",headers:tech})).statusCode).toBe(403);
    expect((await post("",admin,{...spec,args:["override"]})).statusCode).toBe(400);
    expect((await post("",admin,{...spec,network:"host"})).statusCode).toBe(400);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect((await post("",admin,spec)).statusCode).toBe(200);
    expect(dispatch).toHaveBeenCalledWith({action:"create",spec});
    expect((await app.users.listAudit(20)).some(e=>e.target==="pms-east/create/connector/hotel-net-test")).toBe(true);
    const audit = await app.users.listAudit(20);
    expect(audit.some(e => e.target === "agent/deploy" && e.status === 202)).toBe(true);
    expect(audit.some(e => e.target === path + "/agent/deploy" && e.status === 200)).toBe(true);
  } finally { await app.close(); }
});

it("lets an administrator put a container on a gateway network, and passes on why the appliance refuses", async () => {
  const dispatch = vi.fn(async (): Promise<never[]> => []);
  const { app, tokenFor } = await buildTestApp((a) => { registerAudit(a); registerWorkloads(a, dispatch); });
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token), tech = bearer((await tokenFor("IT_TECHNICIAN")).token);
    const put = (payload: object, headers = admin, name = "agent") => app.inject({ url: "/api/ops/workloads/" + name + "/network", method: "PUT", headers, payload });
    expect((await put({ vlan: 4000, address: null }, tech)).statusCode).toBe(403);
    for (const bad of [{}, { vlan: "4000", address: null }, { vlan: 4095, address: null }, { vlan: 4000, address: "10.0.0.300" }, { vlan: 4000, address: null, image: "x" }])
      expect((await put(bad)).statusCode).toBe(400);
    expect((await put({ vlan: 4000, address: null }, admin, "..%2Fx")).statusCode).toBe(400);
    expect(dispatch).not.toHaveBeenCalled();
    expect((await put({ vlan: 4000, address: "10.60.0.5" })).statusCode).toBe(200);
    expect(dispatch).toHaveBeenCalledWith({ name: "agent", network: { vlan: 4000, address: "10.60.0.5" } });
    dispatch.mockRejectedValueOnce(new WorkloadRefused("Another container has this address"));
    const refused = await put({ vlan: 4000, address: "10.60.0.6" });
    expect([refused.statusCode, refused.json().message]).toEqual([409, "Another container has this address"]);
    dispatch.mockRejectedValueOnce(new Error("private details"));
    const lost = await put({ vlan: 4000, address: null });
    expect(lost.statusCode).toBe(503); expect(lost.body).not.toContain("private");
    expect((await app.users.listAudit(20)).some((e) => e.target === "agent/network VLAN 4000" && e.status === 202)).toBe(true);
  } finally { await app.close(); }
});

it("binds network operations to an authorized named admin, exact VLAN and reviewed peers", async()=>{
  const revision="a".repeat(64);
  const send=vi.fn(async(cmd:{action:string})=>cmd.action==="connection"
    ? {vlan:null,policy:null,revision} : {network:"hotel-net-vlan405"});
  const {app,tokenFor}=await buildTestApp(a=>{registerAudit(a);registerReviews(a,send)});
  try{
    const admin=await tokenFor("ADMINISTRATOR"), tech=await tokenFor("IT_TECHNICIAN");
    const post=(payload:object,token=admin.token)=>app.inject({method:"POST",url:"/api/ops/workloads/images",headers:bearer(token),payload});
    const data={service:"radius",vlan:405,revision};
    const attach={...data,action:"attach",peers:[{via:"port5",source:"10.10.40.15/32",target:1812}]};
    expect((await post(attach,tech.token)).statusCode).toBe(403);
    for(const change of [{service:"backend"},{vlan:0},{peers:[]},{revision:"stale"},{actor:"override"},{network:"host"}])
      expect((await post({...attach,...change})).statusCode).toBe(400);
    expect(send).not.toHaveBeenCalled();
    expect((await post({service:"radius",action:"connection"})).json()).toMatchObject({revision,vlan:null});
    expect((await post(attach)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledWith({...attach,actor:{id:admin.user.id,name:admin.user.username}});
    expect((await post({...data,action:"detach"})).statusCode).toBe(200);
    const audit=await app.users.listAudit(20);
    for(const action of ["attach","detach"])
      expect(audit.some(a=>a.target==="images/"+action+"/radius/405/hotel-net-vlan405"&&a.status===200)).toBe(true);
  }finally{await app.close()}
});

it("uses named administrator identities for imports and keeps archive bytes out of audit", async () => {
  const id = "b".repeat(32);
  const send = vi.fn(async (cmd:{action:string}) => cmd.action==="chunk" ? {offset:3} : {id});
  const { app, tokenFor } = await buildTestApp(a => { registerAudit(a); registerReviews(a, send); });
  try {
    const admin = await tokenFor("ADMINISTRATOR");
    const headers = bearer(admin.token), url="/api/ops/workloads/images";
    const payload = {action:"begin", publisher:"lab",signature:"a".repeat(96), name:"billing", cpu:.5, uid:1000, memory:64, size:3, rules:[], vlan:null};
    const submit = (data:object) => app.inject({url, method:"POST", headers, payload:data});
    const tech = bearer((await tokenFor("IT_TECHNICIAN")).token);
    expect((await app.inject({url,method:"POST",headers:tech,payload})).statusCode).toBe(403);
    for (const extra of [{signature:""}, {publisher:"../key"}, {scan:{passed:true}}, {uid:0}, {actor:{id:"other"}}, {command:"override"}, {size:536870913}])
      expect((await submit({...payload,...extra})).statusCode).toBe(400);
    const rescan = {action:"rescan",image:"sha256:"+"a".repeat(64)};
    expect((await app.inject({url,method:"POST",headers:tech,payload:rescan})).statusCode).toBe(403);
    expect((await submit({...rescan,image:"latest"})).statusCode).toBe(400);
    expect(send).not.toHaveBeenCalled();
    const retire={action:"retire",image:rescan.image,name:"billing"};
    expect((await app.inject({url,method:"POST",headers:tech,payload:retire})).statusCode).toBe(403);
    expect((await submit({...retire,name:"../x"})).statusCode).toBe(400);
    expect((await submit(retire)).statusCode).toBe(200);
    expect((await submit(rescan)).statusCode).toBe(200);
    expect((await submit(payload)).statusCode).toBe(200);
    expect(send).toHaveBeenCalledWith({...payload,actor:{id:admin.user.id,name:admin.user.username}});
    const data = "QUJD";
    expect((await app.inject({url,method:"PUT",headers,payload:{id,offset:0,data}})).statusCode).toBe(200);
    const audit = await app.users.listAudit(20);
    expect(audit.some(a=>a.target==="images/begin/billing/lab/"+id && a.status===200)).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(data);
  } finally { await app.close(); }
});
