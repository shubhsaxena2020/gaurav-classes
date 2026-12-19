-- R9a: provenance of assistant answers (M1/L2). Idempotent and non-destructive: one new column with a safe default.
-- Existing rows stay false (they were written before the flag existed; the conversation lifecycle already deletes them after 30 days).
ALTER TABLE "ai_chat_messages" ADD COLUMN IF NOT EXISTS "tainted" boolean NOT NULL DEFAULT false;
