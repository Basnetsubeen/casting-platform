import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { credentialVersion, requireSignedIn, type SessionJwtPayload } from "../auth.js";
import { clientAddress } from "../shield.js";
import { toPublicUser, type UserRecord, type UserPatch } from "../users.js";
import { factorVersion, protectedAccount } from "./authority.js";

const cookie = "__Host-aurora-fleet";
const lifetime = 12 * 3600;
const digest = (s:string) => createHash("sha256").update(s).digest("hex");
const binding = (u:UserRecord) => digest(JSON.stringify([
  u.id, credentialVersion(u), u.role, u.mfaSecret, protectedAccount(u.id) && factorVersion(u.id)
]));
const valid = (u:UserRecord) => u.active && (u.mfaSecret || protectedAccount(u.id))
  && (!u.lockedUntil || u.lockedUntil.getTime() <= Date.now());
type Refresh = {purpose:"renew"; sub:string; sid:string; jti:string};

declare module "fastify" {
  interface FastifyInstance { staffSessions?: ReturnType<typeof registerSessions> }
  interface FastifyRequest { staffSessionId?: string }
}

function setCookie(reply:FastifyReply, value:string, seconds:number) {
  reply.header("cache-control","no-store").header("set-cookie",
    cookie+"="+value+"; Path=/; Max-Age="+seconds+"; Secure; HttpOnly; SameSite=Strict");
}

