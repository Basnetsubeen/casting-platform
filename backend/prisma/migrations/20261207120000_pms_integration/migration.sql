-- Structured guest fields filled by the PMS link, plus an event log.
ALTER TABLE "Room" ADD COLUMN "guestTitle" TEXT,
ADD COLUMN "guestFirstName" TEXT,
ADD COLUMN "guestLastName" TEXT,
ADD COLUMN "guestLanguage" TEXT,
ADD COLUMN "guestVip" TEXT,
ADD COLUMN "reservationId" TEXT,
ADD COLUMN "guestDeparture" TIMESTAMP(3),
ADD COLUMN "guestSource" TEXT;

CREATE TABLE "PmsEvent" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "type" TEXT NOT NULL,
    "room" TEXT,
    "reservationId" TEXT,
    "result" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "PmsEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PmsEvent_at_idx" ON "PmsEvent"("at");
