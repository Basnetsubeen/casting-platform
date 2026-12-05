-- AlterTable
ALTER TABLE "Room" ADD COLUMN "tvClassId" TEXT;

-- CreateTable
CREATE TABLE "TvTheme" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "draft" JSONB NOT NULL,
    "published" JSONB,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TvTheme_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TvClass" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "draft" JSONB NOT NULL,
    "published" JSONB,
    "publishedAt" TIMESTAMP(3),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TvClass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TvOverride" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "tvClassId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TvOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TvTheme_name_key" ON "TvTheme"("name");

-- CreateIndex
CREATE UNIQUE INDEX "TvClass_name_key" ON "TvClass"("name");

-- CreateIndex
CREATE UNIQUE INDEX "TvOverride_deviceId_key" ON "TvOverride"("deviceId");

-- AddForeignKey
ALTER TABLE "Room" ADD CONSTRAINT "Room_tvClassId_fkey" FOREIGN KEY ("tvClassId") REFERENCES "TvClass"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvOverride" ADD CONSTRAINT "TvOverride_tvClassId_fkey" FOREIGN KEY ("tvClassId") REFERENCES "TvClass"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
