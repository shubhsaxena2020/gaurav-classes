-- R9d: (H4) AI review state lives on the test's own question snapshot, tied to a digest of the exact content a person approved;
-- (M6/M7) a job row per test generation: per-user and centre-wide budgets are reserved atomically, and a work id makes a retry reuse the job.
-- Additive, idempotent and non-destructive. The backfill runs only the first time (when the new column is created).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'test_questions' AND column_name = 'ai_flagged') THEN
    ALTER TABLE test_questions ADD COLUMN ai_flagged boolean NOT NULL DEFAULT false;
    ALTER TABLE test_questions ADD COLUMN IF NOT EXISTS reviewed_digest text;
    -- A snapshot of a question the generator ever doubted (it keeps its reasons even after the shared flag was cleared) needs review.
    UPDATE test_questions tq SET ai_flagged = true
      FROM ai_question_meta m
      WHERE m.question_id = tq.question_id AND jsonb_typeof(m.flag_reasons) = 'array' AND jsonb_array_length(m.flag_reasons) > 0;
    -- Tests already out of draft keep the approval they had (marker "legacy"); a draft whose shared flag was cleared must be looked at again,
    -- because that flag may have been cleared on another test's copy. Any edit of a snapshot replaces the marker with a real digest.
    UPDATE test_questions tq SET reviewed_digest = 'legacy'
      FROM ai_question_meta m, tests t
      WHERE m.question_id = tq.question_id AND t.id = tq.test_id AND tq.ai_flagged AND NOT m.flagged AND t.status <> 'draft';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "ai_question_meta" ADD COLUMN IF NOT EXISTS "reviewed_digest" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL REFERENCES "branches"("id"),
	"user_id" uuid NOT NULL,
	"kind" text DEFAULT 'generate_test' NOT NULL,
	"work_id" uuid,
	"status" text DEFAULT 'running' NOT NULL,
	"used_web" boolean DEFAULT false NOT NULL,
	"run_id" uuid,
	"test_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_jobs_created_idx" ON "ai_jobs" USING btree ("created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_jobs_user_idx" ON "ai_jobs" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_jobs_work_uq" ON "ai_jobs" USING btree ("user_id","work_id");
--> statement-breakpoint
ALTER TABLE "ai_jobs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.ai_jobs FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.ai_jobs FROM authenticated';
  END IF;
END $$;
