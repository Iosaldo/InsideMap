-- Lifecycle events (GitHub branch/tag create and delete) are neither a
-- success nor a failure. Detectors skip NEUTRAL when computing error rates.
ALTER TYPE "EventOutcome" ADD VALUE 'NEUTRAL';
