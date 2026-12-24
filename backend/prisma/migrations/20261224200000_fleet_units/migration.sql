CREATE TYPE "FleetUnitKind" AS ENUM ('REGION', 'CLIENT', 'BRAND', 'GROUP');
CREATE TABLE "FleetUnit" (
    "id" TEXT NOT NULL,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "kind" "FleetUnitKind" NOT NULL,
    CONSTRAINT "FleetUnit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FleetUnit_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "FleetUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "FleetUnit_parentId_idx" ON "FleetUnit"("parentId");
CREATE UNIQUE INDEX "FleetUnit_place_key" ON "FleetUnit"(coalesce("parentId", ''), "kind", "name");

ALTER TABLE "FleetHotel" ADD COLUMN "unitId" TEXT,
    ADD COLUMN "units" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD CONSTRAINT "FleetHotel_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "FleetUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "FleetHotel_unitId_idx" ON "FleetHotel"("unitId");
CREATE INDEX "FleetHotel_units_idx" ON "FleetHotel" USING GIN ("units");
ALTER TABLE "User" ADD COLUMN "fleetUnits" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Existing hotels keep their place: region, then organisation unless it was never set, then brand.
CREATE TEMP TABLE place ON COMMIT DROP AS
SELECT id, region, "siteGroup" AS client, brand, 'r' || md5(region) AS r,
  CASE WHEN "siteGroup" <> 'Generic' THEN 'c' || md5(region || chr(31) || "siteGroup") END AS c,
  CASE WHEN brand IS NOT NULL THEN 'b' || md5(region || chr(31) || "siteGroup" || chr(31) || brand) END AS b
FROM "FleetHotel";
INSERT INTO "FleetUnit" (id, "parentId", name, kind) SELECT DISTINCT r, NULL, region, 'REGION'::"FleetUnitKind" FROM place;
INSERT INTO "FleetUnit" (id, "parentId", name, kind) SELECT DISTINCT c, r, client, 'CLIENT'::"FleetUnitKind" FROM place WHERE c IS NOT NULL;
INSERT INTO "FleetUnit" (id, "parentId", name, kind) SELECT DISTINCT b, coalesce(c, r), brand, 'BRAND'::"FleetUnitKind" FROM place WHERE b IS NOT NULL;
UPDATE "FleetHotel" h SET "unitId" = coalesce(p.b, p.c, p.r), units = array_remove(ARRAY[p.r, p.c, p.b], NULL) FROM place p WHERE p.id = h.id;
