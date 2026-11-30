-- New brand defaults: brass + ink instead of violet + maroon.
ALTER TABLE "HotelLandingPage" ALTER COLUMN "primaryColor" SET DEFAULT '#8A6A2F';
ALTER TABLE "HotelLandingPage" ALTER COLUMN "secondaryColor" SET DEFAULT '#23262B';

-- Only rows still on the untouched old defaults; operator-chosen colors are kept.
UPDATE "HotelLandingPage"
SET "primaryColor" = '#8A6A2F', "secondaryColor" = '#23262B'
WHERE upper("primaryColor") = '#8B00FF' AND upper("secondaryColor") = '#8B0000';
