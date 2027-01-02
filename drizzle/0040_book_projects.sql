CREATE TABLE book_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  thread text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'running',
  data jsonb NOT NULL,
  files jsonb,
  lease uuid,
  expires timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX book_projects_running ON book_projects(user_id) WHERE status = 'running';
--> statement-breakpoint
CREATE INDEX book_projects_owner ON book_projects(user_id, created_at);
--> statement-breakpoint
ALTER TABLE book_projects ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON book_projects FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON book_projects FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON book_projects FROM authenticated;
  END IF;
END $$;
