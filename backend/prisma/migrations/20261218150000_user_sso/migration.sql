-- Microsoft and Google sign-in for hub accounts. Existing accounts keep password sign-in.
ALTER TABLE "User"
  ADD COLUMN "email" TEXT,
  ADD COLUMN "passwordLogin" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "ssoProvider" TEXT,
  ADD COLUMN "ssoSubject" TEXT;
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "User_ssoProvider_ssoSubject_key" ON "User"("ssoProvider", "ssoSubject");
