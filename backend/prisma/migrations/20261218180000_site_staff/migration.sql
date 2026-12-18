-- Hub site staff: accounts limited to named hotels, with rights each hotel allows.
ALTER TYPE "Role" ADD VALUE 'SITE_STAFF';
ALTER TABLE "User"
  ADD COLUMN "fleetHotels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "siteRights" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "FleetHotel" ADD COLUMN "staffRights" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
