-- "18°C" was a seeded placeholder that guests saw as a real reading. Drop the default and
-- clear it only on rows that still carry the untouched seed pair.
ALTER TABLE "HotelLandingPage" ALTER COLUMN "weatherDisplay" DROP DEFAULT;
UPDATE "HotelLandingPage" SET "weatherDisplay" = NULL
WHERE "weatherDisplay" = '18°C' AND "weatherLabel" = 'Local Temperature';
