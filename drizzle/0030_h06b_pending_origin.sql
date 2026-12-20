-- WP-06b: what a stored assistant card is bound to (turn, step, tool call, field provenance, live-object version), sealed to the row.
-- Additive and idempotent: one nullable column. Cards without it (prepared before this migration, 10 minute lifetime) are refused at Confirm. Journal migration 0030 (plan A.4).
ALTER TABLE "ai_pending_actions" ADD COLUMN IF NOT EXISTS "origin" jsonb;
