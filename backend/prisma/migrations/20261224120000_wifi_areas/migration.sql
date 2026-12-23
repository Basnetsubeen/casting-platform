-- DropIndex
DROP INDEX "WifiSession_mac_idx";

-- AlterTable
ALTER TABLE "WifiPlan" ADD COLUMN     "description" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "priceCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "WifiCode" ADD COLUMN     "areaIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "WifiSession" ADD COLUMN     "areaId" TEXT;

-- CreateTable
CREATE TABLE "WifiArea" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "bindings" JSONB NOT NULL,
    "portalId" TEXT,
    "settings" JSONB NOT NULL,
    "secret" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WifiArea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WifiPortal" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "design" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WifiPortal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WifiPromo" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "percentOff" INTEGER NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "maxUses" INTEGER NOT NULL,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "areaIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WifiPromo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WifiCharge" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "codeId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "planName" TEXT NOT NULL,
    "areaId" TEXT,
    "areaName" TEXT NOT NULL,
    "roomNumber" TEXT NOT NULL,
    "reservationId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "promo" TEXT,
    "state" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTry" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),
    "doneBy" TEXT,

    CONSTRAINT "WifiCharge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WifiArea_name_key" ON "WifiArea"("name");

-- CreateIndex
CREATE UNIQUE INDEX "WifiPortal_name_key" ON "WifiPortal"("name");

-- CreateIndex
CREATE UNIQUE INDEX "WifiPromo_code_key" ON "WifiPromo"("code");

-- CreateIndex
CREATE UNIQUE INDEX "WifiCharge_number_key" ON "WifiCharge"("number");

-- CreateIndex
CREATE UNIQUE INDEX "WifiCharge_codeId_key" ON "WifiCharge"("codeId");

-- CreateIndex
CREATE INDEX "WifiCharge_state_nextTry_idx" ON "WifiCharge"("state", "nextTry");

-- CreateIndex
CREATE INDEX "WifiCharge_createdAt_idx" ON "WifiCharge"("createdAt");

-- CreateIndex
CREATE INDEX "WifiSession_mac_areaId_startedAt_idx" ON "WifiSession"("mac", "areaId", "startedAt");

-- AddForeignKey
ALTER TABLE "WifiArea" ADD CONSTRAINT "WifiArea_portalId_fkey" FOREIGN KEY ("portalId") REFERENCES "WifiPortal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

