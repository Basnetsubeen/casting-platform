-- "When this happens, do that", and what each one did.
CREATE TABLE "Automation" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "on" BOOLEAN NOT NULL,
    "trial" BOOLEAN NOT NULL,
    "when" JSONB NOT NULL,
    "actions" JSONB NOT NULL,
    "cooldown" INTEGER NOT NULL,
    "perHour" INTEGER NOT NULL,
    "since" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT NOT NULL,
    CONSTRAINT "Automation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Automation_name_key" ON "Automation"("name");
CREATE TABLE "AutomationRun" (
    "id" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "state" TEXT NOT NULL,
    "results" JSONB NOT NULL,
    CONSTRAINT "AutomationRun_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AutomationRun_automationId_eventId_key" ON "AutomationRun"("automationId", "eventId");
CREATE INDEX "AutomationRun_at_idx" ON "AutomationRun"("at");
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Devices on hotel networks that nobody named.
CREATE TABLE "DeviceSighting" (
    "mac" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,
    "baseline" BOOLEAN NOT NULL,
    CONSTRAINT "DeviceSighting_pkey" PRIMARY KEY ("mac")
);
CREATE INDEX "DeviceSighting_firstSeen_idx" ON "DeviceSighting"("firstSeen");
