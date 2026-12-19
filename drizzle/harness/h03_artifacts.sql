-- WP-03 artifacts. Additive and idempotent (safe on a clean DB and on an upgrade). Not in the drizzle journal: the coordinator integrates it.
CREATE TABLE IF NOT EXISTS harness_artifacts (
  id text PRIMARY KEY,
  owner_actor_id uuid NOT NULL,
  run_id text NOT NULL,
  purpose text NOT NULL,
  sensitivity text NOT NULL,
  acl jsonb NOT NULL,
  tainted boolean NOT NULL DEFAULT false,
  requires jsonb NOT NULL DEFAULT '[]'::jsonb,
  kind text NOT NULL,
  name text NOT NULL,
  bytes integer NOT NULL,
  sha256 text NOT NULL DEFAULT '',
  bucket text NOT NULL,
  storage_key text NOT NULL,
  status text NOT NULL DEFAULT 'reserved',
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  deleted_at timestamptz
);
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS pinned_until timestamptz;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS source_perm text NOT NULL DEFAULT '';
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS content_kind text NOT NULL DEFAULT 'report';
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS source_kind text;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS source_stamp text;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS finalised_at timestamptz;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS swept_at timestamptz;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS effect_key text;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS lease_token text;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS lease_until timestamptz;
CREATE INDEX IF NOT EXISTS harness_artifacts_owner_idx ON harness_artifacts (owner_actor_id, status);
CREATE INDEX IF NOT EXISTS harness_artifacts_purge_idx ON harness_artifacts (status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS harness_artifacts_effect_key ON harness_artifacts (effect_key);

CREATE TABLE IF NOT EXISTS harness_artifact_budget (
  id text PRIMARY KEY,
  retained_bytes bigint NOT NULL DEFAULT 0,
  cap_bytes bigint NOT NULL,
  month_key text NOT NULL DEFAULT '',
  month_bytes bigint NOT NULL DEFAULT 0,
  month_cap_bytes bigint NOT NULL,
  egress_bytes bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Only the retained cap is seeded (plan A.2: 200 MB). Monthly period rows ('m:YYYY-MM') are created on demand from the configured policy.
UPDATE harness_artifacts SET finalised_at = created_at WHERE status = 'ready' AND finalised_at IS NULL;
INSERT INTO harness_artifact_budget (id, cap_bytes, month_cap_bytes)
VALUES ('global', 209715200, 0)
ON CONFLICT (id) DO NOTHING;

-- A mid-month upgrade keeps the usage already counted on the legacy global row: seed the current period row from it (once).
INSERT INTO harness_artifact_budget (id, cap_bytes, month_cap_bytes, month_bytes, month_key)
SELECT 'm:' || to_char(now(), 'YYYY-MM'), 629145600, 629145600, month_bytes, to_char(now(), 'YYYY-MM')
FROM harness_artifact_budget WHERE id = 'global' AND month_bytes > 0 AND month_key = to_char(now(), 'YYYY-MM')
ON CONFLICT (id) DO NOTHING;

-- Deny everything it does not explicitly grant (this packet grants nothing to API roles): drop EVERY existing policy on both tables
-- (including permissive ones from earlier packets), add one RESTRICTIVE deny-all, and revoke every table and column privilege held by
-- anyone except the owner, PUBLIC included.
ALTER TABLE harness_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE harness_artifact_budget ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = current_schema() AND tablename IN ('harness_artifacts', 'harness_artifact_budget') LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, current_schema(), r.tablename);
  END LOOP;
  CREATE POLICY harness_artifacts_deny_all ON harness_artifacts AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  CREATE POLICY harness_artifact_budget_deny_all ON harness_artifact_budget AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  REVOKE ALL ON harness_artifacts, harness_artifact_budget FROM PUBLIC;
  FOR r IN
    SELECT DISTINCT g.grantee, g.table_name FROM information_schema.table_privileges g
    JOIN pg_class c ON c.relname = g.table_name AND c.relnamespace = current_schema()::regnamespace
    WHERE g.table_schema = current_schema() AND g.table_name IN ('harness_artifacts', 'harness_artifact_budget')
      AND g.grantee <> 'PUBLIC' AND g.grantee <> pg_get_userbyid(c.relowner)
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', current_schema(), r.table_name, r.grantee);
  END LOOP;
  FOR r IN
    SELECT DISTINCT g.grantee, g.table_name, g.column_name FROM information_schema.column_privileges g
    JOIN pg_class c ON c.relname = g.table_name AND c.relnamespace = current_schema()::regnamespace
    WHERE g.table_schema = current_schema() AND g.table_name IN ('harness_artifacts', 'harness_artifact_budget')
      AND g.grantee <> 'PUBLIC' AND g.grantee <> pg_get_userbyid(c.relowner)
  LOOP
    EXECUTE format('REVOKE ALL (%I) ON TABLE %I.%I FROM %I', r.column_name, current_schema(), r.table_name, r.grantee);
  END LOOP;
END $$;
