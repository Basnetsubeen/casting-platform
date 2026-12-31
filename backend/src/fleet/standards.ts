import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { firewall } from "./firewall.js";
import { fairUseBody } from "../wifi-schema.js";

type Check = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
/** The whole organisation, above every part of it. */
export const EVERYONE = "all";
const siteName = z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, "Enter website names such as example.com");
const id = z.string().regex(/^[a-z0-9-]{1,40}$/);
const blocked = z.object({ apps: z.array(id).max(200), sites: z.array(siteName).max(500), files: z.array(id).max(50), categories: z.array(id).max(100).default([]) });
/** Busy hours have no plan names: every hotel has its own plans. Times are each hotel's own clock. */
const busy = fairUseBody.shape.busy.element.transform(({ planIds: _, ...w }) => w);
/** Not strict: a hotel that is older than its hub skips what it doesn't know. */
export const standardSettings = z.object({
  firewall,
  busy: z.array(z.preprocess((w) => ({ planIds: [], ...(w as object) }), busy)).max(80),
  threats: z.enum(["off", "watch", "block"]), guests: blocked, hotel: blocked,
  countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(250).default([]),
  safeSearch: z.object({ search: z.boolean(), youtube: z.enum(["off", "moderate", "strict"]) }).default({ search: false, youtube: "off" }),
});
export type StandardSettings = z.infer<typeof standardSettings>;
const nothing = () => ({ apps: [], sites: [], files: [], categories: [] });
export const EMPTY: StandardSettings = { busy: [], threats: "off", guests: nothing(), hotel: nothing(), countries: [], safeSearch: { search: false, youtube: "off" } };

const RANK = { off: 0, watch: 1, block: 2 }, FIELDS = ["apps", "sites", "files", "categories"] as const, YOUTUBE = ["off", "moderate", "strict"] as const;
/** Everything that applies, from the top of the organisation down. Rules only add up, so no level can weaken the one above. */
export function combine(levels: StandardSettings[]): StandardSettings {
  const part = (key: "guests" | "hotel") => Object.fromEntries(FIELDS.map((f) => [f, [...new Set(levels.flatMap((l) => l[key][f] ?? []))].sort()])) as StandardSettings["guests"];
  const groups = levels.flatMap(l => l.firewall ?? []);
  return {
    ...(groups.length ? { firewall: groups } : {}),
    busy: [...new Map(levels.flatMap((l) => l.busy).map((w) => [JSON.stringify([w.days, w.from, w.to, w.percent]), w])).values()],
    threats: levels.reduce((most, l) => (RANK[l.threats] > RANK[most] ? l.threats : most), "off" as StandardSettings["threats"]),
    guests: part("guests"), hotel: part("hotel"),
    countries: [...new Set(levels.flatMap((l) => l.countries ?? []))].sort(),
    safeSearch: { search: levels.some((l) => l.safeSearch?.search), youtube: YOUTUBE[Math.max(0, ...levels.map((l) => YOUTUBE.indexOf(l.safeSearch?.youtube ?? "off")))] },
  };
}
const canonical = (s: StandardSettings) => JSON.stringify([s.busy.map((w) => [w.days, w.from, w.to, w.percent]), s.threats, ...[s.guests, s.hotel].map((b) => FIELDS.map((f) => b[f])), s.countries, s.safeSearch.search, s.safeSearch.youtube, ...(s.firewall?.length ? [s.firewall.map(g => [g.name, g.addresses, g.rules.map(r => [r.zone, r.protocol, r.port, r.action])])] : [])]);
const NONE = canonical(EMPTY);
/** Short, so a hotel can compare it on every report. */
export const fingerprint = (s: StandardSettings) => { const text = canonical(s); return text === NONE ? "none" : createHash("sha256").update(text).digest("hex").slice(0, 16); };

const read = (rows: { unitId: string; settings: Prisma.JsonValue }[], units: string[]) => {
  const by = new Map(rows.map((r) => [r.unitId, r.settings as unknown as StandardSettings]));
  return combine([EVERYONE, ...units].flatMap((u) => by.get(u) ?? []));
};
/** What one hotel should apply. `units` is its place, from the top. */
export const standardFor = async (db: Prisma.TransactionClient, units: string[]) =>
  read(await db.fleetStandard.findMany({ where: { unitId: { in: [EVERYONE, ...units] } }, select: { unitId: true, settings: true } }), units);

