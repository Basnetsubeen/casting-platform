ALTER TABLE "GatewayEnrollment" ADD COLUMN "replace" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "FleetCopy" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "hotelId" TEXT NOT NULL REFERENCES "FleetHotel"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sha256" TEXT NOT NULL,
  "size" BIGINT NOT NULL,
  "taken" TIMESTAMP(3) NOT NULL,
  "key" TEXT NOT NULL,
  "release" TEXT,
  "object" TEXT NOT NULL,
  "upload" TEXT,
  "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "FleetCopy_hotelId_sha256_key" ON "FleetCopy"("hotelId", "sha256");
CREATE INDEX "FleetCopy_hotelId_taken_idx" ON "FleetCopy"("hotelId", "taken");
