-- Scores are intentionally null until the first fresh service report.
ALTER TABLE "FleetHotel"
  ADD COLUMN "healthScore" INTEGER CHECK ("healthScore" BETWEEN 0 AND 100),
  ADD COLUMN "forecastKeys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "flagged" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "healthReport" JSONB,
  ADD COLUMN "healthWindow" JSONB;
