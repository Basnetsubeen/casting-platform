-- Existing viewers retain their current access. Each populated dimension narrows it.
ALTER TABLE "User"
  ADD COLUMN "fleetBrands" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "fleetRegions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "FleetHotel_region_brand_idx" ON "FleetHotel"("region","brand");
