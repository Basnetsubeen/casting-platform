import {it,expect,vi} from "vitest";
import {control} from "../src/fleet/control.js";

it("diffs without writing, preserves unrelated policies, and returns a revision-bound rollback",async()=>{
  let updatedAt="rev1";
  const settings = {threats:"block",firewall:[]};
  const writes: unknown[]=[];
  const server = vi.fn(async (url:unknown, init?:RequestInit)=>{
    expect(init?.redirect).toBe("error");
    if(init?.method==="GET")return Response.json({firewallVersion:1,standards:[{unitId:"all",settings,updatedAt}]});
    expect(String(url)).toBe("https://fleet.example/api/fleet/standards/all");
    const body = JSON.parse(String(init?.body));
    expect(body.seen).toBe(updatedAt);
    expect(body.settings.threats).toBe("block");
    settings.firewall = body.settings.firewall;
    writes.push(body);
    updatedAt += "a";
    return Response.json({updatedAt});
  });
  const run=(action:string,input:unknown)=>control("https://fleet.example","qa",action,input,server);
  const desired = {...await run("get","all"),firewall:[{name:"Gate",addresses:["192.0.2.8"],rules:[{zone:"guest",protocol:"any",action:"count"}]}]};
  await run("diff",desired);
  expect(writes).toHaveLength(0);
  const rollback = await run("apply",desired);
  expect(settings.firewall).toHaveLength(1);
  await expect(run("apply",desired)).rejects.toThrow("Revision changed");
  await run("apply",rollback);
  expect(settings.firewall).toEqual([]);
  expect(writes).toHaveLength(2);
  await expect(control("http://fleet.example","qa","get","all",server)).rejects.toThrow("HTTPS");
});
