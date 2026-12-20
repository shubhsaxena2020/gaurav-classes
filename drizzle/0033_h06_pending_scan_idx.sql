-- WP-06b round 8: indexes for the bounded global scans over stored assistant cards (generation reconcile, the 7-day abandoned-card sweep, the 30-day delete).
-- Additive and idempotent: two indexes, no data change. Journal migration 0033.
CREATE INDEX IF NOT EXISTS "ai_pending_actions_created_idx" ON "ai_pending_actions" ("created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_pending_actions_open_created_idx" ON "ai_pending_actions" ("created_at") WHERE "status" IN ('running', 'unknown');
