-- What was going on in the hotel, every five minutes. The numbers follow METRICS in src/trends.ts.
CREATE TABLE "HotelSample" (
    "at" TIMESTAMP(3) NOT NULL,
    "values" REAL[] NOT NULL,
    CONSTRAINT "HotelSample_pkey" PRIMARY KEY ("at")
);

-- One reading an hour for each hotel, on the hub.
CREATE TABLE "FleetSample" (
    "hotelId" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "values" REAL[] NOT NULL,
    CONSTRAINT "FleetSample_pkey" PRIMARY KEY ("hotelId", "hour")
);
CREATE INDEX "FleetSample_hour_idx" ON "FleetSample"("hour");
ALTER TABLE "FleetSample" ADD CONSTRAINT "FleetSample_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "FleetHotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
