CREATE TABLE "SiteLicense" (
  "hotelId" TEXT PRIMARY KEY, revision INTEGER NOT NULL, term TEXT NOT NULL,
  expires TIMESTAMP(3) NOT NULL, actor TEXT NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE "SupportPeer" (
  serial SERIAL PRIMARY KEY CHECK (serial BETWEEN 1 AND 65534),
  key TEXT NOT NULL UNIQUE, "hotelId" TEXT NOT NULL, site TEXT UNIQUE,
  engineer TEXT, port INTEGER NOT NULL, expires TIMESTAMP(3),
  revoked BOOLEAN NOT NULL DEFAULT false, actor TEXT NOT NULL, reason TEXT NOT NULL,
  created TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "SupportPeer_hotelId_created_idx" ON "SupportPeer" ("hotelId",created);
CREATE INDEX "SupportPeer_revoked_expires_idx" ON "SupportPeer" (revoked,expires);
