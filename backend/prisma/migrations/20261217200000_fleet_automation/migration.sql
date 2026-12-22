CREATE TABLE "FleetIncident" (
  id TEXT PRIMARY KEY, "hotelId" TEXT NOT NULL, service TEXT NOT NULL, slot TEXT,
  opened TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason TEXT NOT NULL, score INTEGER NOT NULL, simulated BOOLEAN NOT NULL,
  escalated TIMESTAMP(3), "ackBy" TEXT, "ackAt" TIMESTAMP(3), closed TIMESTAMP(3), "goodAt" TIMESTAMP(3),
  attempts INTEGER NOT NULL DEFAULT 0, attempted TIMESTAMP(3), "taskId" TEXT, status TEXT NOT NULL
);
CREATE UNIQUE INDEX "FleetIncident_slot_key" ON "FleetIncident"(slot);
CREATE INDEX "FleetIncident_closed_escalated_opened_idx" ON "FleetIncident"(closed,escalated,opened);
CREATE INDEX "FleetIncident_hotelId_service_attempted_idx" ON "FleetIncident"("hotelId",service,attempted);
CREATE TABLE "FleetPolicy" (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, settings JSONB NOT NULL, actor TEXT NOT NULL, "actorId" TEXT NOT NULL
);
CREATE TABLE "FleetNotice" (
 id TEXT PRIMARY KEY, "incidentId" TEXT NOT NULL, urgent BOOLEAN NOT NULL,
 state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, due TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "FleetNotice_state_due_idx" ON "FleetNotice"(state,due);
