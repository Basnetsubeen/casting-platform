CREATE TYPE "IptvChannelKind" AS ENUM ('TV', 'RADIO');

CREATE TABLE "IptvChannel" (
    "id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "IptvChannelKind" NOT NULL,
    "source" TEXT NOT NULL,
    "backupSource" TEXT,
    "guideId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "IptvChannel_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IptvChannel_number_key" ON "IptvChannel"("number");
