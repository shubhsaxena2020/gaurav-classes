-- R7: the product is one centre ("Namak Factory"). Non-destructive and idempotent: the oldest live branch is kept and renamed,
-- every row of every other branch is re-pointed to it, and the other branches are only marked inactive (never deleted).
-- Unique constraints that could collide when two branches merge are resolved deterministically and each change is written to audit_log
-- (action "centre.merge"): batch names get " (CODE)" appended, receipt numbers of a merged branch are offset past the kept branch's
-- highest number (the old label is kept in the payment note), same-day cash closes and daily collection rows are summed (the removed
-- row is stored in the audit details), duplicate question fingerprints get ":CODE" appended. Re-running changes nothing.
DO $$
DECLARE
  survivor uuid;
  b record;
  r record;
  t record;
  cand text;
  k int;
  off int;
  moved int;
  total_moved int;
  changes jsonb;
  survivor_prefix text;
BEGIN
  SELECT id, coalesce(nullif(receipt_prefix, ''), 'RC') INTO survivor, survivor_prefix
    FROM branches WHERE deleted_at IS NULL ORDER BY active DESC, created_at ASC, id ASC LIMIT 1;
  IF survivor IS NULL THEN RETURN; END IF;

  UPDATE branches SET name = 'Namak Factory', updated_at = now() WHERE id = survivor AND name <> 'Namak Factory';
  UPDATE branches SET active = true, updated_at = now() WHERE id = survivor AND NOT active;

  FOR b IN SELECT id, code, name, receipt_prefix FROM branches WHERE id <> survivor ORDER BY created_at ASC, id ASC LOOP
    changes := '[]'::jsonb;
    total_moved := 0;

    -- 1. batch names are unique per branch: rename the moving batch when the kept branch already has that name.
    FOR r IN SELECT id, name FROM batches WHERE branch_id = b.id ORDER BY created_at ASC, id ASC LOOP
      IF EXISTS (SELECT 1 FROM batches WHERE branch_id = survivor AND name = r.name) THEN
        cand := r.name || ' (' || b.code || ')';
        k := 1;
        -- R9: the new name must be free in the kept branch AND in the branch being moved (it may already hold a batch called e.g. "X (KP)").
        WHILE EXISTS (SELECT 1 FROM batches WHERE branch_id IN (survivor, b.id) AND name = cand AND id <> r.id) LOOP
          k := k + 1;
          cand := r.name || ' (' || b.code || ' ' || k || ')';
        END LOOP;
        UPDATE batches SET name = cand WHERE id = r.id;
        changes := changes || jsonb_build_object('table', 'batches', 'id', r.id, 'old', r.name, 'new', cand);
      END IF;
    END LOOP;

    -- 2. receipt numbers are unique per branch: when they overlap, offset the whole merged series past the kept branch's highest number.
    IF EXISTS (SELECT 1 FROM payments p JOIN payments q ON q.branch_id = survivor AND q.receipt_no = p.receipt_no WHERE p.branch_id = b.id) THEN
      SELECT coalesce(max(receipt_no), 0) INTO off FROM payments WHERE branch_id = survivor;
      UPDATE payments SET receipt_no = -receipt_no WHERE branch_id = b.id;
      UPDATE payments
         SET receipt_no = -receipt_no + off,
             note = left(trim(both ' ' from note || ' [was ' || coalesce(nullif(b.receipt_prefix, ''), 'RC') || '-' || lpad((-receipt_no)::text, 5, '0') || ' at ' || b.name || ']'), 500)
       WHERE branch_id = b.id;
      changes := changes || jsonb_build_object('table', 'payments', 'receiptOffset', off);
    END IF;

    -- 3. one cash close per branch and day: same-day closes are summed into the kept row, the other row is stored in the audit details.
    FOR r IN SELECT c.id, c.close_date, c.expected_paise, c.counted_paise, to_jsonb(c) AS row_json
               FROM cash_closes c WHERE c.branch_id = b.id AND EXISTS (SELECT 1 FROM cash_closes s WHERE s.branch_id = survivor AND s.close_date = c.close_date) LOOP
      UPDATE cash_closes SET expected_paise = expected_paise + r.expected_paise, counted_paise = counted_paise + r.counted_paise,
             note = left(trim(both ' ' from note || ' [merged close from ' || b.name || ']'), 500)
       WHERE branch_id = survivor AND close_date = r.close_date;
      DELETE FROM cash_closes WHERE id = r.id;
      changes := changes || jsonb_build_object('table', 'cash_closes', 'merged', r.row_json);
    END LOOP;

    -- 4. daily collections summary: one row per branch, day and mode; sum the colliding rows.
    FOR r IN SELECT d.day, d.mode, d.receipts, d.received_paise, d.refunds, d.refunded_paise, to_jsonb(d) AS row_json
               FROM collections_daily d WHERE d.branch_id = b.id AND EXISTS (SELECT 1 FROM collections_daily s WHERE s.branch_id = survivor AND s.day = d.day AND s.mode = d.mode) LOOP
      UPDATE collections_daily SET receipts = receipts + r.receipts, received_paise = received_paise + r.received_paise,
             refunds = refunds + r.refunds, refunded_paise = refunded_paise + r.refunded_paise
       WHERE branch_id = survivor AND day = r.day AND mode = r.mode;
      DELETE FROM collections_daily WHERE branch_id = b.id AND day = r.day AND mode = r.mode;
      changes := changes || jsonb_build_object('table', 'collections_daily', 'merged', r.row_json);
    END LOOP;
    UPDATE collections_daily SET branch_id = survivor WHERE branch_id = b.id;

    -- 5. AI question bank fingerprints are unique per branch.
    UPDATE ai_bank_questions q SET fingerprint = q.fingerprint || ':' || b.code
     WHERE q.branch_id = b.id AND EXISTS (SELECT 1 FROM ai_bank_questions s WHERE s.branch_id = survivor AND s.fingerprint = q.fingerprint);

    -- 6. per-branch settings keyed by branch: the kept branch's own values win; only missing ones are adopted.
    UPDATE ai_switches SET branch_id = survivor WHERE branch_id = b.id AND NOT EXISTS (SELECT 1 FROM ai_switches s WHERE s.branch_id = survivor AND s.feature = ai_switches.feature);
    UPDATE branch_contacts SET branch_id = survivor WHERE branch_id = b.id AND NOT EXISTS (SELECT 1 FROM branch_contacts s WHERE s.branch_id = survivor);
    INSERT INTO user_branches (user_id, branch_id) SELECT user_id, survivor FROM user_branches WHERE branch_id = b.id ON CONFLICT DO NOTHING;
    DELETE FROM user_branches WHERE branch_id = b.id;

    -- 7. every other table with a branch_id column (the audit log is history and stays as written).
    FOR t IN
      SELECT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
       WHERE c.table_schema = 'public' AND c.column_name = 'branch_id'
         AND c.table_name NOT IN ('branches', 'audit_log', 'user_branches', 'branch_counters', 'ai_switches', 'branch_contacts', 'collections_daily')
       ORDER BY c.table_name
    LOOP
      EXECUTE format('UPDATE %I SET branch_id = $1 WHERE branch_id = $2', t.table_name) USING survivor, b.id;
      GET DIAGNOSTICS moved = ROW_COUNT;
      total_moved := total_moved + moved;
    END LOOP;

    UPDATE branches SET active = false, updated_at = now() WHERE id = b.id AND active;

    IF total_moved > 0 OR jsonb_array_length(changes) > 0 THEN
      INSERT INTO audit_log (user_name, branch_id, action, entity, entity_id, details)
      VALUES ('System (R7 migration)', survivor, 'centre.merge', 'branch', b.id::text,
              jsonb_build_object('from', b.name, 'fromCode', b.code, 'into', 'Namak Factory', 'rowsMoved', total_moved, 'changes', changes));
    END IF;
  END LOOP;

  -- The kept branch's receipt counter must continue after the highest receipt number now in it.
  INSERT INTO branch_counters (branch_id, kind, value)
  SELECT survivor, 'receipt', coalesce(max(receipt_no), 0) FROM payments WHERE branch_id = survivor
  ON CONFLICT (branch_id, kind) DO UPDATE SET value = greatest(branch_counters.value, EXCLUDED.value);
END $$;
