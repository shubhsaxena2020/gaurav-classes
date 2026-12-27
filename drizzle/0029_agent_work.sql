CREATE TABLE agent_work (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  user_id uuid REFERENCES users(id),
  kind text NOT NULL,
  ref text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(branch_id, kind, ref)
);
--> statement-breakpoint
CREATE INDEX agent_work_user_idx ON agent_work(user_id, kind, created_at);
--> statement-breakpoint
ALTER TABLE agent_work ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON agent_work FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON agent_work FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON agent_work FROM authenticated;
  END IF;
END $$;
