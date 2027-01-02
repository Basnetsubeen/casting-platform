-- Parcels for guests, and things found in the hotel.
CREATE TABLE "KeptItem" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "what" TEXT NOT NULL,
  "shelf" TEXT NOT NULL DEFAULT '',
  "foundAt" TEXT NOT NULL DEFAULT '',
  "label" TEXT NOT NULL DEFAULT '',
  "roomNumber" TEXT,
  "stayId" TEXT,
  "reservationId" TEXT,
  "keepUntil" TIMESTAMP(3),
  "remindedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy" TEXT NOT NULL,
  "doneAt" TIMESTAMP(3),
  "doneBy" TEXT,
  "outcome" TEXT,
  "note" TEXT NOT NULL DEFAULT ''
);
CREATE INDEX "KeptItem_doneAt_idx" ON "KeptItem"("doneAt");
