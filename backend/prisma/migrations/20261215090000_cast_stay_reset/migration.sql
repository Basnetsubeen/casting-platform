CREATE INDEX "CastSession_roomId_status_idx" ON "CastSession"("roomId", "status");

-- Room writes from PMS, the front desk and provisioning all use this boundary.
-- PostgreSQL runs BEFORE triggers in name order. Run after room_stay_id.
CREATE FUNCTION revoke_room_cast() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."pairingCodeUntil" := TIMESTAMP '1970-01-01';
  UPDATE "CastSession" SET status = 'TERMINATED', "endedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
    WHERE "roomId" = OLD.id AND status = 'ACTIVE';
  RETURN NEW;
END $$;
CREATE TRIGGER room_stop_cast BEFORE UPDATE ON "Room" FOR EACH ROW
WHEN (OLD."stayId" IS DISTINCT FROM NEW."stayId"
  OR OLD."roomNumber" IS DISTINCT FROM NEW."roomNumber"
  OR OLD."chromecastIp" IS DISTINCT FROM NEW."chromecastIp"
  OR OLD."isActive" IS DISTINCT FROM NEW."isActive")
EXECUTE FUNCTION revoke_room_cast();
