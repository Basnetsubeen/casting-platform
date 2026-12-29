CREATE TABLE "AnnouncementReceipt" (
    "announcementId" TEXT NOT NULL REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "tvId" TEXT NOT NULL REFERENCES "RoomTv"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "version" TIMESTAMP(3) NOT NULL,
    "displayedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("announcementId", "version", "tvId")
);
CREATE INDEX "AnnouncementReceipt_tvId_idx" ON "AnnouncementReceipt"("tvId");
