-- Everything here is new or optional, so a hotel keeps working while it upgrades.
ALTER TABLE "HotelMenu" ADD COLUMN "ordering" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "opensAt" INTEGER, ADD COLUMN "closesAt" INTEGER, ADD COLUMN "readyMinutes" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "MenuItemEntry" ADD COLUMN "priceCents" INTEGER;
ALTER TABLE "IptvChannel" ADD COLUMN "category" TEXT;
ALTER TABLE "WifiCharge" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'WIFI';

CREATE TABLE "RoomOrder" (
  "id" TEXT PRIMARY KEY,
  "number" SERIAL NOT NULL UNIQUE,
  "roomId" TEXT NOT NULL REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "stayId" TEXT NOT NULL,
  "reservationId" TEXT,
  "source" TEXT NOT NULL,
  "lines" JSONB NOT NULL,
  "note" TEXT,
  "totalCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'NEW',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dueAt" TIMESTAMP(3) NOT NULL,
  "doneAt" TIMESTAMP(3),
  "handledBy" TEXT
);
CREATE INDEX "RoomOrder_state_createdAt_idx" ON "RoomOrder"("state", "createdAt");
CREATE INDEX "RoomOrder_roomId_createdAt_idx" ON "RoomOrder"("roomId", "createdAt");

CREATE TABLE "ScreenShow" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL UNIQUE,
  "items" JSONB NOT NULL,
  "ticker" TEXT,
  "clock" BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE "LobbyScreen" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL UNIQUE,
  "showId" TEXT REFERENCES "ScreenShow"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "schedule" JSONB NOT NULL DEFAULT '[]',
  "codeHash" TEXT UNIQUE,
  "codeUntil" TIMESTAMP(3),
  "tokenHash" TEXT UNIQUE,
  "lastSeen" TIMESTAMP(3)
);

CREATE TABLE "DeviceTask" (
  "id" TEXT PRIMARY KEY,
  "deviceId" TEXT NOT NULL,
  "deviceName" TEXT NOT NULL,
  "roomNumber" TEXT,
  "action" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "args" JSONB NOT NULL DEFAULT '{}',
  "runAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'WAITING',
  "tries" INTEGER NOT NULL DEFAULT 0,
  "message" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "doneAt" TIMESTAMP(3)
);
CREATE INDEX "DeviceTask_state_runAt_idx" ON "DeviceTask"("state", "runAt");

CREATE TABLE "MessageTemplate" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL UNIQUE,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL
);
CREATE TABLE "GuestGroup" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL UNIQUE,
  "stays" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]
);
