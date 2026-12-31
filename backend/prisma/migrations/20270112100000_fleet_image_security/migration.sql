-- CreateTable
CREATE TABLE "FleetImageSnapshot" (
    "hotelId" TEXT NOT NULL,
    "access" INTEGER NOT NULL,
    "reported" TIMESTAMP(3) NOT NULL,
    "total" INTEGER NOT NULL,
    "clear" INTEGER NOT NULL,
    "critical" INTEGER NOT NULL,
    "high" INTEGER NOT NULL,
    "unknown" INTEGER NOT NULL,
    "blocked" INTEGER NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "evidence" JSONB NOT NULL,

    CONSTRAINT "FleetImageSnapshot_pkey" PRIMARY KEY ("hotelId")
);

-- CreateTable
CREATE TABLE "FleetPatch" (
    "id" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "access" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "replacement" TEXT NOT NULL,
    "profiles" TEXT[],
    "starts" TIMESTAMP(3) NOT NULL,
    "ends" TIMESTAMP(3) NOT NULL,
    "slot" TEXT,
    "state" TEXT NOT NULL,
    "finished" TIMESTAMP(3),

    CONSTRAINT "FleetPatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FleetPatch_slot_key" ON "FleetPatch"("slot");

-- CreateIndex
CREATE INDEX "FleetPatch_hotelId_state_idx" ON "FleetPatch"("hotelId", "state");

-- CreateIndex
CREATE INDEX "FleetPatch_state_starts_idx" ON "FleetPatch"("state", "starts");

-- AddForeignKey
ALTER TABLE "FleetImageSnapshot" ADD CONSTRAINT "FleetImageSnapshot_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "FleetHotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FleetPatch" ADD CONSTRAINT "FleetPatch_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "FleetHotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
