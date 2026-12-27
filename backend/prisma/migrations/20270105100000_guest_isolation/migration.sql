ALTER TABLE "CastSession" ADD COLUMN "wifiSessionId" TEXT, ADD COLUMN "receiver" TEXT;
ALTER TABLE "WifiCode" ADD COLUMN "stayId" TEXT;

-- Existing room codes were already revoked on stay rotation. Only carry
-- forward the still-active assignments. Leave shared vouchers unbound.
UPDATE "WifiCode" c SET "stayId" = r."stayId" FROM "Room" r
WHERE c."roomNumber" = r."roomNumber" AND c."revokedAt" IS NULL AND r."isActive";

CREATE INDEX "CastSession_status_expiresAt_idx" ON "CastSession" ("status", "expiresAt");
CREATE INDEX "WifiCode_revokedAt_roomNumber_idx" ON "WifiCode" ("revokedAt", "roomNumber");
CREATE INDEX "Room_chromecastIp_idx" ON "Room" ("chromecastIp");
