-- Keep the fleet summary independent of per-hotel history and inventory size.
ALTER TABLE "FleetHotel"
  ADD COLUMN "serviceChecks" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "healthSimulated" BOOLEAN NOT NULL DEFAULT false;
UPDATE "FleetHotel" h SET
  "serviceChecks" = ARRAY(SELECT (s->>'id') || ':' || (s->>'state')
    FROM jsonb_array_elements(h."healthReport"->'services') s),
  "healthSimulated" = coalesce("healthReport"->>'simulated' = 'true', false)
WHERE "healthScore" IS NOT NULL;
