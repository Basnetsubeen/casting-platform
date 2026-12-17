-- AlterTable
ALTER TABLE "MediaGallery" ADD COLUMN "uploaded" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "fileName" TEXT,
ADD COLUMN "mime" TEXT,
ADD COLUMN "bytes" BIGINT,
ADD COLUMN "posterId" TEXT;

-- Existing rows are image links
UPDATE "MediaGallery" SET "type" = 'IMAGE';

-- CreateTable
CREATE TABLE "MediaPlaylist" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "itemIds" TEXT[] NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaPlaylist_pkey" PRIMARY KEY ("id")
);
