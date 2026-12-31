import { Prisma } from "@prisma/client";
import { z } from "zod";
import { SITE_RIGHTS } from "../permissions.js";
import type { UserRecord } from "../users.js";

// Lives here, not in report.ts: the report loads modules that load this one.
export const hotelId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/);

const names = (length: number) =>
  z
    .array(
      z
        .string()
        .min(1)
        .max(length)
        .refine((v) => v === v.trim() && !v.includes("\0")),
    )
    .max(100)
    .refine((values) => new Set(values).size === values.length);

export const fleetAccess = z.union([
  z.object({ mode: z.literal("all") }).strict(),
  z.object({ mode: z.literal("units"), units: names(64).refine((v) => v.length > 0) }).strict(),
  z
    .object({
      mode: z.literal("limited"),
      brands: names(80),
      regions: names(64),
      groups: names(80).default([]),
      sites: names(63).default([]),
    })
    .strict()
    .refine((v) => v.brands.length + v.regions.length + v.groups.length + v.sites.length > 0),
]);

const unique = <T,>(values: T[]) => new Set(values).size === values.length;
/** Site staff: the hotels they work at, and the rights they hold there (each hotel can narrow them). */
export const siteAccess = z.object({
  hotels: z.array(hotelId).min(1).max(20).refine(unique),
  rights: z.array(z.enum(SITE_RIGHTS)).max(SITE_RIGHTS.length).refine(unique),
}).strict();

// A viewer or site staff role assignment must always carry an explicit choice. A password,
// status or display-name change on its own must never reset hotel access.
export function assignment(
  fleet: boolean,
  role?: UserRecord["role"],
  access?: z.infer<typeof fleetAccess>,
  site?: z.infer<typeof siteAccess>,
) {
  if (!fleet) return access || site || role === "SITE_STAFF" ? null : {};
  if (!role) return access || site ? null : {};
  const none = { fleetUnits: [], fleetGroups: [], fleetSites: [], fleetBrands: [], fleetRegions: [], fleetHotels: [], siteRights: [] };
  if (role === "SITE_STAFF") return site && !access ? { ...none, fleetHotels: site.hotels, siteRights: site.rights } : null;
  if (site || (role === "VIEWER" || role === "IT_TECHNICIAN" ? !access : role !== "ADMINISTRATOR" || access)) return null;
  if (access?.mode === "units") return { ...none, fleetUnits: access.units };
  return access?.mode === "limited"
    ? { ...none, fleetGroups: access.groups, fleetSites: access.sites, fleetBrands: access.brands, fleetRegions: access.regions }
    : none;
}

/** In-memory equivalent of the placement filters for viewers and technicians. */
export function matchesPlacement(
  u: Pick<UserRecord, "fleetUnits" | "fleetGroups" | "fleetSites" | "fleetBrands" | "fleetRegions">,
  h: { id: string; siteGroup: string; brand: string | null; region: string; units?: string[] },
) {
  return (!u.fleetUnits.length || u.fleetUnits.some((v) => h.units?.includes(v))) &&
    (!u.fleetGroups.length || u.fleetGroups.includes(h.siteGroup)) &&
    (!u.fleetSites.length || u.fleetSites.includes(h.id)) &&
    (!u.fleetBrands.length || (h.brand !== null && u.fleetBrands.includes(h.brand))) &&
    (!u.fleetRegions.length || u.fleetRegions.includes(h.region));
}

// Keep the authorization predicate separate from the optional user-selected brand.
// SQL counters, dropdowns, paginated results and direct detail reads use the same grants.
export const branch = {
  region: z.string().min(1).max(64).optional(),
  group: z.string().min(1).max(80).optional(),
  site: z.string().min(1).max(63).optional(),
  unit: z.string().min(1).max(64).optional(),
};
type Branch = { region?: string; group?: string; site?: string; unit?: string };
export function visibility(user: UserRecord, selection: Branch = {}) {
  const groups = user.role === "ADMINISTRATOR" ? [] : user.fleetGroups;
  const staff = user.role === "SITE_STAFF";
  const sites = staff ? user.fleetHotels : user.role === "ADMINISTRATOR" ? [] : user.fleetSites;
  const brands = user.role === "VIEWER" || user.role === "IT_TECHNICIAN" ? user.fleetBrands : [];
  const regions = user.role === "VIEWER" || user.role === "IT_TECHNICIAN" ? user.fleetRegions : [];
  const units = user.role === "ADMINISTRATOR" ? [] : user.fleetUnits;
  const where: Prisma.FleetHotelWhereInput = {};
  const terms: Prisma.Sql[] = [];
  // Other property roles have no hub scope. In particular an empty staff
  // assignment cannot mean global access, even if a handler omits its role guard.
  if (staff ? !sites.length : !["ADMINISTRATOR", "VIEWER", "IT_TECHNICIAN"].includes(user.role)) {
    where.OR = [];
    terms.push(Prisma.sql`FALSE`);
  }
  if (brands.length) {
    where.brand = { in: brands };
    terms.push(Prisma.sql`brand IN (${Prisma.join(brands)})`);
  }
  if (regions.length) {
    where.region = { in: regions };
    terms.push(Prisma.sql`region IN (${Prisma.join(regions)})`);
  }
  if (groups.length) {
    where.siteGroup = { in: groups };
    terms.push(Prisma.sql`"siteGroup" IN (${Prisma.join(groups)})`);
  }
  if (sites.length) {
    where.id = { in: sites };
    terms.push(Prisma.sql`id IN (${Prisma.join(sites)})`);
  }
  if (units.length) {
    where.units = { hasSome: units };
    terms.push(Prisma.sql`units && ARRAY[${Prisma.join(units)}]::text[]`);
  }
  const restricted = terms.length > 0;
  // A branch narrows the permission predicate. It can never replace it.
  const { region, group, site, unit } = selection;
  if (region !== undefined) terms.push(Prisma.sql`region = ${region}`);
  if (group !== undefined) terms.push(Prisma.sql`"siteGroup" = ${group}`);
  if (site !== undefined) terms.push(Prisma.sql`id = ${site}`);
  if (unit !== undefined) terms.push(Prisma.sql`units @> ARRAY[${unit}]::text[]`);
  if (region || group || site || unit) where.AND = [{ region, siteGroup: group, id: site, ...(unit && { units: { has: unit } }) }];
  const sql = (brand?: string | null) => {
    const clauses = [...terms];
    if (brand !== undefined)
      clauses.push(brand === null ? Prisma.sql`brand IS NULL` : Prisma.sql`brand = ${brand}`);
    return clauses.length ? Prisma.sql`WHERE ${Prisma.join(clauses, " AND ")}` : Prisma.empty;
  };
  return { where, sql, restricted };
}
