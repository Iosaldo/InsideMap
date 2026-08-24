-- Provider tokens for integrations connected by authorization.
--
-- Kept off `integrations` so that row stays safe to return to the console
-- wholesale, and off `api_keys` because that table holds one-way hashes of
-- credentials presented *to* us, while these are presented *by* us and must
-- therefore be decryptable. Values are AES-256-GCM ciphertext written by
-- PrismaIntegrationCredentialRepository; nothing here is ever stored in clear.

-- CreateTable
CREATE TABLE "integration_credentials" (
    "id" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT,
    "expiresAt" TIMESTAMP(3),
    "scopes" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_credentials_integrationId_key" ON "integration_credentials"("integrationId");

-- AddForeignKey: cascade, so removing an integration takes its token with it
-- rather than leaving a decryptable credential behind with nothing to revoke it.
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
