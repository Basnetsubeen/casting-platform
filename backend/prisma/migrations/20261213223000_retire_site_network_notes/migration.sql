-- Remove the two reference-only fields from the property record.
-- Other rows hold independent settings (IPTV, wireless, PMS and more).
UPDATE "SiteConfig"
SET "payload" = "payload" - 'managementNetwork' - 'iptvNetwork',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'default' AND jsonb_typeof("payload") = 'object'
  AND ("payload" ? 'managementNetwork' OR "payload" ? 'iptvNetwork');
