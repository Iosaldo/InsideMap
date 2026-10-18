-- Commercial plans: Free / Starter / Growth / Enterprise.
-- Existing rows map TRIAL → FREE, BUSINESS → STARTER. ENTERPRISE stays.

CREATE TYPE "Plan_new" AS ENUM ('FREE', 'STARTER', 'GROWTH', 'ENTERPRISE');

ALTER TABLE "organizations" ALTER COLUMN "plan" DROP DEFAULT;

ALTER TABLE "organizations"
  ALTER COLUMN "plan" TYPE "Plan_new"
  USING (
    CASE "plan"::text
      WHEN 'TRIAL' THEN 'FREE'
      WHEN 'BUSINESS' THEN 'STARTER'
      WHEN 'ENTERPRISE' THEN 'ENTERPRISE'
      ELSE 'FREE'
    END
  )::"Plan_new";

DROP TYPE "Plan";

ALTER TYPE "Plan_new" RENAME TO "Plan";

ALTER TABLE "organizations" ALTER COLUMN "plan" SET DEFAULT 'FREE';

CREATE TYPE "SubscriptionStatus" AS ENUM (
  'TRIALING',
  'ACTIVE',
  'PAST_DUE',
  'CANCELED',
  'INCOMPLETE',
  'INCOMPLETE_EXPIRED',
  'UNPAID'
);

CREATE TYPE "BillingProvider" AS ENUM ('NONE', 'STRIPE', 'CONTRACT');

CREATE TYPE "BillingInterval" AS ENUM ('MONTH', 'YEAR');

CREATE TABLE "subscriptions" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "plan" "Plan" NOT NULL,
  "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
  "billingProvider" "BillingProvider" NOT NULL DEFAULT 'NONE',
  "interval" "BillingInterval" NOT NULL DEFAULT 'MONTH',
  "externalCustomerId" TEXT,
  "externalSubscriptionId" TEXT,
  "currentPeriodStart" TIMESTAMP(3),
  "currentPeriodEnd" TIMESTAMP(3),
  "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  "trialEndsAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "subscriptions_organizationId_key" ON "subscriptions"("organizationId");
CREATE UNIQUE INDEX "subscriptions_externalSubscriptionId_key" ON "subscriptions"("externalSubscriptionId");
CREATE INDEX "subscriptions_externalCustomerId_idx" ON "subscriptions"("externalCustomerId");

ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "entitlement_overrides" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "numberValue" BIGINT,
  "boolValue" BOOLEAN,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "entitlement_overrides_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "entitlement_overrides_organizationId_key_key"
  ON "entitlement_overrides"("organizationId", "key");

ALTER TABLE "entitlement_overrides"
  ADD CONSTRAINT "entitlement_overrides_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "billing_webhook_events" (
  "id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "billing_webhook_events_pkey" PRIMARY KEY ("id")
);

INSERT INTO "subscriptions" ("id", "organizationId", "plan", "status", "billingProvider", "interval", "createdAt", "updatedAt")
SELECT
  'sub_' || "id",
  "id",
  "plan",
  'ACTIVE',
  CASE WHEN "plan" = 'ENTERPRISE' THEN 'CONTRACT'::"BillingProvider" ELSE 'NONE'::"BillingProvider" END,
  'MONTH',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "organizations"
WHERE NOT EXISTS (
  SELECT 1 FROM "subscriptions" s WHERE s."organizationId" = "organizations"."id"
);
