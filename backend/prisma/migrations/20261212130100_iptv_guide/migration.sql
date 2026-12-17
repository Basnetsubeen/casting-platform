CREATE TABLE "IptvGuideProgramme" (
    "guideId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    CONSTRAINT "IptvGuideProgramme_pkey" PRIMARY KEY ("guideId", "startsAt"),
    CONSTRAINT "IptvGuideProgramme_time_check" CHECK ("endsAt" > "startsAt")
);

CREATE INDEX "IptvGuideProgramme_endsAt_idx" ON "IptvGuideProgramme"("endsAt");
