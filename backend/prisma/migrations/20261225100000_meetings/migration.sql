CREATE TABLE "Meeting" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "place" TEXT NOT NULL DEFAULT '',
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "openMinutes" INTEGER NOT NULL DEFAULT 30,
  "codeId" TEXT NOT NULL,
  "onScreens" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Meeting_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Meeting_codeId_key" ON "Meeting"("codeId");
CREATE INDEX "Meeting_endsAt_idx" ON "Meeting"("endsAt");
ALTER TABLE "ScreenShow" ADD COLUMN "events" BOOLEAN NOT NULL DEFAULT false;
