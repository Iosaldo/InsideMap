-- Declarative process descriptors.
--
-- The console needs to group processes by domain, name an owner and route by a
-- slug. None of that is observable from an event stream — it has to be told to
-- the platform — so it belongs on process_configs beside the SLA target.
--
-- Every column is added with a default so the migration is safe against a
-- populated table: existing rows become "Unassigned" rather than null, which
-- keeps the read path free of null-handling for values that are always present
-- going forward.

ALTER TABLE "process_configs"
  ADD COLUMN "slug"        TEXT NOT NULL DEFAULT '',
  ADD COLUMN "domain"      TEXT NOT NULL DEFAULT 'Unassigned',
  ADD COLUMN "owner"       TEXT NOT NULL DEFAULT 'Unassigned',
  ADD COLUMN "ownerTeam"   TEXT NOT NULL DEFAULT 'Unassigned',
  ADD COLUMN "description" TEXT NOT NULL DEFAULT '';

-- Backfill the slug from the scope key (`process:checkout` -> `checkout`), so
-- rows written before this migration are addressable by the console immediately
-- rather than after someone edits each one.
UPDATE "process_configs"
   SET "slug" = regexp_replace("scopeKey", '^[^:]*:', '')
 WHERE "slug" = '';

-- The console resolves a process by slug, so two processes in one organization
-- cannot share one.
CREATE UNIQUE INDEX "process_configs_org_slug" ON "process_configs"("organizationId", "slug");
