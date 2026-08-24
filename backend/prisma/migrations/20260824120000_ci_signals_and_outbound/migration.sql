-- Turning received events into something a person sees.
--
-- Two additions, both defaulted so no existing row is rewritten:
--
--   `process_configs.detectionWindowMs` — how much history detection considers
--   for one scope. Null keeps the platform default of five minutes, which suits
--   a transactional stream; a CI pipeline produces a handful of runs an hour and
--   is provisioned with six.
--
--   `webhook_endpoints.format` / `name` / `consecutiveFailures` — a Slack
--   incoming webhook renders `{text}` and a Teams one a MessageCard, so a single
--   body would be unreadable in both; `consecutiveFailures` is what moves a
--   destination to FAILING instead of retrying a dead endpoint forever.

-- CreateEnum
CREATE TYPE "WebhookFormat" AS ENUM ('GENERIC', 'SLACK', 'TEAMS');

-- AlterTable
ALTER TABLE "process_configs" ADD COLUMN     "detectionWindowMs" INTEGER;

-- AlterTable
ALTER TABLE "webhook_endpoints" ADD COLUMN     "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "format" "WebhookFormat" NOT NULL DEFAULT 'GENERIC',
ADD COLUMN     "name" TEXT NOT NULL DEFAULT '';
