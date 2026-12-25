-- The version the hub's administrators want each TV or Chromecast model to run.
CREATE TABLE "FleetFirmware" (
    "model" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FleetFirmware_pkey" PRIMARY KEY ("model")
);
