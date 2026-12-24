-- Who is told about which hub incidents.
CREATE TABLE "FleetAlertRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "unitId" TEXT NOT NULL,
    "topics" TEXT[],
    "urgentOnly" BOOLEAN NOT NULL,
    "channel" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL,
    "nextAt" TIMESTAMP(3) NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3),
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FleetAlertRule_pkey" PRIMARY KEY ("id")
);
-- One row for each incident a rule has told, or is about to tell, its people about.
CREATE TABLE "FleetAlertSend" (
    "ruleId" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "state" TEXT NOT NULL,

    CONSTRAINT "FleetAlertSend_pkey" PRIMARY KEY ("ruleId", "incidentId")
);
CREATE INDEX "FleetAlertSend_state_idx" ON "FleetAlertSend"("state");
ALTER TABLE "FleetAlertSend" ADD CONSTRAINT "FleetAlertSend_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "FleetAlertRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FleetAlertSend" ADD CONSTRAINT "FleetAlertSend_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "FleetIncident"("id") ON DELETE CASCADE ON UPDATE CASCADE;
