-- One observation per screen. Removing a paired screen also removes its evidence.
ALTER TABLE "RoomTv"
    ADD COLUMN "landingRoomId" TEXT,
    ADD COLUMN "landingRevision" INTEGER,
    ADD COLUMN "landingSeenAt" TIMESTAMP(3);
