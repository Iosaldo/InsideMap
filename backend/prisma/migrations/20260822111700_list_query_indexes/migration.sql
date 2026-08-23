-- CreateIndex
CREATE INDEX "process_configs_organizationId_archivedAt_idx" ON "process_configs"("organizationId", "archivedAt");

-- CreateIndex
CREATE INDEX "simulations_organizationId_createdAt_idx" ON "simulations"("organizationId", "createdAt");
