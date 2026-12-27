ALTER TABLE registration_requests ADD COLUMN source text;
--> statement-breakpoint
CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  recorded_by uuid NOT NULL REFERENCES users(id),
  spent_on date NOT NULL,
  purpose text NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  created_at timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE offline_marks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES batches(id),
  student_id uuid NOT NULL REFERENCES students(id),
  recorded_by uuid NOT NULL REFERENCES users(id),
  taken_on date NOT NULL,
  test text NOT NULL,
  score integer NOT NULL,
  maximum integer NOT NULL CHECK (maximum > 0 AND score BETWEEN 0 AND maximum),
  created_at timestamptz DEFAULT now() NOT NULL,
  UNIQUE(batch_id, student_id, taken_on, test)
);
