-- R9b: assistant confirmation integrity (H5, M2, M4) and durable sign-in throttling (M9). Idempotent and non-destructive.

-- Each pending card remembers the access it was prepared under (role, branches, credential version) and the state of the object it showed.
ALTER TABLE "ai_pending_actions" ADD COLUMN IF NOT EXISTS "auth_rev" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "ai_pending_actions" ADD COLUMN IF NOT EXISTS "binding" text DEFAULT '' NOT NULL;
--> statement-breakpoint
-- The access each user's stored assistant chat belongs to. A change in it ends the chat and its open cards (M4).
CREATE TABLE IF NOT EXISTS "ai_user_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"auth_rev" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Durable failed-sign-in counters per normalised account and per IP (M9). One atomic upsert per failure.
CREATE TABLE IF NOT EXISTS "auth_throttle" (
	"key" text PRIMARY KEY NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"window_start" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Cutover: cards prepared before this migration carry no access revision and may name an archived branch. They are cancelled and their payload emptied
-- (a card lives ten minutes; the person asks again). The stored chat is cleared once, by ai_user_state having no row for anyone yet.
UPDATE "ai_pending_actions" SET "status" = 'cancelled', "payload" = '{}'::jsonb WHERE "status" = 'pending' AND "auth_rev" = '';
--> statement-breakpoint
-- An AI switch left on for an archived branch is switched off (kept as a row, so history and a later un-archive still make sense).
UPDATE "ai_switches" SET "enabled" = false WHERE "enabled" = true AND "branch_id" IN (SELECT "id" FROM "branches" WHERE "active" = false);
--> statement-breakpoint
-- Supabase Data API lockdown for the two new tables: RLS on with no policies (deny-all) and anon/authenticated revoked, in this same migration.
ALTER TABLE "ai_user_state" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "auth_throttle" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.ai_user_state, public.auth_throttle FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.ai_user_state, public.auth_throttle FROM authenticated';
  END IF;
END $$;
