-- CreateTable
CREATE TABLE "ExpressBill" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "roomNumber" TEXT NOT NULL,
    "stayId" TEXT NOT NULL,
    "activeStay" TEXT,
    "folio" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sessionId" TEXT,
    "paymentId" TEXT,
    "url" TEXT,
    "expiresAt" TIMESTAMP(3),
    "state" TEXT NOT NULL DEFAULT 'CREATING',
    "cancelBy" TEXT,
    "postedBy" TEXT,
    "paidAt" TIMESTAMP(3),
    "postedAt" TIMESTAMP(3),
    "nextCheck" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExpressBill_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "ExpressBill_activeStay_key" ON "ExpressBill"("activeStay");
-- CreateIndex
CREATE UNIQUE INDEX "ExpressBill_sessionId_key" ON "ExpressBill"("sessionId");
-- CreateIndex
CREATE UNIQUE INDEX "ExpressBill_paymentId_key" ON "ExpressBill"("paymentId");
-- CreateIndex
CREATE INDEX "ExpressBill_state_nextCheck_idx" ON "ExpressBill"("state", "nextCheck");
-- CreateIndex
CREATE INDEX "ExpressBill_createdAt_idx" ON "ExpressBill"("createdAt");
