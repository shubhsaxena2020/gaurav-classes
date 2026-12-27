ALTER TABLE attempts ADD COLUMN elapsed_ms jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint
CREATE TABLE practice_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL,
  submitted_at timestamptz,
  question_ids jsonb,
  responses jsonb NOT NULL DEFAULT '{}',
  elapsed_ms jsonb NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE INDEX practice_history_idx ON practice_runs(attempt_id, started_at);
--> statement-breakpoint
CREATE UNIQUE INDEX practice_open_uq ON practice_runs(attempt_id) WHERE submitted_at IS NULL;
--> statement-breakpoint
CREATE TABLE board_reviews (
  batch_id uuid PRIMARY KEY REFERENCES batches(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES branches(id),
  test_question_id uuid NOT NULL REFERENCES test_questions(id) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE board_reviews ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE practice_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON practice_runs, board_reviews FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON practice_runs, board_reviews FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON practice_runs, board_reviews FROM authenticated;
  END IF;
END $$;
