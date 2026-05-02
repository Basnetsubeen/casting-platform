-- AlterTable
ALTER TABLE "HotelLandingPage" ADD COLUMN "heroImageUrl" TEXT,
ADD COLUMN "footerCredit" TEXT DEFAULT 'Powered by Hotel Cast',
ADD COLUMN "pairingSiteHost" TEXT,
ADD COLUMN "remoteHint" TEXT,
ADD COLUMN "weatherLabel" TEXT DEFAULT 'Local Temperature',
ADD COLUMN "weatherDisplay" TEXT DEFAULT '18°C',
ADD COLUMN "tvBackgroundImageUrl" TEXT,
ADD COLUMN "tvNavItems" JSONB;
