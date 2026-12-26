import { createHash } from "node:crypto";
import { Prisma, type FleetHotel } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PrismaUserStore, type UserRecord } from "../users.js";
import { matchesPlacement } from "./access.js";
import { authority, consent } from "./authority.js";

type Tx = Prisma.TransactionClient;
type Place = Pick<FleetHotel, "units" | "region" | "brand" | "siteGroup" | "unitId">;
type Hotel = Place & Pick<FleetHotel, "id" | "name" | "accessRevision">;
export class Refused extends Error {
  constructor(readonly code: 400 | 404 | 409, message: string) { super(message); }
}
export const reviewField = z.union([z.literal("preview"), z.string().regex(/^[a-f0-9]{64}$/)]).optional();
export const protectTransfers = () => !!(process.env.FLEET_RECOVERY_ADMIN_ID || process.env.FLEET_REVIEWER_ID ||
  (process.env.FLEET_TRANSFER_REVIEW && process.env.FLEET_TRANSFER_REVIEW !== "0"));

export const setActor = (tx: Tx, actor: string) =>
  tx.$executeRaw`SELECT set_config('aurora.actor', ${actor}, true)`;

// No credential material in the plan. Review the actual assignments, including
// dormant accounts which could be re-enabled after the move.
async function people(app: FastifyInstance, tx: Tx) {
  const rows = app.users instanceof PrismaUserStore
    ? await tx.user.findMany({
        where: { role: { in: ["VIEWER", "IT_TECHNICIAN", "SITE_STAFF"] } },
        select: { id: true, username: true, role: true, active: true, fleetUnits: true, fleetGroups: true,
          fleetSites: true, fleetRegions: true, fleetBrands: true, fleetHotels: true },
      })
    : await app.users.list();
  return rows.filter((u) => ["VIEWER", "IT_TECHNICIAN", "SITE_STAFF"].includes(u.role))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export async function checkTransfer(
  app: FastifyInstance, tx: Tx, actor: UserRecord,
  plan: {
    review?: string;
    proposal: unknown;
    target: string;
    selection: { hotels: string[] } | { units: string[] };
    destination: (h: Hotel) => Place;
  },
) {
  const { review, selection } = plan;
  const guarded = protectTransfers();
  if (!review && guarded) throw new Refused(409, "Preview access changes before submitting this transfer.");
  const filter = "hotels" in selection ? Prisma.sql`id IN (${Prisma.join(selection.hotels)})`
    : Prisma.sql`"unitId" IN (${Prisma.join(selection.units)})`;
  const rows = await tx.$queryRaw<Hotel[]>`SELECT id, name, units, region, brand, "siteGroup", "unitId", "accessRevision"
    FROM "FleetHotel" WHERE ${filter} ORDER BY id FOR UPDATE`;
  if ("hotels" in selection && rows.length !== selection.hotels.length)
    throw new Refused(409, "The hotel selection changed. Refresh the organisation.");
  const changes = rows.flatMap((h) => {
    const to = plan.destination(h);
    if (h.unitId === to.unitId && h.region === to.region && h.brand === to.brand &&
        h.siteGroup === to.siteGroup && JSON.stringify(h.units) === JSON.stringify(to.units)) return [];
    return [{ from: h, to: { ...to, id: h.id } }];
  });
  const grants = changes.length ? await tx.supportPeer.findMany({
    where: { hotelId: { in: changes.map(({ from }) => from.id) }, engineer: { not: null },
      revoked: false, expires: { gt: new Date() } },
    select: { serial: true, hotelId: true, port: true }, orderBy: { serial: "asc" },
  }) : [];
  const accounts = [];
  const digest = createHash("sha256").update(JSON.stringify([guarded, plan.proposal, rows, changes, grants]));
  for (const user of changes.length ? await people(app, tx) : []) {
    let gain = 0, lose = 0, retained = 0;
    const direct = user.role === "SITE_STAFF" ? user.fleetHotels : user.fleetSites;
    for (const { from, to } of changes) {
      if (user.role === "SITE_STAFF") {
        if (direct.includes(from.id)) retained++;
        continue;
      }
      const before = matchesPlacement(user, from), after = matchesPlacement(user, to);
      if (before !== after) after ? gain++ : lose++;
      else if (after && direct.includes(from.id)) retained++;
    }
    if (!gain && !lose && !retained) continue;
    const entry = { username: user.username, role: user.role, active: user.active, gain, lose, retained };
    accounts.push(entry);
    digest.update(JSON.stringify([user.id, entry, user.fleetUnits, user.fleetGroups, user.fleetSites,
      user.fleetRegions, user.fleetBrands, user.fleetHotels]));
  }
  const fingerprint = digest.digest("hex");
  const requireApproval = guarded && changes.length > 0;
  if (review === "preview") return {
    fingerprint, affected: changes.length, grants: grants.length, accounts,
    mode: requireApproval ? authority(actor) : "single",
  };
  if (review && review !== fingerprint)
    throw new Refused(409, "The transfer or access has changed. Preview it again.");
  if (requireApproval) {
    const decision = await consent(app, tx, actor, plan.target, "transfer", fingerprint, "placement-v1",
      fingerprint.slice(0, 16) + " · " + changes.length + " hotels, " + grants.length + " support grants ending");
    if (decision === "denied") throw new Refused(409,
      "A designated reviewer must approve this exact transfer within five minutes before the designated administrator applies it.");
    if (decision === "reviewed") return { reviewed: true };
  }
  await tx.$executeRaw`SELECT set_config('aurora.transfer_id', ${fingerprint.slice(0, 16)}, true)`;
  await setActor(tx, actor.username);
  return null;
}
