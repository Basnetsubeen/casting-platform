CREATE TABLE "FleetHotel" (
  "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "region" TEXT NOT NULL,
  "keyHash" TEXT, "received" TIMESTAMP(3), "captured" TIMESTAMP(3),
  "rooms" INTEGER NOT NULL DEFAULT 0, "inactive" INTEGER NOT NULL DEFAULT 0,
  "tablets" INTEGER NOT NULL DEFAULT 0, "overdue" INTEGER NOT NULL DEFAULT 0,
  "devices" INTEGER NOT NULL DEFAULT 0, "faults" INTEGER NOT NULL DEFAULT 0,
  "unknown" INTEGER NOT NULL DEFAULT 0, "requests" INTEGER NOT NULL DEFAULT 0,
  "managerDown" BOOLEAN NOT NULL DEFAULT false, "issues" BOOLEAN NOT NULL DEFAULT false,
  "inventory" JSONB
);
CREATE INDEX "FleetHotel_received_idx" ON "FleetHotel" ("received");
CREATE INDEX "FleetHotel_region_name_id_idx" ON "FleetHotel" ("region","name","id");
