CREATE TABLE "FloorPlan" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "data" BYTEA NOT NULL,
  "metres" DOUBLE PRECISION,
  "walls" TEXT NOT NULL DEFAULT 'light',
  "points" JSONB NOT NULL DEFAULT '[]',
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "FloorPlan_name_key" ON "FloorPlan"("name");
