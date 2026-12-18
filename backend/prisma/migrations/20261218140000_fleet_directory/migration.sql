ALTER TABLE "FleetHotel" ADD COLUMN "siteGroup" TEXT NOT NULL DEFAULT 'Generic',
    ADD COLUMN "directory" JSONB;
CREATE INDEX "FleetHotel_region_siteGroup_brand_id_idx" ON "FleetHotel"(region,"siteGroup",brand,id);
ALTER TABLE "User" ADD COLUMN "fleetGroups" TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN "fleetSites" TEXT[] NOT NULL DEFAULT '{}';
