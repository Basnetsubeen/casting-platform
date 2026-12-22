-- Device identity and the finite pool of routable /32s have different lifetimes.
ALTER TABLE "SupportPeer" DROP CONSTRAINT "SupportPeer_serial_check",
  ADD COLUMN "addressSlot" INTEGER CHECK ("addressSlot" BETWEEN 1 AND 131070);
UPDATE "SupportPeer" SET "addressSlot" = serial +
  CASE WHEN expires IS NULL THEN 0 ELSE 65535 END;
CREATE UNIQUE INDEX "SupportPeer_addressSlot_key" ON "SupportPeer"("addressSlot");
