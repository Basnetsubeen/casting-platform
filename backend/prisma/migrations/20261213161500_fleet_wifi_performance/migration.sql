-- Classify old previews as well as deployed batches so history never has to
-- fetch large out-of-line JSON manifests just to list a page of titles.
ALTER TABLE "FleetBatch" ADD COLUMN "wifi" BOOLEAN NOT NULL DEFAULT false;
UPDATE "FleetBatch" SET "wifi" = true WHERE (plan->'changes') ? 'wifi';
CREATE INDEX "FleetBatch_wifi_submitted_id_idx" ON "FleetBatch" ("wifi", "submitted", "id");

-- Rollback cannot remove any plan referenced by a code or session.
CREATE INDEX "WifiCode_planId_idx" ON "WifiCode" ("planId");
CREATE INDEX "WifiSession_planId_idx" ON "WifiSession" ("planId");
