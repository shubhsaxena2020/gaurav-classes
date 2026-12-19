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
INSERT INTO harness_artifact_budget (id, cap_bytes, month_cap_bytes)
VALUES ('global', 209715200, 0)
ON CONFLICT (id) DO NOTHING;

-- Deny-all. RESTRICTIVE policies AND with any other policy that already exists; PUBLIC, anon and authenticated lose every table privilege.
ALTER TABLE harness_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE harness_artifact_budget ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = current_schema() AND tablename = 'harness_artifacts' AND policyname = 'harness_artifacts_deny_all') THEN
    CREATE POLICY harness_artifacts_deny_all ON harness_artifacts AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = current_schema() AND tablename = 'harness_artifact_budget' AND policyname = 'harness_artifact_budget_deny_all') THEN
    CREATE POLICY harness_artifact_budget_deny_all ON harness_artifact_budget AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  END IF;
  REVOKE ALL ON harness_artifacts, harness_artifact_budget FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON harness_artifacts, harness_artifact_budget FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON harness_artifacts, harness_artifact_budget FROM authenticated;
  END IF;
END $$;
