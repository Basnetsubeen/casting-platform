-- Authenticator setup for hub accounts. Hotel consoles leave these empty.
ALTER TABLE "User"
  ADD COLUMN "mfaSecret" TEXT,
  ADD COLUMN "mfaLastStep" INTEGER,
  ADD COLUMN "mfaRecovery" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
