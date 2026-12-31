-- CreateTable
CREATE TABLE "FleetDevicePolicy" (
    "scope" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "tv" BOOLEAN NOT NULL,
    "radio" BOOLEAN NOT NULL,
    "cast" BOOLEAN NOT NULL,
    "maxOverdue" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT NOT NULL,

    CONSTRAINT "FleetDevicePolicy_pkey" PRIMARY KEY ("scope")
);

-- CreateTable
CREATE TABLE "FleetReview" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "openKey" TEXT,
    "plan" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "requester" TEXT NOT NULL,
    "requesterStamp" TEXT NOT NULL,
    "reviewer" TEXT,
    "note" TEXT,
    "state" TEXT NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires" TIMESTAMP(3) NOT NULL,
    "decided" TIMESTAMP(3),
    "taskId" TEXT,

    CONSTRAINT "FleetReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FleetReview_openKey_key" ON "FleetReview"("openKey");

-- CreateIndex
CREATE UNIQUE INDEX "FleetReview_taskId_key" ON "FleetReview"("taskId");

-- CreateIndex
CREATE INDEX "FleetReview_state_created_idx" ON "FleetReview"("state", "created");

-- CreateIndex
CREATE INDEX "FleetReview_created_idx" ON "FleetReview"("created");
