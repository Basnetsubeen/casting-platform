CREATE TABLE "HotelGuestPolicy" (
  "hotelId" text PRIMARY KEY REFERENCES "FleetHotel"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  version integer NOT NULL,
  settings jsonb NOT NULL,
  actor text NOT NULL,
  "nextReport" timestamp(3)
);
CREATE INDEX "HotelGuestPolicy_nextReport_idx" ON "HotelGuestPolicy" ("nextReport");
-- Store the recipient position in a versioned policy, never a copy of the address.
CREATE TABLE "GuestDelivery" (
  id text PRIMARY KEY,
  "hotelId" text NOT NULL REFERENCES "HotelGuestPolicy"("hotelId") ON DELETE CASCADE ON UPDATE CASCADE,
  version integer NOT NULL,
  kind text NOT NULL,
  incident text,
  recipient integer NOT NULL,
  scheduled timestamp(3) NOT NULL,
  due timestamp(3) NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  state text NOT NULL,
  updated timestamp(3) NOT NULL
);
CREATE INDEX "GuestDelivery_state_due_idx" ON "GuestDelivery"(state,due);
CREATE INDEX "GuestDelivery_hotelId_updated_idx" ON "GuestDelivery"("hotelId",updated);
CREATE INDEX "GuestDelivery_updated_idx" ON "GuestDelivery"(updated);
