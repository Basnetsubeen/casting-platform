-- A shared code can stop after a number of different devices.
ALTER TABLE "WifiCode" ADD COLUMN "maxUses" INTEGER;
