import { idOf as site } from "../params.js";
import { createHash, randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { hotelId } from "./access.js";
import { record } from "./automation.js";
import { reportingService } from "./guest-policy.js";
import { clearHealth } from "./health.js";
import { expire } from "./task-expiry.js";
import { setActor } from "./transfer.js";
import type { DeviceTrust } from "./transport.js";

const mac = z.string().trim().toLowerCase().transform(v => v.replaceAll("-", ":"))
  .pipe(z.string().regex(/^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$/).refine(v => v !== "00:00:00:00:00:00"));
const claim = z.object({ mac, keyHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const command = z.union([z.object({ mac, replace: z.boolean().default(false) }).strict(), z.object({ cancel:z.literal(true) }).strict()]);
const digest = (code:string) => createHash("sha256").update("gateway-claim:"+code).digest("hex");

/** Gives a hotel a new reporting key, or none. What the old one said no longer counts, and nothing meant for it is sent. */
export async function changeKey(tx:Prisma.TransactionClient, id:string, keyHash:string|null, actor:string) {
  await setActor(tx, actor);
  const updated = await tx.fleetHotel.updateMany({
    where: { id },
    data: { keyHash, received: null, ...clearHealth, healthReport: Prisma.DbNull },
  });
  await tx.$executeRaw`UPDATE "GuestDelivery" SET state='cancelled',updated=now() AT TIME ZONE 'UTC' WHERE "hotelId"=${id} AND state='pending'`;
  const interrupted=await tx.fleetIncident.updateMany({
    where:{hotelId:id,service:reportingService,closed:null},
    data:{closed:new Date(),slot:null,status:"Enrollment changed"},
  });
  if(interrupted.count) await record(tx,"Enrollment changed",id+" · "+reportingService,200,actor);
  await expire(tx, id, true);
  return updated;
}

// Take the same hotel row lock for issuance, activation, transfers and key rotation.
async function waiting(tx:Prisma.TransactionClient, id:string, replace=false) {
  const [row] = await tx.$queryRaw<{accessRevision:number}[]>`
    SELECT "accessRevision" FROM "FleetHotel" WHERE id=${id} AND (received IS NULL OR ${replace})
      AND "keyHash" IS NOT NULL AND "supportHeldAt" IS NULL FOR UPDATE`;
  return row;
}

export function registerEnrollment(app:FastifyInstance, db:PrismaClient,
  manage:{preHandler:(req:FastifyRequest,reply:FastifyReply)=>Promise<unknown>}, trust?:DeviceTrust) {
  const path = "/api/fleet/hotels/:id/enrollment";
  app.get(path,manage,async req => {
    const row = await db.gatewayEnrollment.findUnique({
      where:{hotelId:site(req)},select:{mac:true,expires:true,claimed:true,revision:true,issuedBy:true,replace:true,
        hotel:{select:{accessRevision:true,received:true}}}
    });
    if (!row) return {state:"unassigned"};
    const {hotel,revision,...info}=row;
    const state = row.claimed ? "claimed" : hotel.accessRevision!==revision || (hotel.received && !row.replace) ? "invalidated"
      : +row.expires<=Date.now() ? "expired" : "pending";
    return {state,...info};
  });
  app.post(path, manage, async (req, reply) => {
    const id = site(req), parsed = command.safeParse(req.body);
    if (!hotelId.safeParse(id).success || !parsed.success)
      return reply.badRequest("Enter the unicast MAC address printed for port 1.");
    const input=parsed.data, issuedBy=req.account!.username;
    try {
      const result = await db.$transaction(async tx => {
        if ("cancel" in input) {
          const removed = await tx.gatewayEnrollment.deleteMany({where:{hotelId:id,claimed:null}});
          return removed.count ? {state:"unassigned"} : null;
        }
        const row = await waiting(tx,id,input.replace);
        if (!row) return null;
        const code=randomBytes(24).toString("hex"), expires=new Date(Date.now()+15*60_000);
        await tx.gatewayEnrollment.deleteMany({where:{mac:input.mac,claimed:null,expires:{lte:new Date()}}});
        const data={mac:input.mac,codeHash:digest(code),revision:row.accessRevision,expires,issuedBy,claimed:null,replace:input.replace};
        await tx.gatewayEnrollment.upsert({where:{hotelId:id},create:{hotelId:id,...data},update:data});
        return {state:"pending",code,mac:input.mac,expires,issuedBy,replace:input.replace};
      });
      if (!result) return reply.conflict("Only an unclaimed installation awaiting its first report can be paired. Check the hotel and key status.");
      req.auditTarget = path.replace(":id",id) + ("cancel" in input ? "/cancel" : "/issue");
      return result;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code==="P2002")
        return reply.conflict("That port is registered to another hotel. Check the assignment before moving hardware.");
      throw e;
    }
  });

  // The appliance generates and stores its own long-lived reporter key. No
  // credentials in URLs, log fields, return values or downloadable scripts.
  app.post("/api/fleet/report/:id/claim",{bodyLimit:1024},async (req,reply)=>{
    const id=site(req);
    const code=/^Bearer ([0-9a-f]{48})$/.exec(req.headers.authorization ?? "")?.[1];
    const input=claim.safeParse(req.body);
    if (!code || !hotelId.safeParse(id).success || !input.success || (trust && !trust.accepts(req.raw,id)))
      return reply.unauthorized();
    const {mac,keyHash}=input.data;
    const codeHash=digest(code);
    // Reject unknown proofs before taking any locks. Recheck under the lock.
    const ticket=await db.gatewayEnrollment.findFirst({where:{hotelId:id,mac,codeHash}});
    if (!ticket) return reply.unauthorized();
    const activated = await db.$transaction(async tx=>{
      const row=await waiting(tx,id,ticket.replace);
      if (!row) return false;
      const now=new Date();
      const changed=await tx.gatewayEnrollment.updateMany({
        where:{hotelId:id,mac,codeHash,revision:row.accessRevision,claimed:null,expires:{gt:now}},
        data:{claimed:now,codeHash:null}
      });
      if (!changed.count) return false;
      await changeKey(tx,id,keyHash,"Gateway enrollment");
      await tx.auditEvent.create({data:{username:"Gateway enrollment",method:"POST",route:"/api/fleet/report/:id/claim",
        target:(ticket.replace?"Gateway replaced · ":"Gateway activated · ")+id+" · "+mac,status:200}});
      return true;
    });
    return activated ? {id,mac,claimed:true} : reply.unauthorized();
  });
}
