ALTER TABLE "FleetHotel" ADD COLUMN "accessRevision" INTEGER NOT NULL DEFAULT 0;

-- Cover all placement writers, including the legacy brand endpoint and subtree edits.
-- The hotel row also serialises peer issue, consent and reporting-key rotation.
CREATE FUNCTION fleet_access_boundary() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  moved boolean;
  ended integer[];
BEGIN
  moved := ROW(OLD."unitId", OLD.units, OLD.region, OLD."siteGroup", OLD.brand)
    IS DISTINCT FROM ROW(NEW."unitId", NEW.units, NEW.region, NEW."siteGroup", NEW.brand);
  IF NOT moved AND OLD."keyHash" IS NOT DISTINCT FROM NEW."keyHash" THEN
    RETURN NEW;
  END IF;
  NEW."accessRevision" := OLD."accessRevision" + 1;
  -- Keep address reservations through the last issued relay lease.
  WITH expired AS (
    UPDATE "SupportPeer" SET revoked = true
    WHERE "hotelId" = NEW.id AND engineer IS NOT NULL AND NOT revoked
      AND expires > (clock_timestamp() AT TIME ZONE 'UTC')
    RETURNING serial
  ) SELECT array_agg(serial ORDER BY serial) INTO ended FROM expired;
  INSERT INTO "AuditEvent" (id, username, method, route, target, status)
    VALUES (gen_random_uuid()::text, COALESCE(NULLIF(current_setting('aurora.actor', true), ''), 'system'),
      'CHANGE', '/fleet/access/boundary', json_build_object(
        'site', NEW.id, 'revision', NEW."accessRevision",
        'cause', CASE WHEN moved THEN 'placement' ELSE 'enrollment' END,
        'reviewId', NULLIF(current_setting('aurora.transfer_id', true), ''),
        'from', OLD.units, 'to', NEW.units, 'ended', COALESCE(ended, ARRAY[]::integer[])
      )::text, 200);
  RETURN NEW;
END;
$$;

CREATE TRIGGER fleet_access_boundary BEFORE UPDATE OF "unitId", units, region, "siteGroup", brand, "keyHash"
ON "FleetHotel" FOR EACH ROW EXECUTE FUNCTION fleet_access_boundary();
