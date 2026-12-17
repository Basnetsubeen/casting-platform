ALTER TABLE "Room" ADD COLUMN "stayId" text NOT NULL DEFAULT gen_random_uuid()::text;
ALTER TABLE "RoomRequest" ADD COLUMN "source" text NOT NULL DEFAULT 'ipad';

CREATE TABLE "RoomTv" (
  "id" text PRIMARY KEY,
  "roomId" text NOT NULL REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "label" text NOT NULL,
  "codeHash" text UNIQUE,
  "codeUntil" timestamp(3),
  "tokenHash" text UNIQUE,
  "pairedAt" timestamp(3),
  "lastSeen" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "RoomTv_roomId_idx" ON "RoomTv"("roomId");

CREATE TABLE "RequestOption" (
  "id" text PRIMARY KEY,
  "title" text NOT NULL UNIQUE,
  "sortOrder" integer NOT NULL DEFAULT 0,
  "isActive" boolean NOT NULL DEFAULT true
);
INSERT INTO "RequestOption"("id","title","sortOrder") VALUES
  (gen_random_uuid()::text,'Housekeeping',0),(gen_random_uuid()::text,'Fresh towels',1),
  (gen_random_uuid()::text,'Water',2),(gen_random_uuid()::text,'Front desk',3),
  (gen_random_uuid()::text,'Dining assistance',4),(gen_random_uuid()::text,'Concierge',5);

CREATE TABLE "RoomMessage" (
  "id" text PRIMARY KEY,
  "roomId" text NOT NULL REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "sentBy" text NOT NULL,
  "sentAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" timestamp(3)
);
CREATE INDEX "RoomMessage_roomId_sentAt_idx" ON "RoomMessage"("roomId","sentAt");

CREATE TABLE "WakeUpCall" (
  "roomId" text PRIMARY KEY REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "at" timestamp(3) NOT NULL,
  "setBy" text NOT NULL,
  "snoozedUntil" timestamp(3),
  "answeredAt" timestamp(3),
  "handledAt" timestamp(3)
);
-- Keep alarms guests already set on their iPads.
INSERT INTO "WakeUpCall"("roomId","at","setBy")
SELECT "roomId","wakeAt",'ipad' FROM "RoomTablet" WHERE "wakeAt" > now();
ALTER TABLE "RoomTablet" DROP COLUMN "wakeAt";

CREATE TABLE "Survey" (
  "id" text PRIMARY KEY,
  "title" text NOT NULL,
  "questions" jsonb NOT NULL,
  "isActive" boolean NOT NULL DEFAULT false,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "SurveyResponse" (
  "id" text PRIMARY KEY,
  "surveyId" text NOT NULL REFERENCES "Survey"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "stayKey" text NOT NULL,
  "answers" jsonb NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "SurveyResponse_surveyId_stayKey_key" ON "SurveyResponse"("surveyId","stayKey");

-- A stay change also clears messages and the wake-up call (wake-up now belongs to the room).
CREATE OR REPLACE FUNCTION reset_room_tablet() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "RoomTablet" SET stay = gen_random_uuid()::text, privacy = false WHERE "roomId" = NEW.id;
  DELETE FROM "RoomRequest" WHERE "roomId" = NEW.id;
  DELETE FROM "RoomMessage" WHERE "roomId" = NEW.id;
  DELETE FROM "WakeUpCall" WHERE "roomId" = NEW.id;
  RETURN NEW;
END $$;

CREATE FUNCTION rotate_room_stay_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."stayId" := gen_random_uuid()::text;
  RETURN NEW;
END $$;
CREATE TRIGGER room_stay_id BEFORE UPDATE ON "Room" FOR EACH ROW
WHEN (OLD."reservationId" IS DISTINCT FROM NEW."reservationId"
  OR OLD."guestSource" IS DISTINCT FROM NEW."guestSource"
  OR OLD."guestLastName" IS DISTINCT FROM NEW."guestLastName"
  OR (NEW."reservationId" IS NULL AND OLD."guestDisplayName" IS DISTINCT FROM NEW."guestDisplayName")
  OR OLD."isActive" IS DISTINCT FROM NEW."isActive")
EXECUTE FUNCTION rotate_room_stay_id();
