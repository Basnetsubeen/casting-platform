CREATE TABLE "GatewayEnrollment" (
  "hotelId" TEXT PRIMARY KEY REFERENCES "FleetHotel"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  mac TEXT NOT NULL,
  "codeHash" TEXT,
  revision INTEGER NOT NULL,
  "issuedBy" TEXT NOT NULL,
  expires TIMESTAMP(3) NOT NULL,
  claimed TIMESTAMP(3)
);
CREATE UNIQUE INDEX "GatewayEnrollment_mac_key" ON "GatewayEnrollment"(mac);
-- Never leave an old port reservation or pairing code after a credential change.
-- The initial claim marks the row claimed before updating the hotel key.
CREATE FUNCTION fleet_release_mac() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "GatewayEnrollment" WHERE "hotelId" = NEW.id
    AND (NEW."keyHash" IS NULL OR claimed IS NULL);
  RETURN NEW;
END $$;
CREATE TRIGGER fleet_release_mac AFTER UPDATE OF "keyHash" ON "FleetHotel"
  FOR EACH ROW WHEN (OLD."keyHash" IS DISTINCT FROM NEW."keyHash")
  EXECUTE FUNCTION fleet_release_mac();
