CREATE TABLE "KnownBrowser" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "address" TEXT,
    "state" TEXT NOT NULL,
    "firstAt" TIMESTAMP(3) NOT NULL,
    "lastAt" TIMESTAMP(3) NOT NULL,
    "askedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "note" TEXT,

    CONSTRAINT "KnownBrowser_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "KnownBrowser_userId_keyHash_key" ON "KnownBrowser"("userId", "keyHash");
CREATE INDEX "KnownBrowser_state_askedAt_idx" ON "KnownBrowser"("state", "askedAt");
ALTER TABLE "KnownBrowser" ADD CONSTRAINT "KnownBrowser_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
