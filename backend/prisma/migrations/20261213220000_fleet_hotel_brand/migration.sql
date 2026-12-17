ALTER TABLE "FleetHotel" ADD COLUMN "brand" TEXT;
CREATE INDEX "FleetHotel_brand_name_id_idx" ON "FleetHotel"("brand", "name", "id");
