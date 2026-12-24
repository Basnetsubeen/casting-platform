-- Rules set once on the hub for every hotel under a part of the organisation.
CREATE TABLE "FleetStandard" (
    "unitId" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FleetStandard_pkey" PRIMARY KEY ("unitId")
);
-- Which standards the hotel last said it applies.
ALTER TABLE "FleetHotel" ADD COLUMN "standard" TEXT;
