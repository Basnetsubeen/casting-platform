-- Printers, phones and scanners on the guest network that get through without signing in.
CREATE TABLE "WifiAllowedDevice" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mac" TEXT NOT NULL,
    "ip" TEXT,
    "downKbps" INTEGER NOT NULL,
    "upKbps" INTEGER NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WifiAllowedDevice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WifiAllowedDevice_mac_key" ON "WifiAllowedDevice"("mac");
