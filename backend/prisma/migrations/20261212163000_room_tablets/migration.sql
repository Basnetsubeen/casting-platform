CREATE TABLE "RoomTablet" (
  "roomId" text PRIMARY KEY REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "codeHash" text UNIQUE,
  "codeUntil" timestamp(3),
  "tokenHash" text UNIQUE,
  "lastSeen" timestamp(3),
  "stay" text NOT NULL DEFAULT gen_random_uuid()::text,
  "privacy" boolean NOT NULL DEFAULT false,
  "wakeAt" timestamp(3)
);
CREATE TABLE "RoomRequest" (
  "id" text PRIMARY KEY,
  "roomId" text NOT NULL REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "title" text NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "doneAt" timestamp(3)
);
CREATE INDEX "RoomRequest_roomId_createdAt_idx" ON "RoomRequest"("roomId","createdAt");
CREATE UNIQUE INDEX "one_open_room_request" ON "RoomRequest"("roomId","title") WHERE "doneAt" IS NULL;

-- Both the PMS and the manual front desk editor write Room. Reset in their transaction.
CREATE FUNCTION reset_room_tablet() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "RoomTablet" SET stay = gen_random_uuid()::text, privacy = false, "wakeAt" = NULL WHERE "roomId" = NEW.id;
  DELETE FROM "RoomRequest" WHERE "roomId" = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER room_tablet_stay AFTER UPDATE ON "Room" FOR EACH ROW
WHEN (OLD."reservationId" IS DISTINCT FROM NEW."reservationId"
  OR OLD."guestSource" IS DISTINCT FROM NEW."guestSource"
  OR OLD."guestLastName" IS DISTINCT FROM NEW."guestLastName"
  OR (NEW."reservationId" IS NULL AND OLD."guestDisplayName" IS DISTINCT FROM NEW."guestDisplayName")
  OR OLD."isActive" IS DISTINCT FROM NEW."isActive")
EXECUTE FUNCTION reset_room_tablet();
