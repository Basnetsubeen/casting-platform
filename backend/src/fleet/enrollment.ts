import { createHash, randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { hotelId } from "./access.js";
import { expire } from "./tasks.js";
import type { DeviceTrust } from "./transport.js";

const mac = z.string().trim().toLowerCase().transform(v => v.replaceAll("-", ":"))
  .pipe(z.string().regex(/^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$/).refine(v => v !== "00:00:00:00:00:00"));
const claim = z.object({ mac, keyHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const command = z.union([z.object({ mac }).strict(), z.object({ cancel:z.literal(true) }).strict()]);
const digest = (code:string) => createHash("sha256").update("gateway-claim:"+code).digest("hex");
const site = (req:FastifyRequest) => (req.params as {id:string}).id;

// Take the same hotel row lock for issuance, activation, transfers and key rotation.
async function waiting(tx:Prisma.TransactionClient, id:string) {
  const [row] = await tx.$queryRaw<{accessRevision:number}[]>`
    SELECT "accessRevision" FROM "FleetHotel" WHERE id=${id} AND received IS NULL
      AND "keyHash" IS NOT NULL AND "supportHeldAt" IS NULL FOR UPDATE`;
  return row;
}

export function registerEnrollment(app:FastifyInstance, db:PrismaClient,
  manage:{preHandler:(req:FastifyRequest,reply:FastifyReply)=>Promise<unknown>}, trust?:DeviceTrust) {
  const path = "/api/fleet/hotels/:id/enrollment";
  app.get(path,manage,async req => {
    const row = await db.gatewayEnrollment.findUnique({
      where:{hotelId:site(req)},select:{mac:true,expires:true,claimed:true,revision:true,issuedBy:true,
        hotel:{select:{accessRevision:true,received:true}}}
    });
    if (!row) return {state:"unassigned"};
    const {hotel,revision,...info}=row;
    const state = row.claimed ? "claimed" : hotel.accessRevision!==revision || hotel.received ? "invalidated"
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
        const row = await waiting(tx,id);
        if (!row) return null;
        const code=randomBytes(24).toString("hex"), expires=new Date(Date.now()+15*60_000);
        await tx.gatewayEnrollment.deleteMany({where:{mac:input.mac,claimed:null,expires:{lte:new Date()}}});
        const data={mac:input.mac,codeHash:digest(code),revision:row.accessRevision,expires,issuedBy,claimed:null};
        await tx.gatewayEnrollment.upsert({where:{hotelId:id},create:{hotelId:id,...data},update:data});
        return {state:"pending",code,mac:input.mac,expires,issuedBy};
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
    if (!await db.gatewayEnrollment.count({where:{hotelId:id,mac,codeHash}})) return reply.unauthorized();
    const activated = await db.$transaction(async tx=>{
      const row=await waiting(tx,id);
      if (!row) return false;
      const now=new Date();
      const changed=await tx.gatewayEnrollment.updateMany({
        where:{hotelId:id,mac,codeHash,revision:row.accessRevision,claimed:null,expires:{gt:now}},
        data:{claimed:now,codeHash:null}
      });
      if (!changed.count) return false;
      await tx.fleetHotel.update({where:{id},data:{keyHash}});
      await expire(tx,id,true);
      await tx.auditEvent.create({data:{username:"Gateway enrollment",method:"POST",route:"/api/fleet/report/:id/claim",
        target:"Gateway activated · "+id+" · "+mac,status:200}});
      return true;
    });
    return activated ? {id,mac,claimed:true} : reply.unauthorized();
  });
}
