import {createHash} from "node:crypto";
import type {FastifyInstance,FastifyRequest} from "fastify";
import {requirePermission} from "../auth.js";
import {clientAddress} from "../shield.js";
import {publicOrigin,type Provider,type FetchFn} from "../oidc.js";

const login="/api/auth/login", start="/api/auth/sso/:provider/start";
const guarded=new Set([login,start,"/api/auth/refresh","/api/auth/sso/callback","/api/auth/mfa","/api/auth/mfa/challenge"]);
const limits={perSource:30,perMinute:600,parallel:32};
const action="fleet_signin";
type Config={siteKey:string;secret:string;hostname:string};
export function turnstileConfig(env:NodeJS.ProcessEnv):Config|undefined {
  const siteKey=env.FLEET_TURNSTILE_SITE_KEY?.trim(),secret=env.FLEET_TURNSTILE_SECRET_KEY?.trim();
  if(!siteKey&&!secret)return;
  if(!siteKey||!secret||siteKey===secret)throw Error("Fleet requires separate Turnstile site and secret keys");
  return {siteKey,secret,hostname:new URL(publicOrigin(env.FLEET_PUBLIC_URL)).hostname};
}

export function registerSignInProtection(app:FastifyInstance,options:{
  providers:Provider[];origin:string;challenge?:Config;request?:FetchFn;clock?:()=>number
}){
  const {providers,origin,challenge,request=fetch,clock=Date.now}=options;
  const counters={limited:0,verified:0,denied:0,unavailable:0};
  // Multiple staff behind the same hotel NAT refresh periodically. Preserve the
  // password and MFA budget independently of normal session renewals.
  let from=clock(),total=0,renewals=0;
  const bySource=new Map<string,number>();
  const active=new Set<FastifyRequest>();
  const spent=new Map<string,number>();
  // Limit the parsed request body without changing hotel telemetry upload limits.
  app.addHook("onRoute",route=>{
    if(guarded.has(route.url))route.bodyLimit=Math.min(route.bodyLimit??16384,16384);
  });
  // Runs before password hashing, token exchange or any requests to Cloudflare.
  app.addHook("onRequest",async(req,reply)=>{
    const path=req.routeOptions.url;
    if(!path||!guarded.has(path))return;
    const now=clock(),ip=clientAddress(req);
    if(now-from>=60000){from=now;total=0;renewals=0;bySource.clear();}
    const renewing=path==="/api/auth/refresh";
    const source=(renewing?"renew/":"login/")+(ip??"unknown");
    const used=bySource.get(source)??0;
    if(used>=(renewing?120:limits.perSource)||(renewing?renewals:total)>=limits.perMinute||active.size>=limits.parallel){
      counters.limited++;
      return reply.header("retry-after","60").code(429).send({message:"Sign-in is busy. Try again in a minute."});
    }
    if(renewing)renewals++;else total++;
    if(ip)bySource.set(source,used+1);
    active.add(req);
    const release=()=>{active.delete(req);};
    reply.raw.once("close",release);
    reply.raw.once("finish",release);
    reply.header("cache-control","no-store");
    if(challenge&&path===start&&req.method!=="POST")return reply.forbidden("Start sign-in from Fleet.");
  });
  app.addHook("preValidation",async(req,reply)=>{
    if(!challenge||![login,start].includes(req.routeOptions.url??""))return;
    const token=req.headers["x-fleet-challenge"];
    const deny=()=>{counters.denied++;return reply.forbidden("Complete a new security check to continue.");};
    if(typeof token!=="string"||!token.trim()||token.length>2048)return deny();
    const now=clock(),key=createHash("sha256").update(token).digest("hex");
    for(const [digest,expiry] of spent){
      if(expiry>now)break;
      spent.delete(digest);
    }
    if(spent.has(key))return deny();
    // Reserve before the async call to reject simultaneous use on this replica.
    spent.set(key,now+300000);
    const body=new URLSearchParams({secret:challenge.secret,response:token});
    const ip=clientAddress(req);
    if(ip)body.set("remoteip",ip);
    try{
      const response=await request("https://challenges.cloudflare.com/turnstile/v0/siteverify",{
        method:"POST",body,signal:AbortSignal.timeout(5000),redirect:"error"
      });
      if(!response.ok)throw Error("Siteverify unavailable");
      const result=await response.json() as {success?:boolean;hostname?:string;action?:string};
      if(result.success!==true||result.hostname!==challenge.hostname||result.action!==action)return deny();
      counters.verified++;
    }catch{
      counters.unavailable++;
      return reply.code(503).send({message:"Security check unavailable. Please retry shortly."});
    }
  });
  app.get("/api/fleet/sign-in",{preHandler:requirePermission("users.manage")},async(req,reply)=>{
    if(req.account?.role!=="ADMINISTRATOR")return reply.forbidden();
    reply.header("cache-control","no-store");
    return {origin,callback:origin?origin+"/casting-api/api/auth/sso/callback":null,
      configured:providers.map(({id,label})=>({id,label})),turnstile:!!challenge,limits,counters:{...counters}};
  });
}