type State = "following" | "stale" | "waiting" | "problem" | "unsupported";
/** A prior acknowledgement cannot establish the state of an offline site. */
export function policyState(want:string, has:string | undefined, problem:string | undefined, received:Date | null, now=Date.now()): State | null {
  if (want === "none" && (!has || has === "none") && !problem) return null;
  if (!received) return "waiting";
  if (now - received.getTime() > 180_000 || received.getTime() > now + 10_000) return "stale";
  if (has === undefined) return "unsupported";
  if (problem) return "problem";
  return has === want ? "following" : "waiting";
}
export function registerStandards(app: FastifyInstance, db: PrismaClient, manage: Check, sender: Check) {
  const admin = { preHandler: manage };
  app.get("/api/fleet/standards", admin, async () => {
    const [rows, hotels] = await Promise.all([
      db.fleetStandard.findMany(),
      db.fleetHotel.findMany({ where: { keyHash: { not: null } }, select: { id: true, name: true, unitId: true, units: true, standard: true, received: true }, orderBy: { name: "asc" } }),
    ]);
    // Hotels in one place inherit the same, so each place is worked out once.
    const wanted = new Map<string | null, string>(), counts: Record<string, Partial<Record<State, number>>> = {}, others: object[] = [];
    let behind = 0;
    for (const h of hotels) {
      let want = wanted.get(h.unitId);
      if (want === undefined) wanted.set(h.unitId, (want = fingerprint(read(rows, h.units))));
      const [has, problem] = h.standard?.split("!") ?? [];
      const state = policyState(want, has, problem, h.received);
      if (!state) continue;
      const count = (counts[h.unitId ?? EVERYONE] ??= {});
      count[state] = (count[state] ?? 0) + 1;
      if (state !== "following" && ++behind <= 200) others.push({ id: h.id, name: h.name, unitId: h.unitId, state, received: h.received, ...(problem ? { problem } : {}) });
    }
    return { firewallVersion: 1, standards: rows, counts, behind, hotels: others };
  });

  app.put("/api/fleet/standards/:unit", admin, async (req, reply) => {
    const unitId = (req.params as { unit: string }).unit, body = z.strictObject({ settings: standardSettings, seen: z.string().nullable() }).safeParse(req.body);
    if (!body.success) return reply.badRequest(body.error.issues[0]?.message ?? "Check the settings.");
    const { settings, seen } = body.data;
    if ((settings.firewall?.length ?? 0) > 12) return reply.badRequest("Use at most 12 address groups per level.");
    if (settings.firewall && new Set(settings.firewall.map(g => g.name.toLowerCase())).size !== settings.firewall.length)
      return reply.badRequest("Address group names must be unique within this level.");
    if (settings.busy.length > 10) return reply.badRequest("Use at most 10 busy times.");
    return db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(813382561)`; // the same turn as changes to the organisation
      if (unitId !== EVERYONE && !(await tx.fleetUnit.count({ where: { id: unitId } }))) return reply.notFound("That part of the organisation no longer exists.");
      const old = await tx.fleetStandard.findUnique({ where: { unitId } });
      if ((old?.updatedAt.toISOString() ?? null) !== seen) return reply.conflict("Someone else changed this standard. Reload and try again.");
      const prior = (old?.settings as StandardSettings | undefined)?.firewall;
      if (prior?.length && !settings.firewall) return reply.conflict("Refresh the editor before changing a firewall standard.");
      if (JSON.stringify(prior ?? []) !== JSON.stringify(settings.firewall ?? [])) {
        await tx.auditEvent.create({ data: { username: req.account!.username, method: "PUT",
          route: "/api/fleet/standards/:unit/firewall", target: unitId + " " + fingerprint(settings), status: 200 } });
      }
      if (fingerprint(settings) === "none") { if (old) await tx.fleetStandard.delete({ where: { unitId } }); return { unitId, updatedAt: null }; }
      const data = { settings: settings as unknown as Prisma.InputJsonValue, updatedBy: req.account!.username,
        updatedAt: new Date(Math.max(Date.now(), (old?.updatedAt.getTime() ?? 0) + 1)) };
      const { updatedAt } = await tx.fleetStandard.upsert({ where: { unitId }, create: { unitId, ...data }, update: data });
      return { unitId, updatedAt };
    });
  });

  /** A hotel asks for the whole set only when the fingerprint in its report's reply is new. */
  app.post("/api/fleet/report/:id/standards", { onRequest: sender }, async (req, reply) => {
    const hotel = await db.fleetHotel.findUnique({ where: { id: (req.params as { id: string }).id }, select: { units: true } });
    if (!hotel) return reply.notFound();
    const settings = await standardFor(db, hotel.units);
    // Older clients ignore unknown fields and would otherwise acknowledge an unenforced policy.
    if (settings.firewall?.length && req.headers["x-firewall-version"] !== "1")
      return reply.conflict("Update the site controller for firewall policies.");
    return { hash: fingerprint(settings), settings };
  });
}
