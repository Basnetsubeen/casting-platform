import { Prisma } from "@prisma/client";
import { z } from "zod";
import type { UserRecord } from "../users.js";

const names = (length: number) => z.array(z.string().min(1).max(length)
  .refine(v => v === v.trim() && !v.includes("\0"))).max(100)
  .refine(values => new Set(values).size === values.length);

export const fleetAccess = z.union([
  z.object({ mode: z.literal("all") }).strict(),
  z.object({ mode: z.literal("limited"), brands: names(80), regions: names(64) }).strict()
    .refine(v => v.brands.length + v.regions.length > 0),
]);

// A viewer role assignment must always carry an explicit choice. A password,
// status or display-name change on its own must never reset hotel access.
export function assignment(fleet: boolean, role?: UserRecord["role"], access?: z.infer<typeof fleetAccess>) {
  if (!fleet || !role) return access ? null : {};
  if ((role === "VIEWER" || role === "IT_TECHNICIAN") ? !access : role !== "ADMINISTRATOR" || access) return null;
  return access?.mode === "limited"
    ? { fleetBrands: access.brands, fleetRegions: access.regions }
    : { fleetBrands: [], fleetRegions: [] };
}

// Keep the authorization predicate separate from the optional user-selected brand.
// SQL counters, dropdowns, paginated results and direct detail reads use the same grants.
export function visibility(user: UserRecord) {
  const brands = (user.role === "VIEWER" || user.role === "IT_TECHNICIAN") ? user.fleetBrands : [];
  const regions = (user.role === "VIEWER" || user.role === "IT_TECHNICIAN") ? user.fleetRegions : [];
  const where: Prisma.FleetHotelWhereInput = {};
  const terms: Prisma.Sql[] = [];
  if (brands.length) {
    where.brand = { in: brands };
    terms.push(Prisma.sql`brand IN (${Prisma.join(brands)})`);
  }
  if (regions.length) {
    where.region = { in: regions };
    terms.push(Prisma.sql`region IN (${Prisma.join(regions)})`);
  }
  const sql = (brand?: string | null) => {
    const clauses = [...terms];
    if (brand !== undefined) clauses.push(brand === null ? Prisma.sql`brand IS NULL` : Prisma.sql`brand = ${brand}`);
    return clauses.length ? Prisma.sql`WHERE ${Prisma.join(clauses, " AND ")}` : Prisma.empty;
  };
  return { where, sql, restricted: terms.length > 0 };
}
