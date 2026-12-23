-- Opened on guests' phones after they pair with a TV or sign in to Wi-Fi. Empty means they stay on our page.
ALTER TABLE "HotelLandingPage" ADD COLUMN "websiteUrl" TEXT;
