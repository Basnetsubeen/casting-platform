CREATE TABLE "FleetTask" (
 "id" TEXT PRIMARY KEY, "hotelId" TEXT NOT NULL, "actorId" TEXT NOT NULL, "actor" TEXT NOT NULL,
 "kind" TEXT NOT NULL, "target" TEXT NOT NULL, "payload" JSONB NOT NULL, "slot" TEXT, "state" TEXT NOT NULL,
 "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "expires" TIMESTAMP(3) NOT NULL,
 "claimed" TIMESTAMP(3), "finished" TIMESTAMP(3), "outcome" TEXT
);
CREATE UNIQUE INDEX "FleetTask_slot_key" ON "FleetTask" ("slot");
CREATE INDEX "FleetTask_hotelId_created_idx" ON "FleetTask" ("hotelId","created");
