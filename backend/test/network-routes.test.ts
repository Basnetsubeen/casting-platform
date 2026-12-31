import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerNetworkRoutes } from "../src/network-routes.js";
import { closeNetworkConfigAgents } from "../src/network-config-client.js";
import { buildTestApp as buildBase } from "./helpers.js";

let dir: string;
let socketPath: string;
let server: Server | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ncs-routes-"));
  socketPath = path.join(dir, "network-config.sock");
});

afterEach(async () => {
  await closeNetworkConfigAgents();
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

const buildTestApp = () => buildBase((app) => registerNetworkRoutes(app, socketPath));

describe("network routes auth", () => {
  it("rejects GET /api/network/ports without a token", async () => {
    const { app, tokenFor } = await buildTestApp();
    const res = await app.inject({ method: "GET", url: "/api/network/ports" });
    expect(res.statusCode).toBe(401);
  });

  it("rejects PUT /api/network/ports/:portId without a token", async () => {
    const { app, tokenFor } = await buildTestApp();
    const res = await app.inject({
      method: "PUT",
      url: "/api/network/ports/port1",
      payload: {},
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a role without network.manage", async () => {
    const { app, tokenFor } = await buildTestApp();
    const { token } = await tokenFor("FRONT_DESK");

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(403);
  });

  it("returns 502 when network-config-service isn't listening on the socket", async () => {
    const { app, tokenFor } = await buildTestApp();
    const { token } = await tokenFor("IT_TECHNICIAN");
    // socketPath's parent dir exists (mkdtemp) but nothing is listening on it.

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(502);
  });

  it("allows a valid admin token through to a real network-config-service on the socket", async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ports: [] }));
    });
    await new Promise<void>((resolve) => server!.listen(socketPath, resolve));

    const { app, tokenFor } = await buildTestApp();
    const { token } = await tokenFor("IT_TECHNICIAN");

    const res = await app.inject({
      method: "GET",
      url: "/api/network/ports",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ports: [] });
  });
});
it("requires network.manage for plans and attributes the request to the signed-in operator",async()=>{
 const {app,tokenFor}=await buildTestApp();
 const url="/api/network/gateway";
 expect((await app.inject({url})).statusCode).toBe(401);
 const request=(token:string)=>app.inject({url,method:"POST",headers:{authorization:"Bearer "+token},payload:{action:"apply",actor:"fake"}});
 expect((await request((await tokenFor("FRONT_DESK")).token)).statusCode).toBe(403);
 server=createServer((req,res)=>{let data="";req.on("data",c=>data+=c);req.on("end",()=>res.end(data))});
 await new Promise<void>(r=>server!.listen(socketPath,r));
 const auth=await tokenFor("IT_TECHNICIAN");
 const response=await request(auth.token);
 expect(response.json().actor).toBe(auth.user.username);
 await app.close();
});
it("requires network.manage for every gateway tool",async()=>{
 const {app,tokenFor}=await buildTestApp();
 server=createServer((req,res)=>{let data="";req.on("data",c=>data+=c);req.on("end",()=>res.end(JSON.stringify({path:req.url,method:req.method,sent:data?JSON.parse(data):null})))});
 await new Promise<void>(r=>server!.listen(socketPath,r));
 const [desk,tech]=[(await tokenFor("FRONT_DESK")).token,(await tokenFor("IT_TECHNICIAN")).token];
 const tools=[["GET","tables",undefined,null],["POST","lookup",{name:"example.com",x:1},{name:"example.com"}],["GET","pair",undefined,null],["POST","pair",{action:"switch"},{action:"switch"}],["GET","guest-check",undefined,null],["POST","guest-check",{},{}],["POST","capture",{portId:"port1",seconds:5,command:"x"},{portId:"port1",seconds:5}]] as const;
 for(const [method,path,payload,sent] of tools){
  const call=(token?:string)=>app.inject({method,url:"/api/network/gateway/"+path,payload,headers:token?{authorization:"Bearer "+token}:{}});
  expect((await call()).statusCode).toBe(401);
  expect((await call(desk)).statusCode).toBe(403);
  expect((await call(tech)).json()).toEqual({path:"/"+path,method,sent});
 }
 await app.close();
});
it("requires network.manage to test a connection and passes only the target on",async()=>{
 const {app,tokenFor}=await buildTestApp();
 const url="/api/network/gateway/reach";
 expect((await app.inject({url,method:"POST",payload:{target:"192.0.2.1"}})).statusCode).toBe(401);
 const request=(token:string)=>app.inject({url,method:"POST",headers:{authorization:"Bearer "+token},payload:{target:"192.0.2.1",extra:"x"}});
 expect((await request((await tokenFor("FRONT_DESK")).token)).statusCode).toBe(403);
 server=createServer((req,res)=>{let data="";req.on("data",c=>data+=c);req.on("end",()=>res.end(JSON.stringify({path:req.url,sent:JSON.parse(data)})))});
 await new Promise<void>(r=>server!.listen(socketPath,r));
 expect((await request((await tokenFor("IT_TECHNICIAN")).token)).json()).toEqual({path:"/reach",sent:{target:"192.0.2.1"}});
 await app.close();
});

it("restricts policy scenarios to network managers and forwards only simulation fields", async () => {
  const seen: unknown[] = [];
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push([req.method, req.url, JSON.parse(body)]);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ simulation: { scenario: { preferred: 2 } } }));
  });
  await new Promise<void>((resolve) => server!.listen(socketPath, resolve));
  const { app, tokenFor } = await buildTestApp();
  const url = "/api/network/gateway/routing-preview";
  const profile = { protocol: "bgp", bfd: true };
  const scenario = { protocol: "bgp", prefix: "172.20.0.0/24", failed: [1] };
  const request = (token: string) => app.inject({
    method: "POST", url, headers: { authorization: "Bearer " + token },
    payload: { profile, scenario, action: "apply", actor: "fake" },
  });
  expect((await request((await tokenFor("FRONT_DESK")).token)).statusCode).toBe(403);
  const result = await request((await tokenFor("IT_TECHNICIAN")).token);
  expect(result.statusCode).toBe(200);
  expect(result.json().simulation.scenario.preferred).toBe(2);
  expect(seen).toEqual([["POST", "/routing-preview", { profile, scenario }]]);
});
