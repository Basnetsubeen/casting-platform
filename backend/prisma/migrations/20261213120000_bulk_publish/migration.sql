ALTER TABLE "FleetTask" ADD COLUMN "batchId" TEXT, ADD COLUMN "prior" JSONB;
CREATE INDEX "FleetTask_batchId_idx" ON "FleetTask" ("batchId");
CREATE TABLE "FleetBatch" (
  "id" TEXT PRIMARY KEY, "title" TEXT NOT NULL, "actor" TEXT NOT NULL, "actorId" TEXT NOT NULL,
  "rollbackOf" TEXT, "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "submitted" TIMESTAMP(3), "plan" JSONB NOT NULL
);
CREATE INDEX "FleetBatch_submitted_idx" ON "FleetBatch" ("submitted");
CREATE TABLE "RoomEdition" (
  "id" TEXT PRIMARY KEY, "channelIds" TEXT[], "landing" JSONB, "tablet" JSONB
);
CREATE TABLE "RoomPublication" (
  "roomId" TEXT PRIMARY KEY REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL,
  "lineupId" TEXT REFERENCES "RoomEdition"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "landingId" TEXT REFERENCES "RoomEdition"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "tabletId" TEXT REFERENCES "RoomEdition"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
