-- Internet use by hour, network, app, country and, on the hotel's own networks, device.
CREATE TABLE "TrafficHour" (
    "hour" TIMESTAMP(3) NOT NULL,
    "network" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "device" TEXT NOT NULL,
    "name" TEXT,
    "down" BIGINT NOT NULL,
    "up" BIGINT NOT NULL,
    "connections" INTEGER NOT NULL,
    CONSTRAINT "TrafficHour_pkey" PRIMARY KEY ("hour", "network", "app", "country", "device")
);
