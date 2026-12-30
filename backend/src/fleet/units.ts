import {ruleKeys} from "./equipment.js";
import { checkTransfer, Refused, reviewField } from "./transfer.js";
import { randomUUID } from "node:crypto";
import type { FleetUnit, Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { hotelId } from "./access.js";

type Tx = Prisma.TransactionClient;
type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
const MAX_DEPTH = 8, MAX_UNITS = 5000;
const kind = z.enum(["REGION", "CLIENT", "BRAND", "GROUP"]);
const name = z.string().max(200).transform((v) => v.normalize("NFC").trim().replace(/\s+/g, " ")).pipe(z.string().min(1).max(64).regex(/^[^\x00-\x1f]+$/));
export const unitId = z.string().min(1).max(64);

export const lockOrganisation = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(813382561)`;

/** One change to the organisation at a time, so two moves can never make a loop. */
export const locked = <T>(db: PrismaClient, work: (tx: Tx, units: Map<string, FleetUnit>) => Promise<T>) =>
  db.$transaction(async (tx) => {
    await lockOrganisation(tx);
    return work(tx, new Map((await tx.fleetUnit.findMany()).map((u) => [u.id, u])));
  }, { timeout: 30_000 });

/** From the top of the organisation down to this unit. */
function chain(units: Map<string, FleetUnit>, id: string) {
  const found: FleetUnit[] = [];
  for (let u = units.get(id); u && found.length <= MAX_DEPTH; u = u.parentId ? units.get(u.parentId) : undefined) found.unshift(u);
  return found;
}
/** What a hotel stores about its place. Other pages and older account limits read the three names. */
export function placement(units: Map<string, FleetUnit>, id: string) {
  const path = chain(units, id), nearest = (k: FleetUnit["kind"]) => path.filter((u) => u.kind === k).at(-1)?.name;
  return { unitId: id, units: path.map((u) => u.id), region: nearest("REGION") ?? "Unassigned", siteGroup: nearest("CLIENT") ?? "Generic", brand: nearest("BRAND") ?? null };
}
const inside = (units: Map<string, FleetUnit>, id: string) => [...units.keys()].filter((u) => chain(units, u).some((p) => p.id === id));

/** Finds the units named by the older text placement, and adds the missing ones. */
export async function findPlace(tx: Tx, units: Map<string, FleetUnit>, at: { region: string; siteGroup?: string; brand?: string | null }) {
  const add = async (parentId: string | null, k: FleetUnit["kind"], label: string) => {
    const made = await tx.fleetUnit.create({ data: { id: randomUUID(), parentId, kind: k, name: label } });
    units.set(made.id, made);
    return made;
  };
  const all = () => [...units.values()], child = (p: FleetUnit, k: FleetUnit["kind"], label: string) => all().find((u) => u.parentId === p.id && u.kind === k && u.name === label);
  const regions = all().filter((u) => u.kind === "REGION" && u.name === at.region);
  let here = regions.find((u) => !u.parentId) ?? regions[0] ?? await add(null, "REGION", at.region);
  if (at.siteGroup && at.siteGroup !== "Generic") here = child(here, "CLIENT", at.siteGroup) ?? await add(here.id, "CLIENT", at.siteGroup);
  if (at.brand) here = child(here, "BRAND", at.brand) ?? await add(here.id, "BRAND", at.brand);
  return placement(units, here.id);
}

export function registerUnits(app: FastifyInstance, db: PrismaClient, manage: Check) {
  const root = "/api/fleet/hotels/portfolio/", write = { preHandler: manage };
  const tidy = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try { return await work(); } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return e.code === 404 ? reply.notFound(e.message) : e.code === 409 ? reply.conflict(e.message) : reply.badRequest(e.message);
    }
  };
  /** The name is free, and nothing ends up deeper than the limit. */
  function fits(units: Map<string, FleetUnit>, u: Pick<FleetUnit, "id" | "parentId" | "kind" | "name">) {
    if (u.parentId && !units.has(u.parentId)) throw new Refused(400, "Choose where it belongs.");
    const same = (a: string) => a.toLocaleLowerCase("en");
    if ([...units.values()].some((o) => o.id !== u.id && o.parentId === u.parentId && o.kind === u.kind && same(o.name) === same(u.name))) throw new Refused(409, "That name is already used here.");
    const above = u.parentId ? chain(units, u.parentId) : [];
    if (above.some((p) => p.id === u.id)) throw new Refused(400, "It can’t be moved inside itself.");
    const own = units.has(u.id) ? Math.max(...inside(units, u.id).map((v) => chain(units, v).length)) - chain(units, u.id).length + 1 : 1;
    if (above.length + own > MAX_DEPTH) throw new Refused(400, `The organisation can be ${MAX_DEPTH} levels deep.`);
  }

  app.post(root + "units", write, async (req, reply) => {
    const body = z.strictObject({ name, kind, parentId: unitId.nullable() }).safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter a name of up to 64 characters and choose a type.");
    return tidy(reply, () => locked(db, async (tx, units) => {
      if (units.size >= MAX_UNITS) throw new Refused(409, "The organisation is full.");
      const unit = { id: randomUUID(), ...body.data };
      fits(units, unit);
      return reply.code(201).send(await tx.fleetUnit.create({ data: unit }));
    }));
  });
  app.post(root + "units/:id", write, async (req, reply) => {
    const body = z.strictObject({ name: name.optional(), kind: kind.optional(), parentId: unitId.nullable().optional(), review: reviewField }).refine(({ review, ...fields }) => Object.keys(fields).length > 0).safeParse(req.body);
    if (!body.success) return reply.badRequest("Enter a name of up to 64 characters and choose a type.");
    return tidy(reply, () => locked(db, async (tx, units) => {
      const old = units.get((req.params as { id: string }).id);
      if (!old) throw new Refused(404, "That part of the organisation no longer exists.");
      const { review, ...data } = body.data;
      const next = { ...old, ...data };
      fits(units, next);
      units.set(old.id, next);
      const affected = inside(units, old.id);
      const places = new Map(affected.map((id) => [id, placement(units, id)]));
      const pending = await checkTransfer(app, tx, req.account!, {
        review, target: old.id, proposal: ["edit", old, chain(units, old.id)],
        selection: { units: affected }, destination: (h) => places.get(h.unitId!)!,
      });
      if (pending) return pending;
      await tx.fleetUnit.update({ where: { id: old.id }, data });
      for (const id of affected) await tx.fleetHotel.updateMany({ where: { unitId: id }, data: places.get(id)! });
      return next;
    }));
  });
  app.post(root + "units/:id/delete", write, async (req, reply) => tidy(reply, () => locked(db, async (tx, units) => {
    const { id } = req.params as { id: string };
    if (!units.has(id)) throw new Refused(404, "That part of the organisation no longer exists.");
    if ([...units.values()].some((u) => u.parentId === id) || await tx.fleetHotel.count({ where: { unitId: id } })) throw new Refused(409, "Move everything out of it first.");
    const people = (await app.users.list()).filter((u) => u.fleetUnits.includes(id)).length;
    if (people) throw new Refused(409, `${people} ${people === 1 ? "account is" : "accounts are"} limited to it. Change ${people === 1 ? "that account" : "those accounts"} first.`);
    if (await tx.fleetDevicePolicy.count({ where:{scope:id,enabled:true} }))
      throw new Refused(409, "Retire the device policy before removing the unit.");
    if (await tx.fleetAlertRule.count({ where: { unitId: id } }))
      throw new Refused(409, "Move or delete this group’s alert rules first, including disabled rules.");
    const equipment={id:{in:ruleKeys(id)}};
    if(await tx.fleetPolicy.count({where:{...equipment,settings:{path:["enabled"],equals:true}}}))
      throw new Refused(409,"Retire equipment policies before removing the unit.");
    if (await tx.fleetStandard.count({ where: { unitId: id } }))
      throw new Refused(409, "Clear this group’s standards before removing it.");
    await tx.fleetPolicy.deleteMany({where:equipment});
    await tx.fleetDevicePolicy.deleteMany({where:{scope:id}});

    await tx.fleetUnit.delete({ where: { id } });
    return { id };
  })));
  app.post(root + "move", write, async (req, reply) => {
    const body = z.strictObject({ hotels: z.array(hotelId).min(1).max(500).refine((ids) => new Set(ids).size === ids.length), unitId, review: reviewField }).safeParse(req.body);
    if (!body.success) return reply.badRequest("Choose up to 500 hotels and where they belong.");
    return tidy(reply, () => locked(db, async (tx, units) => {
      if (!units.has(body.data.unitId)) throw new Refused(400, "Choose where the hotels belong.");
      const { hotels, unitId: target, review } = body.data;
      const data = placement(units, target);
      const pending = await checkTransfer(app, tx, req.account!, {
        review, target, proposal: ["move", chain(units, target)],
        selection: { hotels }, destination: () => data,
      });
      if (pending) return pending;
      return { moved: (await tx.fleetHotel.updateMany({ where: { id: { in: hotels } }, data })).count };
    }));
  });
}
