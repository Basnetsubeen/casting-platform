import { Prisma, type FleetRelease, type PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { hotelId } from "./report.js";
import { compare, updateState, version, type UpdateState } from "./update-client.js";

type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
type Client = PrismaClient | Prisma.TransactionClient;
type Rollout = Pick<FleetRelease, "version" | "url" | "state" | "first" | "unitId">;
/** This many hotels that went back stop a release that is already open to all. While it is with the first hotels, one is enough. */
const TOO_MANY = 3, HOUR = 3_600_000;

/** The newest release this hotel should run, or null. `units` is its place, from the top. */
export const releaseFor = <R extends Rollout>(rows: R[], hotel: { id: string; units: string[] }): R | null =>
  rows.filter((r) => r.state !== "stopped" && (r.first.includes(hotel.id) || (r.state === "all" && (!r.unitId || hotel.units.includes(r.unitId)))))
    .sort((a, b) => compare(b.version, a.version))[0] ?? null;

const going = (db: Client) => db.fleetRelease.findMany({ where: { state: { not: "stopped" } } });
/** For the reply to a report. A hotel asks for the details only when this or its own progress changes. */
export const chosenRelease = async (db: Client, hotel: { id: string; units: string[] }) => releaseFor(await going(db), hotel)?.version ?? "none";

type First = { name: string; update: UpdateState | null; received: Date | null; healthScore: number | null };
/** Why a release is still with the first hotels, or null when it can go to everyone. */
export function holding(release: Pick<FleetRelease, "version" | "wait">, first: First[], expected: number, now: number): string | null {
  if (release.wait === null) return "It opens to everyone when you say so.";
  if (first.length < expected) return "One of the first hotels no longer reports.";
  for (const h of first) {
    if (h.update?.version !== release.version || h.update.step !== "done") return `${h.name} has not finished yet.`;
    if (!h.received || now - +h.received > 600_000) return `${h.name} is offline.`;
    if (h.healthScore !== null && h.healthScore < 80) return `${h.name} has a low health score.`;
    const left = release.wait * HOUR - (now - (h.update.at ?? now));
    if (left > 0) return `${h.name} has run it for less than ${release.wait} hours.`;
  }
  return null;
}
const parsed = (value: unknown) => updateState.safeParse(value).data ?? null;
const firstOf = async (db: Client, r: FleetRelease): Promise<First[]> =>
  (await db.fleetHotel.findMany({ where: { id: { in: r.first }, keyHash: { not: null } }, select: { name: true, update: true, received: true, healthScore: true }, orderBy: { name: "asc" } }))
    .map((h) => ({ ...h, update: parsed(h.update) }));

/** Opens releases whose first hotels have run them long enough without trouble. */
export async function openReleases(db: PrismaClient, now = Date.now()) {
  for (const r of await db.fleetRelease.findMany({ where: { state: "first", wait: { not: null } } }))
    if (!holding(r, await firstOf(db, r), r.first.length, now))
      await db.fleetRelease.updateMany({ where: { version: r.version, state: "first" }, data: { state: "all", changedBy: "Automatic", changedAt: new Date(now), reason: null } });
}

const body = z.strictObject({
  version, url: z.url({ protocol: /^https$/, error: "Use an address that starts with https://." }).max(2000), notes: z.string().trim().max(500).default(""),
  unitId: z.string().max(60).nullable(), first: z.array(hotelId).min(1, "Choose at least one hotel to go first.").max(50).refine((v) => new Set(v).size === v.length),
  /** Hours the first hotels run it before everyone gets it. Null waits for a person. */
  wait: z.number().int().min(1).max(336).nullable(),
});

export function registerReleases(app: FastifyInstance, db: PrismaClient, manage: Check, sender: Check) {
  const admin = { preHandler: manage };
  app.get("/api/fleet/releases", admin, async () => {
    const now = Date.now();
    const [rows, all] = await Promise.all([
      db.fleetRelease.findMany(),
      db.fleetHotel.findMany({ where: { keyHash: { not: null } }, select: { id: true, name: true, units: true, received: true, update: true, healthScore: true }, orderBy: { name: "asc" } }),
    ]);
    const hotels = all.map((h) => ({ ...h, update: parsed(h.update) })), by = new Map(hotels.map((h) => [h.id, h]));
    const running: Record<string, number> = {};
    for (const h of hotels) { const v = h.update?.release ?? "unknown"; running[v] = (running[v] ?? 0) + 1; }
    return {
      releases: rows.sort((a, b) => compare(b.version, a.version)).map((r) => {
        const counts: Partial<Record<string, number>> = {};
        for (const h of hotels) {
          const inside = r.first.includes(h.id) || !r.unitId || h.units.includes(r.unitId);
          if (!inside) continue;
          const u = h.update, step = !u ? "unknown" : u.version === r.version && u.step !== "idle" ? u.step : u.release && compare(u.release, r.version) >= 0 ? "done" : "none";
          counts[step] = (counts[step] ?? 0) + 1;
        }
        const first = r.first.flatMap((id) => by.get(id) ?? []);
        return { ...r, counts, first: r.first.map((id) => ({ id, name: by.get(id)?.name ?? id })), holding: r.state === "first" ? holding(r, first, r.first.length, now) : null };
      }),
      running,
      /** Hotels a release can go to first. */
      able: hotels.filter((h) => h.update && h.update.step !== "unsupported" && h.update.step !== "paired").map((h) => h.id),
      // Those that need a person come first, then those on their way.
      hotels: hotels.filter((h) => h.update && h.update.step !== "idle" && h.update.step !== "done").map(({ id, name, received, update }) => ({ id, name, received, ...update! }))
        .sort((a, b) => Number(["returned", "refused", "paired"].includes(b.step)) - Number(["returned", "refused", "paired"].includes(a.step))).slice(0, 200),
    };
  });

  app.post("/api/fleet/releases", admin, async (req, reply) => {
    const sent = body.safeParse(req.body);
    if (!sent.success) return reply.badRequest(sent.error.issues[0]?.message ?? "Check the release.");
    const { first, unitId } = sent.data;
    if (unitId && !(await db.fleetUnit.count({ where: { id: unitId } }))) return reply.notFound("That part of the organisation no longer exists.");
    if ((await db.fleetHotel.count({ where: { id: { in: first }, keyHash: { not: null }, ...(unitId ? { units: { has: unitId } } : {}) } })) !== first.length)
      return reply.badRequest("The first hotels have to be in the part you chose, and report to this hub.");
    const added = await db.fleetRelease.createMany({ data: [{ ...sent.data, state: "first", changedBy: req.account!.username, changedAt: new Date() }], skipDuplicates: true });
    return added.count ? reply.code(201).send({ version: sent.data.version }) : reply.conflict("This release was already added.");
  });

  const act = z.strictObject({ state: z.enum(["first", "all", "stopped"]) });
  app.put("/api/fleet/releases/:version", admin, async (req, reply) => {
    const sent = act.safeParse(req.body), id = (req.params as { version: string }).version;
    if (!sent.success) return reply.badRequest("Choose what to do.");
    const { state } = sent.data;
    // A stopped release goes back to its first hotels. Nobody can open it to all in one step.
    // One that hotels had to undo stays stopped, because they never try the same version twice.
    const from = { all: ["first"], stopped: ["first", "all"], first: ["stopped"] }[state];
    const done = await db.fleetRelease.updateMany({ where: { version: id, state: { in: from }, ...(state === "first" ? { reason: null } : {}) }, data: { state, reason: null, changedBy: req.account!.username, changedAt: new Date() } });
    return done.count ? { state } : reply.conflict("This release changed meanwhile. Reload and try again.");
  });
  app.delete("/api/fleet/releases/:version", admin, async (req, reply) => {
    const done = await db.fleetRelease.deleteMany({ where: { version: (req.params as { version: string }).version, state: "stopped" } });
    return done.count ? reply.code(204).send() : reply.conflict("Stop this release before you remove it.");
  });

  /** A hotel says how far it is, and gets the address of the release it should run. */
  app.post("/api/fleet/report/:id/update", { onRequest: sender }, async (req, reply) => {
    const state = updateState.safeParse(req.body), id = (req.params as { id: string }).id;
    if (!state.success) return reply.badRequest("Invalid update state.");
    return db.$transaction(async (tx) => {
      const hotel = await tx.fleetHotel.findUnique({ where: { id }, select: { units: true } });
      if (!hotel) return reply.notFound();
      await tx.fleetHotel.update({ where: { id }, data: { update: state.data } });
      if (state.data.step === "returned" && state.data.version) await brake(tx, state.data.version);
      const chosen = releaseFor(await going(tx), { id, units: hotel.units });
      return chosen ? { version: chosen.version, url: chosen.url } : { version: null };
    });
  });
}

/** A release that hotels had to undo goes no further. Hotels that only downloaded it drop it again. */
async function brake(tx: Prisma.TransactionClient, id: string) {
  // One at a time, so three hotels that fail together are counted together.
  const [r] = await tx.$queryRaw<{ state: string }[]>`SELECT state FROM "FleetRelease" WHERE version=${id} FOR UPDATE`;
  if (!r || r.state === "stopped") return;
  const [{ n }] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "FleetHotel" WHERE "update"->>'step'='returned' AND "update"->>'version'=${id}`;
  if (r.state === "first" || n >= TOO_MANY)
    await tx.fleetRelease.update({ where: { version: id }, data: { state: "stopped", changedBy: "Automatic", changedAt: new Date(), reason: `${n} ${n === 1 ? "hotel" : "hotels"} did not pass the checks after the update and went back by ${n === 1 ? "itself" : "themselves"}.` } });
}
