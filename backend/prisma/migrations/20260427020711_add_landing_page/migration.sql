-- CreateTable
CREATE TABLE "HotelLandingPage" (
    "id" TEXT NOT NULL,
    "hotelName" TEXT NOT NULL,
    "subtitle" TEXT NOT NULL,
    "welcomeTitle" TEXT NOT NULL,
    "welcomeMessage" TEXT,
    "guestName" TEXT,
    "logoUrl" TEXT,
    "backgroundImageUrl" TEXT,
    "primaryColor" TEXT NOT NULL DEFAULT '#8B00FF',
    "secondaryColor" TEXT NOT NULL DEFAULT '#8B0000',
    "tertiaryColor" TEXT NOT NULL DEFAULT '#CCCC00',
    "quaternaryColor" TEXT NOT NULL DEFAULT '#00CC00',
    "showTemperature" BOOLEAN NOT NULL DEFAULT true,
    "showDateTime" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HotelLandingPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LandingPageInstruction" (
    "id" TEXT NOT NULL,
    "landingPageId" TEXT NOT NULL,
    "stepNumber" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "iconType" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LandingPageInstruction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LandingPageInstruction_landingPageId_stepNumber_key" ON "LandingPageInstruction"("landingPageId", "stepNumber");

-- AddForeignKey
ALTER TABLE "LandingPageInstruction" ADD CONSTRAINT "LandingPageInstruction_landingPageId_fkey" FOREIGN KEY ("landingPageId") REFERENCES "HotelLandingPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
