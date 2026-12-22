-- Which stay a cast session belongs to, so adoption never counts the previous guest. Older sessions stay unknown.
ALTER TABLE "CastSession" ADD COLUMN "stayId" TEXT;
CREATE INDEX "CastSession_stayId_idx" ON "CastSession"("stayId");
CREATE INDEX "CastSession_createdAt_idx" ON "CastSession"("createdAt");
