CREATE TABLE "Alert" (
  "id" text PRIMARY KEY,
  "key" text NOT NULL,
  "kind" text NOT NULL,
  "severity" text NOT NULL,
  "title" text NOT NULL,
  "detail" text NOT NULL,
  "page" text NOT NULL,
  "openedAt" timestamp(3) NOT NULL,
  "clearedAt" timestamp(3),
  "reopenCount" integer NOT NULL DEFAULT 0,
  "ackAt" timestamp(3),
  "ackBy" text,
  "ackNote" text,
  "emailedAt" timestamp(3),
  "remindedAt" timestamp(3),
  "resolvedEmailedAt" timestamp(3)
);
CREATE INDEX "Alert_clearedAt_idx" ON "Alert"("clearedAt");
CREATE INDEX "Alert_key_clearedAt_idx" ON "Alert"("key", "clearedAt");
