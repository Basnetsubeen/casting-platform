ALTER TABLE "RoomTablet" ADD COLUMN "routines" jsonb NOT NULL DEFAULT '{}';

-- Both manual and PMS guest changes rotate the stay in the same transaction.
CREATE FUNCTION clear_stay_routines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.routines := '{}'::jsonb;
  RETURN NEW;
END $$;
CREATE TRIGGER clear_stay_routines BEFORE UPDATE OF stay ON "RoomTablet"
FOR EACH ROW WHEN (OLD.stay IS DISTINCT FROM NEW.stay)
EXECUTE FUNCTION clear_stay_routines();
