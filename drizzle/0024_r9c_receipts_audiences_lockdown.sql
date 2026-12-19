-- R9 (agent c): issued receipt labels, preserved audiences, refund idempotency, cash-close coverage, Data API lockdown.
-- Non-destructive and idempotent. Runs after 0021 (the single-centre merge) and repairs what that merge flattened, using the history it kept:
-- audit_log rows are never rewritten by 0021, so the branch a payment, notice, win or cash close originally belonged to is still there.
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "issued_branch_id" uuid,
  ADD COLUMN IF NOT EXISTS "issued_prefix" text DEFAULT '' NOT NULL,
  ADD COLUMN IF NOT EXISTS "issued_no" integer,
  ADD COLUMN IF NOT EXISTS "issued_label" text DEFAULT '' NOT NULL,
  ADD COLUMN IF NOT EXISTS "issued_fee_paise" integer,
  ADD COLUMN IF NOT EXISTS "issued_balance_paise" integer;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_issued_label_idx" ON "payments" USING btree ("issued_label") WHERE "issued_label" <> '';
--> statement-breakpoint
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "idempotency_key" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "refunds_idempotency_uq" ON "refunds" USING btree ("idempotency_key") WHERE "idempotency_key" is not null;
--> statement-breakpoint
ALTER TABLE "cash_closes" ADD COLUMN IF NOT EXISTS "coverage" text DEFAULT 'centre' NOT NULL,
  ADD COLUMN IF NOT EXISTS "coverage_branch_id" uuid;
--> statement-breakpoint
ALTER TABLE "announcements" ADD COLUMN IF NOT EXISTS "audience_frozen" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "frozen_branch_id" uuid;
--> statement-breakpoint
ALTER TABLE "wins" ADD COLUMN IF NOT EXISTS "audience_frozen" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "frozen_branch_id" uuid;
--> statement-breakpoint
ALTER TABLE "report_exports" ADD COLUMN IF NOT EXISTS "scope_snapshot" jsonb;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION payments_issued_label_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  pfx text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.issued_label = '' THEN
      SELECT coalesce(nullif(receipt_prefix, ''), 'RC') INTO pfx FROM branches WHERE id = NEW.branch_id;
      pfx := coalesce(pfx, 'RC');
      NEW.issued_branch_id := coalesce(NEW.issued_branch_id, NEW.branch_id);
      NEW.issued_prefix := pfx;
      NEW.issued_no := coalesce(NEW.issued_no, NEW.receipt_no);
      NEW.issued_label := pfx || '-' || CASE WHEN length(NEW.issued_no::text) >= 5 THEN NEW.issued_no::text ELSE lpad(NEW.issued_no::text, 5, '0') END;
    END IF;
  ELSIF OLD.issued_label <> '' AND (NEW.issued_label IS DISTINCT FROM OLD.issued_label OR NEW.issued_prefix IS DISTINCT FROM OLD.issued_prefix
        OR NEW.issued_no IS DISTINCT FROM OLD.issued_no OR NEW.issued_branch_id IS DISTINCT FROM OLD.issued_branch_id) THEN
    RAISE EXCEPTION 'the issued receipt label of a payment never changes';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS payments_issued_label_trg ON payments;
--> statement-breakpoint
CREATE TRIGGER payments_issued_label_trg BEFORE INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION payments_issued_label_guard();
--> statement-breakpoint
DO $backfill$
DECLARE
  cutover timestamptz;
  n_ann_frozen int := 0;
  n_ann_audience int := 0;
  n_win_frozen int := 0;
  n_close int := 0;
  n_export int := 0;
