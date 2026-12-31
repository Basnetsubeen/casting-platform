-- Older reporters do not distinguish superseded operations from deadline expiry.
ALTER TABLE "JourneyHour" ADD COLUMN "timedOut" INTEGER
  CHECK ("timedOut" BETWEEN 0 AND unconfirmed);
