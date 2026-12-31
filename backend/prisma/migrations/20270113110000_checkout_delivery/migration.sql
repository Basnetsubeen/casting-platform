ALTER TABLE "ExpressBill"
  ADD COLUMN "checkedOutAt" TIMESTAMP(3),
  ADD COLUMN "guestMail" TEXT NOT NULL DEFAULT 'OFF',
  ADD COLUMN "deskMail" TEXT NOT NULL DEFAULT 'OFF';
CREATE INDEX "ExpressBill_guestMail_deskMail_idx" ON "ExpressBill" ("guestMail","deskMail");

-- Only a confirmed vacancy is a departure. Room moves and direct replacements need review.
CREATE FUNCTION close_express_stay() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "ExpressBill" SET "checkedOutAt" = clock_timestamp() AT TIME ZONE 'UTC',
    "url" = NULL, "nextCheck" = CURRENT_TIMESTAMP, "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
  WHERE "activeStay" = OLD.id || ':' || OLD."stayId" AND "checkedOutAt" IS NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER express_departure AFTER UPDATE ON "Room" FOR EACH ROW
WHEN (OLD."stayId" IS DISTINCT FROM NEW."stayId" AND NEW."reservationId" IS NULL
  AND NULLIF(trim(NEW."guestDisplayName"), '') IS NULL)
EXECUTE FUNCTION close_express_stay();
