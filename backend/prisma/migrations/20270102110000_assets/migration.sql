-- What the hotel bought, and until when its maker repairs it. Dates are calendar days (YYYY-MM-DD).
CREATE TABLE "Asset" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "place" TEXT NOT NULL DEFAULT '',
  "serials" TEXT NOT NULL DEFAULT '',
  "supplier" TEXT NOT NULL DEFAULT '',
  "warrantyUntil" TEXT,
  "supportUntil" TEXT,
  "note" TEXT NOT NULL DEFAULT '',
  "updatedBy" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "settledBy" TEXT,
  "settledAt" TIMESTAMP(3),
  "settledNote" TEXT,
  CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);
