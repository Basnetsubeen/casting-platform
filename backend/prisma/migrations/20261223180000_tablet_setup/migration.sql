ALTER TABLE "RoomTablet" ADD COLUMN "serial" TEXT, ADD COLUMN "setupUntil" TIMESTAMP(3), ADD COLUMN "model" TEXT, ADD COLUMN "system" TEXT;
CREATE UNIQUE INDEX "RoomTablet_serial_key" ON "RoomTablet"("serial");
