CREATE TABLE "FleetSession" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "binding" TEXT NOT NULL,
  "refreshHash" TEXT NOT NULL,
  "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeen" TIMESTAMP(3) NOT NULL,
  "expires" TIMESTAMP(3) NOT NULL,
  "revoked" TIMESTAMP(3),
  "address" TEXT,
  "agent" TEXT NOT NULL
);
CREATE INDEX "FleetSession_userId_revoked_expires_idx" ON "FleetSession"("userId","revoked","expires");
CREATE INDEX "FleetSession_expires_idx" ON "FleetSession"("expires");
