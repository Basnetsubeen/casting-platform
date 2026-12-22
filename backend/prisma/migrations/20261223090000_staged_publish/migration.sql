-- Health of the first hotels before a staged publication. Null once every hotel has been sent.
ALTER TABLE "FleetBatch" ADD COLUMN "baseline" JSONB;
