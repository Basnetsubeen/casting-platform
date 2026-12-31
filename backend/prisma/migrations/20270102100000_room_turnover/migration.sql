ALTER TABLE "RoomTv"
  ADD COLUMN "resetId" TEXT,
  ADD COLUMN "resetRequestedAt" TIMESTAMP(3),
  ADD COLUMN "resetConfirmedAt" TIMESTAMP(3);

-- Run after stay rotation. Covers PMS, front desk, room moves and replacement
-- without a vacant interval. A new arrival cannot dismiss a pending reset.
CREATE FUNCTION request_room_reset() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changed_at timestamp := clock_timestamp() AT TIME ZONE 'UTC';
BEGIN
  UPDATE "WifiCode" SET "revokedAt" = changed_at
    WHERE "roomNumber" = OLD."roomNumber" AND "revokedAt" IS NULL;
  IF NOT OLD.meeting AND (OLD."reservationId" IS NOT NULL OR NULLIF(trim(OLD."guestDisplayName"), '') IS NOT NULL) THEN
    UPDATE "RoomTv" SET "resetId" = gen_random_uuid()::text,
      "resetRequestedAt" = changed_at, "resetConfirmedAt" = NULL
      WHERE "roomId" = OLD.id AND "tokenHash" IS NOT NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER room_reset_requested AFTER UPDATE ON "Room" FOR EACH ROW
WHEN (OLD."stayId" IS DISTINCT FROM NEW."stayId" OR OLD."roomNumber" IS DISTINCT FROM NEW."roomNumber")
EXECUTE FUNCTION request_room_reset();
