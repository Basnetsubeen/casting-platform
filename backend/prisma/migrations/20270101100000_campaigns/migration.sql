ALTER TABLE "Announcement"
    ADD COLUMN "days" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    ADD COLUMN "fromMinute" INTEGER,
    ADD COLUMN "toMinute" INTEGER,
    ADD COLUMN "audience" TEXT NOT NULL DEFAULT 'all',
    ADD COLUMN "audienceValues" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "tile" TEXT,
    ADD COLUMN "imageId" TEXT;

ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "MediaGallery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "AnnouncementView" (
    "announcementId" TEXT NOT NULL,
    "stay" TEXT NOT NULL,
    "hours" INTEGER NOT NULL,
    "openedAt" TIMESTAMP(3),
    CONSTRAINT "AnnouncementView_pkey" PRIMARY KEY ("announcementId", "stay")
);

ALTER TABLE "AnnouncementView" ADD CONSTRAINT "AnnouncementView_announcementId_fkey" FOREIGN KEY ("announcementId") REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE;
