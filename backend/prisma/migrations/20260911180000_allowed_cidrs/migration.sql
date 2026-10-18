-- IP allowlists that bind console sessions and first-party API keys.
-- Empty array means unrestricted. Inbound provider webhooks are never checked
-- against this list.

ALTER TABLE "organization_settings" ADD COLUMN "allowedCidrs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
