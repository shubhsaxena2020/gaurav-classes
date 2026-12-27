-- Preserve historical duplicate postings. New payments always participate in the index.
ALTER TABLE store_orders ADD COLUMN legacy_duplicate boolean NOT NULL DEFAULT false;
--> statement-breakpoint
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY branch_id, upper(trim(utr)) ORDER BY created_at, id) AS n
  FROM store_orders WHERE mode = 'upi' AND trim(utr) <> '' AND status NOT IN ('New', 'Cancelled')
)
UPDATE store_orders SET legacy_duplicate = true WHERE id IN (SELECT id FROM ranked WHERE n > 1);
--> statement-breakpoint
CREATE UNIQUE INDEX store_settled_utr ON store_orders(branch_id, upper(trim(utr)))
  WHERE mode = 'upi' AND trim(utr) <> '' AND status NOT IN ('New', 'Cancelled') AND NOT legacy_duplicate;
--> statement-breakpoint
ALTER TABLE store_orders ADD COLUMN checkout_hash text;
--> statement-breakpoint
ALTER TABLE tests ADD COLUMN rehearsal_of uuid;
--> statement-breakpoint
ALTER TABLE live_classes ADD COLUMN rehearsal_of uuid;
--> statement-breakpoint
ALTER TABLE attendance_sheets ADD COLUMN purchase_ids jsonb NOT NULL DEFAULT '[]';
--> statement-breakpoint
-- Reconstruct pre-migration live rosters from postings at confirmation, including subsequently refunded sales.
UPDATE attendance_sheets sh SET purchase_ids = coalesce((
  SELECT jsonb_agg(DISTINCT b.student_id)
  FROM store_bills b WHERE b.branch_id = sh.branch_id AND b.student_id IS NOT NULL
    AND b.issued_on <= sh.sheet_date AND b.created_at <= lc.confirmed_at
    AND b.lines @> jsonb_build_array(jsonb_build_object('batchId', sh.batch_id::text, 'testsOnly', false))
    AND NOT EXISTS (SELECT FROM enrolments e WHERE e.batch_id = sh.batch_id AND e.student_id = b.student_id
      AND e.status = 'active' AND e.joined_on <= sh.sheet_date)
    AND (SELECT sum(se.amount + coalesce(p.amount_paise, 0)) FROM store_entries se
      LEFT JOIN payments p ON p.id = se.payment_id WHERE se.bill_id = b.id AND se.created_at <= lc.confirmed_at
      AND se.day <= sh.sheet_date) = b.total
), '[]'::jsonb)
FROM live_classes lc WHERE lc.occurrence_id = sh.occurrence_id AND lc.confirmed_at IS NOT NULL;
