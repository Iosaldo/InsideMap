-- Identity, access and accountability.
--
-- Added together because none of the three is useful alone: a user without a
-- role cannot be authorized, and an action taken without a named actor cannot be
-- audited.

CREATE TYPE "Role" AS ENUM ('OWNER', 'ADMIN', 'OPERATOR', 'ANALYST', 'VIEWER');
CREATE TYPE "MemberStatus" AS ENUM ('ACTIVE', 'INVITED', 'SUSPENDED');
CREATE TYPE "AuditStatus" AS ENUM ('SUCCESS', 'FAILURE', 'DENIED');

CREATE TABLE "users" (
    "id"           TEXT NOT NULL,
    "email"        TEXT NOT NULL,
    "name"         TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "mfaEnabled"   BOOLEAN NOT NULL DEFAULT false,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActiveAt" TIMESTAMP(3),
    "disabledAt"   TIMESTAMP(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- Lower-cased at the application boundary, so a unique index is enough to stop
-- one person holding two accounts that differ only in case.
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

CREATE TABLE "memberships" (
    "id"             TEXT NOT NULL,
    "userId"         TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "role"           "Role" NOT NULL DEFAULT 'VIEWER',
    "team"           TEXT NOT NULL DEFAULT 'Unassigned',
    "status"         "MemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "joinedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- One role per person per organization. Two would make authorization ambiguous,
-- and ambiguity in an authorization decision resolves in the attacker's favour.
CREATE UNIQUE INDEX "memberships_userId_organizationId_key"
    ON "memberships"("userId", "organizationId");
CREATE INDEX "memberships_organizationId_idx" ON "memberships"("organizationId");

CREATE TABLE "refresh_tokens" (
    "id"             TEXT NOT NULL,
    "userId"         TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "tokenHash"      TEXT NOT NULL,
    "familyId"       TEXT NOT NULL,
    "issuedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt"      TIMESTAMP(3) NOT NULL,
    "revokedAt"      TIMESTAMP(3),
    "userAgent"      TEXT,
    "ip"             TEXT,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- The digest is the lookup key, so a leaked database yields no usable session.
CREATE UNIQUE INDEX "refresh_tokens_tokenHash_key" ON "refresh_tokens"("tokenHash");
CREATE INDEX "refresh_tokens_userId_idx" ON "refresh_tokens"("userId");
-- Reuse detection revokes a whole family at once.
CREATE INDEX "refresh_tokens_familyId_idx" ON "refresh_tokens"("familyId");

CREATE TABLE "audit_logs" (
    "id"             TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "timestamp"      BIGINT NOT NULL,
    "actorUserId"    TEXT,
    -- Denormalised on purpose: an audit row must stay readable after the account
    -- it names is disabled or renamed.
    "actorEmail"     TEXT NOT NULL,
    "actorName"      TEXT NOT NULL,
    "action"         TEXT NOT NULL,
    "resourceType"   TEXT NOT NULL,
    "resource"       TEXT NOT NULL,
    "status"         "AuditStatus" NOT NULL,
    "ip"             TEXT,
    "userAgent"      TEXT,
    "metadata"       JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "audit_org_time_id" ON "audit_logs"("organizationId", "timestamp", "id");

ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SET NULL rather than CASCADE: deleting a user must not delete the record of
-- what they did. The denormalised email and name carry the identity forward.
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actorUserId_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
