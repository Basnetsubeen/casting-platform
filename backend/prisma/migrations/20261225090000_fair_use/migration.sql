-- Data allowances for plans and codes, and lasting rules for single guest devices.
ALTER TABLE "WifiPlan" ADD COLUMN "dataMb" INTEGER,
  ADD COLUMN "dataPer" TEXT NOT NULL DEFAULT 'DAY',
  ADD COLUMN "slowDownKbps" INTEGER NOT NULL DEFAULT 1000,
  ADD COLUMN "slowUpKbps" INTEGER NOT NULL DEFAULT 1000;
ALTER TABLE "WifiCode" ADD COLUMN "dataMb" INTEGER;

CREATE TABLE "WifiDeviceRule" (
  "mac" TEXT NOT NULL,
  "label" TEXT NOT NULL DEFAULT '',
  "downKbps" INTEGER,
  "upKbps" INTEGER,
  "dataMb" INTEGER,
  "blocked" BOOLEAN NOT NULL DEFAULT false,
  "unlimited" BOOLEAN NOT NULL DEFAULT false,
  "until" TIMESTAMP(3),
  "updatedBy" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WifiDeviceRule_pkey" PRIMARY KEY ("mac")
);
