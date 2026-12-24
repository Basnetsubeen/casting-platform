CREATE TABLE "ServiceDay" (
  "day" TEXT NOT NULL,
  "service" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "up" INTEGER NOT NULL DEFAULT 0,
  "down" INTEGER NOT NULL DEFAULT 0,
  "unknown" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ServiceDay_pkey" PRIMARY KEY ("day", "service")
);
CREATE TABLE "ReportPlan" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "every" TEXT NOT NULL,
  "weekday" INTEGER NOT NULL DEFAULT 1,
  "hour" INTEGER NOT NULL DEFAULT 7,
  "sections" TEXT[],
  "recipients" TEXT[],
  "on" BOOLEAN NOT NULL DEFAULT true,
  "done" TEXT NOT NULL,
  "tries" INTEGER NOT NULL DEFAULT 0,
  "tryAt" TIMESTAMP(3),
  "sentAt" TIMESTAMP(3),
  "error" TEXT,
  CONSTRAINT "ReportPlan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReportPlan_name_key" ON "ReportPlan"("name");
