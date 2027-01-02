CREATE TABLE "Bookable" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "about" TEXT NOT NULL DEFAULT '',
  "minutes" INTEGER NOT NULL,
  "opens" INTEGER NOT NULL,
  "closes" INTEGER NOT NULL,
  "days" INTEGER[] NOT NULL,
  "places" INTEGER NOT NULL,
  "most" INTEGER NOT NULL,
  "ahead" INTEGER NOT NULL,
  "notice" INTEGER NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE "Booking" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "bookableId" TEXT NOT NULL REFERENCES "Bookable"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "at" TIMESTAMP(3) NOT NULL,
  "minutes" INTEGER NOT NULL,
  "people" INTEGER NOT NULL,
  "roomNumber" TEXT,
  "stayId" TEXT,
  "reservationId" TEXT,
  "label" TEXT NOT NULL DEFAULT '',
  "source" TEXT NOT NULL,
  "remindedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "Booking_bookableId_at_idx" ON "Booking"("bookableId", "at");
CREATE INDEX "Booking_at_idx" ON "Booking"("at");
