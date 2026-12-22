-- Hourly process counters, with no guest or room identifiers.
CREATE TABLE "JourneyHour" (
  "hotelId" text NOT NULL REFERENCES "FleetHotel"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  simulated boolean NOT NULL,
  hour timestamp(3) NOT NULL,
  service text NOT NULL,
  run uuid NOT NULL,
  confirmed integer NOT NULL,
  failed integer NOT NULL,
  slow integer NOT NULL,
  recovered integer NOT NULL,
  unconfirmed integer NOT NULL,
  PRIMARY KEY ("hotelId", simulated, hour, service, run)
);
CREATE INDEX "JourneyHour_hour_idx" ON "JourneyHour"(hour);
