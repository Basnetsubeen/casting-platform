-- Tune-ins and minutes for each channel and local day. No room, device or guest.
CREATE TABLE "IptvChannelDay" (
    "channelId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "starts" INTEGER NOT NULL DEFAULT 0,
    "minutes" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "IptvChannelDay_pkey" PRIMARY KEY ("channelId", "day")
);
CREATE INDEX "IptvChannelDay_day_idx" ON "IptvChannelDay"("day");
ALTER TABLE "IptvChannelDay" ADD CONSTRAINT "IptvChannelDay_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "IptvChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
