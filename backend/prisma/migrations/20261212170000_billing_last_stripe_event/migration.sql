-- Watermark of the last applied Stripe event.created (unix seconds).
-- Older webhooks are ignored so an out-of-order delivery cannot rewind plan/status.

ALTER TABLE "subscriptions"
  ADD COLUMN "lastStripeEventCreated" INTEGER;
