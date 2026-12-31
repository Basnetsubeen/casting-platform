import { describe, expect, it } from "vitest";
import { registerSignInProtection, turnstileConfig } from "../src/fleet/sign-in-protection.js";
import { registerSsoRoutes } from "../src/sso-routes.js";
import { providersFromEnv, type FetchFn } from "../src/oidc.js";
import { bearer, buildTestApp } from "./helpers.js";

const origin="https://hub.example";
const config={ FLEET_PUBLIC_URL:origin,FLEET_TURNSTILE_SITE_KEY:"public",FLEET_TURNSTILE_SECRET_KEY:"private" };
const providers=providersFromEnv({FLEET_OIDC_GOOGLE_CLIENT_ID:"client",FLEET_OIDC_GOOGLE_CLIENT_SECRET:"secret",FLEET_OIDC_GOOGLE_DOMAINS:"hotel.example"});
const verified={success:true,hostname:"hub.example",action:"fleet_signin"};
const path="/api/auth/login", start="/api/auth/sso/google/start", status="/api/fleet/sign-in";
const submit=(token:string,url=path)=>({method:"POST" as const,url,headers:{"x-fleet-challenge":token},remoteAddress:"192.0.2.4"});

async function fixture(request:FetchFn,clock?:()=>number){
  const challenge=turnstileConfig(config);
  return buildTestApp(app=>{
    registerSignInProtection(app,{providers,origin,challenge,request,clock});
    app.post(path,async()=>({checked:true}));
    app.post("/api/auth/refresh",async()=>({renewed:true}));
    registerSsoRoutes(app,{providers,publicUrl:origin,siteKey:challenge?.siteKey,mfaKey:Buffer.alloc(32),
      fetchFn:async()=>Response.json({issuer:"https://g.test",authorization_endpoint:"https://g.test/auth",
        token_endpoint:"https://g.test/token",jwks_uri:"https://g.test/keys"})});
  });
}

describe("Fleet sign-in boundary",()=>{
  it("requires an origin and both keys when enabled",()=>{
    expect(turnstileConfig({})).toBeUndefined();
    for(const k of Object.keys(config))expect(()=>turnstileConfig({...config,[k]:""})).toThrow();
  });

  it("gates passwords and SSO starts on a fresh challenge and keeps secrets private",async()=>{
    const calls:string[]=[];
    const {app,tokenFor}=await fixture(async(url,init)=>{
      expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
      const form=new URLSearchParams(String(init?.body));
      expect(form.get("secret")).toBe("private");
      expect(form.get("remoteip")).toBe("192.0.2.4");
      const token=form.get("response")!;
      calls.push(token);
      if(token==="down")throw Error("unavailable");
      return Response.json({...verified,...(token==="host"?{hostname:"other.example"}:
        token==="action"?{action:"other"}:token==="denied"?{success:false}:{})});
    });
    expect((await app.inject("/api/auth/sso")).json()).toEqual({siteKey:"public",providers:[{id:"google",label:"Google"}]});
    expect((await app.inject(start)).statusCode).toBe(404);
    for(const t of ["","a".repeat(2049),"denied","action","host"])
      expect((await app.inject(submit(t))).statusCode).toBe(403);
    expect((await app.inject(submit("down"))).statusCode).toBe(503);
    expect((await app.inject(submit("fresh"))).json()).toEqual({checked:true});
    expect((await app.inject(submit("fresh",start))).statusCode).toBe(403);
    expect((await app.inject(submit("",start))).statusCode).toBe(403);
    const response=await app.inject(submit("another",start));
    expect(response.json().url).toMatch(/^https:\/\/g.test\/auth\?/);
    expect(response.headers["set-cookie"]).toContain("HttpOnly");
    expect(calls).toEqual(["denied","action","host","down","fresh","another"]);
    expect((await app.inject(status)).statusCode).toBe(401);
    const get=async(role:"ADMINISTRATOR"|"SITE_STAFF")=>app.inject({url:status,headers:bearer((await tokenFor(role)).token)});
    expect((await get("SITE_STAFF")).statusCode).toBe(403);
    const report=await get("ADMINISTRATOR");
    expect(report.body).not.toMatch(/private|secret|fresh/);
    expect(report.json().counters).toEqual({limited:0,denied:7,unavailable:1,verified:2});
  });

  it("limits before verification, isolates sources, and releases capacity",async()=>{
    let now=0;
    const {app}=await fixture(async()=>Response.json(verified),()=>now);
    for(let i=0;i<30;i++)expect((await app.inject(submit(String(i)))).statusCode).toBe(200);
    expect((await app.inject(submit("next",start))).statusCode).toBe(429);
    expect((await app.inject({...submit("other"),remoteAddress:"192.0.2.5"})).statusCode).toBe(200);
    now=60000;
    expect((await app.inject(submit("next"))).statusCode).toBe(200);
  });

  it("reserves sign-in capacity for staff sharing a network with active browsers",async()=>{
    const {app}=await fixture(async()=>Response.json(verified),()=>0);
    const refresh=()=>app.inject(submit("","/api/auth/refresh"));
    for(let i=0;i<120;i++)expect((await refresh()).statusCode).toBe(200);
    expect((await refresh()).statusCode).toBe(429);
    expect((await app.inject(submit("new-staff"))).statusCode).toBe(200);
  });

  it("caps aggregate attempts even when source attribution is unavailable",async()=>{
    const {app}=await fixture(async()=>Response.json(verified));
    for(let i=0;i<600;i++){
      const response=await app.inject({method:"POST",url:path});
      expect(response.statusCode).toBe(403);
    }
    expect((await app.inject(submit("next"))).statusCode).toBe(429);
    expect((await app.inject("/api/auth/sso")).statusCode).toBe(200);
  });

  it("rejects oversized sign-in bodies before contacting Cloudflare",async()=>{
    let contacted=false;
    const {app}=await fixture(async()=>{contacted=true;return Response.json(verified);});
    expect((await app.inject({...submit("new"),payload:{username:"a".repeat(17000)}})).statusCode).toBe(413);
    expect(contacted).toBe(false);
  });

  it("reserves tokens in flight and caps concurrent work across sources",async()=>{
    const gate=Promise.withResolvers<void>(),ready=Promise.withResolvers<void>();
    let count=0;
    const {app}=await fixture(async()=>{
      if(++count===32)ready.resolve();
      await gate.promise;
      return Response.json(verified);
    });
    const send=async(i:number)=>app.inject({...submit(String(i)),remoteAddress:"192.0.2."+i});
    const inFlight=Array.from({length:32},(_,i)=>send(i+1));
    await ready.promise;
    try{expect((await send(33)).statusCode).toBe(429);}finally{gate.resolve();}
    expect((await Promise.all(inFlight)).every(r=>r.statusCode===200)).toBe(true);
    expect((await send(33)).statusCode).toBe(200);
    expect((await Promise.all([send(34),send(34)])).map(r=>r.statusCode).sort()).toEqual([200,403]);
  });
});
