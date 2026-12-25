CREATE TABLE "Film" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "genre" TEXT NOT NULL,
    "year" INTEGER,
    "minutes" INTEGER,
    "rating" TEXT,
    "language" TEXT,
    "mediaId" TEXT NOT NULL,
    "posterId" TEXT,
    "priceCents" INTEGER NOT NULL,
    "hours" INTEGER NOT NULL DEFAULT 24,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Film_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "FilmRental" (
    "id" TEXT NOT NULL,
    "filmId" TEXT NOT NULL,
    "roomId" TEXT,
    "stayId" TEXT,
    "priceCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FilmRental_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Film_mediaId_key" ON "Film"("mediaId");
CREATE INDEX "FilmRental_roomId_stayId_idx" ON "FilmRental"("roomId", "stayId");
CREATE INDEX "FilmRental_filmId_createdAt_idx" ON "FilmRental"("filmId", "createdAt");
ALTER TABLE "Film" ADD CONSTRAINT "Film_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "MediaGallery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FilmRental" ADD CONSTRAINT "FilmRental_filmId_fkey" FOREIGN KEY ("filmId") REFERENCES "Film"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FilmRental" ADD CONSTRAINT "FilmRental_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE SET NULL ON UPDATE CASCADE;