export function registerSessions(app:FastifyInstance, db:PrismaClient, origin:string) {
  const table = db.fleetSession;
  const sameOrigin = (req:FastifyRequest) => {
    const from=req.headers.origin;
    return !!from && (origin ? from===origin : /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(from));
  };
  function credentials(user:UserRecord, sid:string, expires:Date) {
    const seconds=Math.max(1,Math.floor((+expires-Date.now())/1000));
    const token=app.jwt.sign({sub:user.id,sid,username:user.username,role:user.role,mfa:true,
      version:credentialVersion(user), ...(protectedAccount(user.id)&&{factor:factorVersion(user.id)})} satisfies SessionJwtPayload,
      {expiresIn:Math.min(300,seconds)});
    const refresh=app.jwt.sign({sub:user.id,sid,jti:randomUUID(),purpose:"renew"} satisfies Refresh,{expiresIn:seconds});
    return {token,refresh,seconds};
  }

  // Only a signed refresh proof can trigger replay containment. Never log the proof.
  function proof(req:FastifyRequest) {
    const raw=req.headers.cookie?.split(";").map(v=>v.trim()).find(v=>v.startsWith(cookie+"="))?.slice(cookie.length+1);
    if(!raw)return;
    try {
      const p=app.jwt.verify<Refresh>(raw);
      if(p.purpose==="renew" && p.sid && p.sub && p.jti)return {...p,hash:digest(raw)};
    } catch { return; }
  }
  async function active(id:string|undefined,user:UserRecord) {
    if(!id || !valid(user))return false;
    return !!await table.findFirst({where:{id,userId:user.id,binding:binding(user),revoked:null,
      expires:{gt:new Date()}},select:{id:true}});
  }

  // Consume the MFA step and create the session atomically across Fleet replicas.
  async function issue(req:FastifyRequest,reply:FastifyReply,user:UserRecord,patch:UserPatch) {
    const id=randomUUID(), now=new Date(), expires=new Date(+now+lifetime*1000);
    const previous=proof(req);
    const result=await db.$transaction(async tx=>{
      const used=await tx.user.updateMany({where:{id:user.id,active:true,passwordHash:user.passwordHash,
        privilegeRevision:user.privilegeRevision??0, mfaSecret:user.mfaSecret, mfaLastStep:user.mfaLastStep,
        mfaRecovery:{equals:user.mfaRecovery}, passkeys:{equals:user.passkeys},
        OR:[{lockedUntil:null},{lockedUntil:{lte:now}}]},
        data:{...patch,lastLoginAt:now,failedLogins:0,lockedUntil:null}});
      if(!used.count)return null;
      const fresh=await tx.user.findUniqueOrThrow({where:{id:user.id}}) as unknown as UserRecord;
      const pair=credentials(fresh,id,expires);
      if(previous)await tx.fleetSession.updateMany({where:{id:previous.sid,userId:previous.sub,revoked:null},data:{revoked:now}});
      await tx.fleetSession.create({data:{id,userId:fresh.id,lastSeen:now,expires,binding:binding(fresh),
        address:clientAddress(req),agent:(req.headers["user-agent"]||"Unknown browser").slice(0,240),
        refreshHash:digest(pair.refresh)}});
      return {pair,user:fresh};
    });
    if(!result)return null;
    setCookie(reply,result.pair.refresh,result.pair.seconds);
    return {token:result.pair.token,user:toPublicUser(result.user)};
  }

  app.addHook("onRequest",async(req,reply)=>{
    const path=req.routeOptions.url;
    if(path==="/api/auth/mfa" || path==="/api/auth/refresh" || path==="/api/auth/logout"){
      reply.header("cache-control","no-store");
      if(!sameOrigin(req) || (path!=="/api/auth/mfa" && req.headers["x-fleet-session"]!=="1"))
        return reply.forbidden("Use the Fleet console on its configured origin.");
    }
  });
  app.post("/api/auth/refresh",async(req,reply)=>{
    const p=proof(req);
    if(!p)return reply.unauthorized("Sign in again.");
    const expected=req.headers["x-fleet-id"];
    if(expected && expected!==p.sid)return reply.unauthorized("The browser session changed.");
    const row=await table.findUnique({where:{id:p.sid},include:{user:true}});
    const user=row?.user as unknown as UserRecord;
    if(!row || p.sub!==row.userId || row.revoked || +row.expires<=Date.now() || !valid(user) || binding(user)!==row.binding)
      return reply.unauthorized("Sign in again.");
    const pair=credentials(user,p.sid,row.expires);
    const rotated=await table.updateMany({where:{id:p.sid,refreshHash:p.hash,revoked:null,expires:{gt:new Date()}},
      data:{refreshHash:digest(pair.refresh),lastSeen:new Date()}});
    if(!rotated.count){
      await table.updateMany({where:{id:p.sid,revoked:null},data:{revoked:new Date()}});
      req.account=user;
      req.auditTarget="Refresh replay / "+p.sid;
      return reply.unauthorized("Sign in again.");
    }
    setCookie(reply,pair.refresh,pair.seconds);
    return {token:pair.token,user:toPublicUser(user)};
  });
  app.post("/api/auth/logout",async(req,reply)=>{
    let p:Pick<Refresh,"sid"|"sub">|undefined=proof(req);
    // Even if the browser discarded its cookie, invalidate its remaining access token.
    if(!p && req.headers.authorization){
      await requireSignedIn(req,reply);
      if(reply.sent)return;
      if(!req.staffSessionId || !req.account)return reply.unauthorized();
      p={sid:req.staffSessionId,sub:req.account.id};
    }
    if(p && req.headers["x-fleet-id"]!==p.sid)return reply.conflict("The browser session changed.");
    if(p){
      await table.updateMany({where:{id:p.sid,userId:p.sub,revoked:null},data:{revoked:new Date()}});
      req.account=await app.users.findById(p.sub)??undefined;
      req.auditTarget="Sign out / "+p.sid;
    }
    setCookie(reply,"",0);
    return reply.code(204).send();
  });
  const guard={preHandler:requireSignedIn};
  app.get("/api/fleet/sessions",guard,async(req,reply)=>{
    reply.header("cache-control","no-store");
    const me=req.account!, admin=me.role==="ADMINISTRATOR";
    const query=req.query as {q?:string;cursor?:string};
    const q=String(query.q??"").trim().slice(0,80);
    const rows=await table.findMany({where:{revoked:null,expires:{gt:new Date()},
      ...(!admin&&{userId:me.id}),user:{active:true,...(q&&{username:{contains:q,mode:"insensitive" as const}})},
      ...(query.cursor&&{id:{gt:String(query.cursor)}})},orderBy:{id:"asc"},take:51,include:{user:true}});
    const sessions=rows.slice(0,50).flatMap(row=>{
      const u=row.user as unknown as UserRecord;
      if(!valid(u)||binding(u)!==row.binding)return [];
      return [{id:row.id,username:u.username,role:u.role,current:req.staffSessionId===row.id,
        created:row.created,lastSeen:row.lastSeen,expires:row.expires,address:row.address,agent:row.agent}];
    });
    return {sessions,next:rows.length>50?rows[49].id:null};
  });
  app.delete("/api/fleet/sessions/:sid",guard,async(req,reply)=>{
    const {sid}=req.params as {sid:string};
    const me=req.account!;
    const row=await table.findFirst({where:{id:sid,...(me.role!=="ADMINISTRATOR"&&{userId:me.id})},
      select:{user:{select:{username:true}}}});
    if(!row)return reply.notFound();
    await table.updateMany({where:{id:sid,revoked:null},data:{revoked:new Date()}});
    req.auditTarget="End session / "+row.user.username+" / "+sid;
    if(proof(req)?.sid===sid)setCookie(reply,"",0);
    return {ended:true};
  });
  const sweep=setInterval(()=>void table.deleteMany({where:{expires:{lt:new Date(Date.now()-86400000)}}})
    .catch(()=>app.log.warn("Fleet session cleanup failed")),3600000);
  sweep.unref();
  app.addHook("onClose",async()=>{clearInterval(sweep);});
  const sessions={active,issue};
  app.decorate("staffSessions",sessions);
  return sessions;
}
