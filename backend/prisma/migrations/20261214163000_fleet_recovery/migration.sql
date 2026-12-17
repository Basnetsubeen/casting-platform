-- NULL denotes a reporter that hasn't submitted a recovery observation.
ALTER TABLE "FleetHotel" ADD COLUMN "recoveryStatus" TEXT;
CREATE INDEX "FleetHotel_recoveryStatus_received_idx" ON "FleetHotel"("recoveryStatus", "received");
