CREATE TABLE IF NOT EXISTS "plan_answers" (
  "branch_id" uuid NOT NULL REFERENCES "branches"("id"),
  "question" text NOT NULL,
  "answer" text NOT NULL,
  "note" text NOT NULL,
  "later" boolean NOT NULL,
  "confirmed" boolean NOT NULL,
  "saved_by" uuid NOT NULL REFERENCES "users"("id"),
  "saved_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("branch_id", "question")
);
--> statement-breakpoint
ALTER TABLE "plan_answers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.plan_answers FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.plan_answers FROM authenticated';
  END IF;
END $$;
