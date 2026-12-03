-- CreateEnum
CREATE TYPE "WifiCodeKind" AS ENUM ('GUEST', 'SHARED');

-- CreateEnum
CREATE TYPE "WifiMethod" AS ENUM ('TERMS', 'CODE');

-- CreateEnum
CREATE TYPE "WifiEndReason" AS ENUM ('EXPIRED', 'DISCONNECTED', 'CODE_REVOKED', 'REPLACED');

-- CreateTable
CREATE TABLE "WifiPlan" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "downKbps" INTEGER NOT NULL,
    "upKbps" INTEGER NOT NULL,
    "maxDevices" INTEGER NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "isFreePlan" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WifiPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WifiCode" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "WifiCodeKind" NOT NULL,
    "planId" TEXT NOT NULL,
    "downKbps" INTEGER,
    "upKbps" INTEGER,
    "maxDevices" INTEGER,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "firstUsedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WifiCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WifiSession" (
    "id" TEXT NOT NULL,
    "mac" TEXT NOT NULL,
    "ip" TEXT NOT NULL,
    "method" "WifiMethod" NOT NULL,
    "planId" TEXT NOT NULL,
    "codeId" TEXT,
    "downKbps" INTEGER NOT NULL,
    "upKbps" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endReason" "WifiEndReason",
    "bytesDown" BIGINT NOT NULL DEFAULT 0,
    "bytesUp" BIGINT NOT NULL DEFAULT 0,
    "lastDownCounter" BIGINT NOT NULL DEFAULT 0,
    "lastUpCounter" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "WifiSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WifiUsageDaily" (
    "day" TEXT NOT NULL,
    "mac" TEXT NOT NULL,
    "codeId" TEXT NOT NULL DEFAULT '',
    "planId" TEXT NOT NULL,
    "bytesDown" BIGINT NOT NULL,
    "bytesUp" BIGINT NOT NULL,

    CONSTRAINT "WifiUsageDaily_pkey" PRIMARY KEY ("day","mac","codeId")
);

-- CreateTable
CREATE TABLE "PortalAsset" (
    "id" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortalAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WifiCode_code_key" ON "WifiCode"("code");

-- CreateIndex
CREATE INDEX "WifiCode_createdAt_idx" ON "WifiCode"("createdAt");

-- CreateIndex
CREATE INDEX "WifiSession_mac_idx" ON "WifiSession"("mac");

-- CreateIndex
CREATE INDEX "WifiSession_endedAt_idx" ON "WifiSession"("endedAt");

-- CreateIndex
CREATE INDEX "WifiSession_codeId_idx" ON "WifiSession"("codeId");

