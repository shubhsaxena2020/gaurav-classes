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