BEGIN
  SELECT min(created_at) INTO cutover FROM audit_log WHERE action = 'centre.merge';

  -- 1. Receipt labels exactly as they were first issued. Source 1: the payment.record audit row (written at issue, never rewritten by 0021):
  --    its branch gives the prefix and its details the number. Source 2: the "[was PREFIX-NNNNN at ...]" suffix 0021 appended when it renumbered.
  --    Source 3 (no history left): what the row shows today.
  UPDATE payments p SET
         issued_branch_id = a.branch_id,
         issued_prefix = coalesce(nullif(b.receipt_prefix, ''), 'RC'),
         issued_no = a.rno,
         issued_label = coalesce(nullif(b.receipt_prefix, ''), 'RC') || '-' || CASE WHEN length(a.rno::text) >= 5 THEN a.rno::text ELSE lpad(a.rno::text, 5, '0') END
    FROM (SELECT DISTINCT ON (entity_id) entity_id, branch_id, (details->>'receiptNo')::int AS rno
            FROM audit_log
           WHERE action = 'payment.record' AND branch_id IS NOT NULL AND details->>'receiptNo' ~ '^[0-9]{1,9}$'
           ORDER BY entity_id, created_at ASC) a
    JOIN branches b ON b.id = a.branch_id
   WHERE p.issued_label = '' AND a.entity_id = p.id::text;

  UPDATE payments p SET
         issued_branch_id = p.branch_id,
         issued_prefix = split_part((regexp_match(p.note, '\[was ([A-Za-z0-9]{1,8}-[0-9]{5,9}) at '))[1], '-', 1),
         issued_no = split_part((regexp_match(p.note, '\[was ([A-Za-z0-9]{1,8}-[0-9]{5,9}) at '))[1], '-', 2)::int,
         issued_label = (regexp_match(p.note, '\[was ([A-Za-z0-9]{1,8}-[0-9]{5,9}) at '))[1]
   WHERE p.issued_label = '' AND p.note ~ '\[was [A-Za-z0-9]{1,8}-[0-9]{5,9} at ';

  UPDATE payments p SET
         issued_branch_id = p.branch_id,
         issued_prefix = coalesce(nullif(b.receipt_prefix, ''), 'RC'),
         issued_no = p.receipt_no,
         issued_label = coalesce(nullif(b.receipt_prefix, ''), 'RC') || '-' || CASE WHEN length(p.receipt_no::text) >= 5 THEN p.receipt_no::text ELSE lpad(p.receipt_no::text, 5, '0') END
    FROM branches b
   WHERE b.id = p.branch_id AND p.issued_label = '';

  -- Everything below concerns rows written BEFORE the single-centre merge, and runs once (a marker row in audit_log).
  IF cutover IS NULL OR EXISTS (SELECT 1 FROM audit_log WHERE action = 'r9c.preserve') THEN RETURN; END IF;

  -- 2. Notices addressed to one branch's families stay with the families they were sent to. The notification rows written when the notice was
  --    posted are that audience. The family views only show a frozen notice to a family that has such a row; with none it is staff only until an
  --    admin republishes it. Batch notices keep their batch (membership did not move), all-branch notices are already centre-wide.
  UPDATE announcements a SET audience_frozen = true,
         frozen_branch_id = coalesce((SELECT l.branch_id FROM audit_log l WHERE l.action = 'announcement.create' AND l.entity_id = a.id::text ORDER BY l.created_at ASC LIMIT 1), a.branch_id)
   WHERE a.branch_id IS NOT NULL AND a.batch_id IS NULL AND a.created_at <= cutover AND NOT a.audience_frozen;
  GET DIAGNOSTICS n_ann_frozen = ROW_COUNT;
  SELECT count(*) INTO n_ann_audience FROM announcements a
   WHERE a.audience_frozen AND EXISTS (SELECT 1 FROM notification_events e JOIN notification_recipients r ON r.event_id = e.id WHERE e.announcement_id = a.id);

  -- 3. Wins that identify a student (name shown with consent, or a photo) and are not on the public page were shown to one branch's families. Nothing
  --    records which families, so they are staff only until an admin republishes them.
  UPDATE wins w SET audience_frozen = true,
         frozen_branch_id = coalesce((SELECT l.branch_id FROM audit_log l WHERE l.action = 'win.post' AND l.entity_id = w.id::text ORDER BY l.created_at ASC LIMIT 1), w.branch_id)
   WHERE w.branch_id IS NOT NULL AND NOT w.show_public AND (w.show_name OR w.photo_storage_key <> '') AND w.created_at <= cutover AND NOT w.audience_frozen;
  GET DIAGNOSTICS n_win_frozen = ROW_COUNT;

  -- 4. Cash closes written before the merge covered one former branch (or, when 0021 summed two, both). They keep blocking back-dated posting on
  --    that day exactly as before, but are labelled so nobody reads them as a centre-wide count.
  UPDATE cash_closes c SET
         coverage = CASE WHEN c.note LIKE '%[merged close from %' THEN 'legacy_merged' ELSE 'legacy_branch' END,
         coverage_branch_id = coalesce((SELECT l.branch_id FROM audit_log l WHERE l.action = 'cash.close' AND l.entity_id = c.id::text ORDER BY l.created_at ASC LIMIT 1), c.branch_id)
   WHERE c.created_at <= cutover AND c.coverage = 'centre';
  GET DIAGNOSTICS n_close = ROW_COUNT;

  -- 5. Report exports still queued when the centre merged were planned against the old branches: fail them so the person asks again
  --    (a job that wakes up later finds a non-queued row and does nothing).
  UPDATE report_exports SET status = 'failed', finished_at = now(),
         error = 'Requested before the centre was merged into one. Please ask for this report again.'
   WHERE status = 'queued' AND created_at <= cutover;
  GET DIAGNOSTICS n_export = ROW_COUNT;

  INSERT INTO audit_log (user_name, action, entity, entity_id, details)
  VALUES ('System (R9 migration)', 'r9c.preserve', 'centre', '', jsonb_build_object(
    'cutover', cutover, 'announcementsFrozen', n_ann_frozen, 'announcementsWithRecipientAudience', n_ann_audience,
    'winsFrozen', n_win_frozen, 'cashClosesLabelled', n_close, 'queuedExportsFailed', n_export));
