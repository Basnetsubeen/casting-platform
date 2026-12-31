CREATE TABLE "FleetImprovement" (
  id TEXT PRIMARY KEY, "hotelId" TEXT REFERENCES "FleetHotel"(id) ON UPDATE CASCADE ON DELETE CASCADE,
  revision INTEGER NOT NULL, fingerprint TEXT NOT NULL UNIQUE, profile TEXT NOT NULL, evidence JSONB NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','testing','failed','review','approved','rejected','expired')),
  created TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, lease TEXT, until TIMESTAMP(3), results JSONB,
  "reviewedBy" TEXT, reason TEXT, updated TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "FleetImprovement_state_created_idx" ON "FleetImprovement"(state,created);
CREATE INDEX "FleetImprovement_hotelId_created_idx" ON "FleetImprovement"("hotelId",created);
