ALTER TABLE "User" ADD COLUMN "privilegeRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FleetHotel" ADD COLUMN "supportHeldAt" TIMESTAMP(3),
  ADD COLUMN "supportHoldReason" TEXT, ADD COLUMN "supportEvidenceAt" TIMESTAMP(3);
CREATE INDEX "AuditEvent_at_id_idx" ON "AuditEvent" ("at", "id");
ALTER TABLE "AuditEvent" ADD COLUMN "exportedAt" TIMESTAMP(3);
CREATE INDEX "AuditEvent_outstanding" ON "AuditEvent" ("at", "id") WHERE "exportedAt" IS NULL;
