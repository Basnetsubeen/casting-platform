ALTER TABLE "GuestGroup" ADD COLUMN "pictures" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "MediaGallery" ADD COLUMN "groupOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Room" ADD COLUMN "cleaning" TEXT, ADD COLUMN "cleaningAt" TIMESTAMP(3), ADD COLUMN "cleaningBy" TEXT, ADD COLUMN "cleaningStay" TEXT, ADD COLUMN "cleaningTold" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "RoomTv" ADD COLUMN "speedMbps" DOUBLE PRECISION, ADD COLUMN "speedAt" TIMESTAMP(3);
CREATE TABLE "Housekeeper" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "pinHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Housekeeper_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Housekeeper_name_key" ON "Housekeeper"("name");
