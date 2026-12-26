ALTER TABLE "FleetHotel" ADD COLUMN "update" JSONB;

CREATE TABLE "FleetRelease" (
    "version" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "unitId" TEXT,
    "first" TEXT[],
    "wait" INTEGER,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "changedBy" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FleetRelease_pkey" PRIMARY KEY ("version")
);