END
$backfill$;
--> statement-breakpoint
DO $lockdown$
DECLARE
  t record;
  f record;
  api_roles text[];
  r text;
  grantees text;
BEGIN
  SELECT coalesce(array_agg(rolname::text ORDER BY rolname), '{}') INTO api_roles FROM pg_roles WHERE rolname IN ('anon', 'authenticated');

  FOR t IN SELECT n.nspname, c.relname, c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity LOOP
    -- R14 (RI-01): a table this role does not own (and is not a member of the owner of) cannot be altered. Skip it with a warning that names it; the read-only gate
    -- (checkDataApi) then fails with the owner's name, so the release stops with a clear instruction instead of aborting half-way through a migration.
    IF NOT pg_has_role(current_user, t.relowner, 'USAGE') THEN
      RAISE WARNING 'lockdown: % is owned by %, not by %; row level security was not switched on', format('%I.%I', t.nspname, t.relname), pg_get_userbyid(t.relowner), current_user;
      CONTINUE;
    END IF;
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', t.nspname, t.relname);
  END LOOP;

  IF cardinality(api_roles) = 0 THEN RETURN; END IF;
  SELECT string_agg(quote_ident(x), ', ') INTO grantees FROM unnest(api_roles) AS x;

  BEGIN EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %s', grantees); EXCEPTION WHEN insufficient_privilege THEN RAISE WARNING 'lockdown: some table grants could not be revoked by %', current_user; END;
  BEGIN EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %s', grantees); EXCEPTION WHEN insufficient_privilege THEN RAISE WARNING 'lockdown: some sequence grants could not be revoked by %', current_user; END;
  BEGIN EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM %s', grantees); EXCEPTION WHEN invalid_schema_name THEN NULL; END;
  FOREACH r IN ARRAY ARRAY['PUBLIC'] || api_roles LOOP
    FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP
      BEGIN
        IF r = 'PUBLIC' THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
        ELSE EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f.sig, r); END IF;
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
  END LOOP;

  -- Tables, sequences and functions created later must not be handed to the API roles either (current role, and the usual Supabase owners).
  FOREACH r IN ARRAY ARRAY[current_user::text, 'postgres', 'supabase_admin'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      BEGIN
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM %s', r, grantees);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %s', r, grantees);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %s', r, grantees);
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END IF;
  END LOOP;

  -- Best effort (needs a role allowed to create event triggers, which Supabase's postgres role may not be): switch row level security on for every table created
  -- later, even outside this repo's migrations. Where it is not allowed, scripts/migrate.ts re-applies this block after every run and fails the release if anything is open.
  BEGIN
    EXECUTE $fn$CREATE OR REPLACE FUNCTION public.r9_rls_on_new_tables() RETURNS event_trigger LANGUAGE plpgsql AS $body$
      DECLARE c record;
      BEGIN
        FOR c IN SELECT object_identity FROM pg_event_trigger_ddl_commands() WHERE command_tag = 'CREATE TABLE' AND schema_name = 'public' LOOP
          EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', c.object_identity);
        END LOOP;
      END $body$ $fn$;
    EXECUTE 'REVOKE ALL ON FUNCTION public.r9_rls_on_new_tables() FROM PUBLIC';
    IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'r9_rls_on_new_tables') THEN
      EXECUTE 'CREATE EVENT TRIGGER r9_rls_on_new_tables ON ddl_command_end WHEN TAG IN (''CREATE TABLE'') EXECUTE FUNCTION public.r9_rls_on_new_tables()';
    END IF;
  EXCEPTION WHEN insufficient_privilege OR feature_not_supported OR undefined_function THEN NULL;
  END;
END
$lockdown$;
