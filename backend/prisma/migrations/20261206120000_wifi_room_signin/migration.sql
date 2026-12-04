-- Codes made by room number + surname sign-in, revoked at checkout.
ALTER TABLE "WifiCode" ADD COLUMN "roomNumber" TEXT;
CREATE INDEX "WifiCode_roomNumber_idx" ON "WifiCode"("roomNumber");
