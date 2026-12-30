ALTER TABLE "HotelMenu" ADD COLUMN "minibar" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "RoomOrder"
    ADD COLUMN "minibar" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "refilledAt" TIMESTAMP(3);

ALTER TABLE "RoomMessage"
    ADD COLUMN "choices" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "reply" TEXT;

ALTER TABLE "MessageTemplate" ADD COLUMN "choices" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "RoomCheckOut" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "stayId" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "balanceCents" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'ASKED',
    "message" TEXT,
    "askedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handledAt" TIMESTAMP(3),
    "handledBy" TEXT,
    CONSTRAINT "RoomCheckOut_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RoomCheckOut_roomId_stayId_idx" ON "RoomCheckOut"("roomId", "stayId");
CREATE INDEX "RoomCheckOut_askedAt_idx" ON "RoomCheckOut"("askedAt");
ALTER TABLE "RoomCheckOut" ADD CONSTRAINT "RoomCheckOut_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "StayMessage" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "moment" TEXT NOT NULL,
    "atMinute" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "StayMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StayMessageSent" (
    "messageId" TEXT NOT NULL,
    "stayId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StayMessageSent_pkey" PRIMARY KEY ("messageId", "stayId", "day")
);
ALTER TABLE "StayMessageSent" ADD CONSTRAINT "StayMessageSent_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "StayMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
