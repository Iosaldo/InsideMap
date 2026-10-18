-- Refresh-token reuse within a short window is two console instances sharing a
-- cookie, not theft. The successor plaintext is stored encrypted so a replay
-- inside that window can be served the same new refresh without rotating again.
ALTER TABLE "sessions" ADD COLUMN "graceRefreshEncrypted" TEXT;
ALTER TABLE "sessions" ADD COLUMN "graceExpiresAt" TIMESTAMP(3);
