-- Inbound webhook rotation keeps the previous secret for a grace window so a
-- provider still signing with the old value is not dropped mid-switch.
ALTER TABLE "api_keys" ADD COLUMN "webhookSecretPrevious" TEXT;
ALTER TABLE "api_keys" ADD COLUMN "webhookSecretPreviousExpiresAt" TIMESTAMP(3);
