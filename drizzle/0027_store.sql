ALTER TABLE branches ADD COLUMN gstin text NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE store_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL, name text NOT NULL, price integer NOT NULL CHECK (price > 0),
  mrp integer NOT NULL CHECK (mrp >= price), stock integer NOT NULL CHECK (stock >= 0),
  photo text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, batch_id uuid REFERENCES batches(id)
);
--> statement-breakpoint
CREATE TABLE store_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  student_id uuid REFERENCES students(id),
  name text NOT NULL, phone text NOT NULL, number text NOT NULL,
  lines jsonb NOT NULL, total integer NOT NULL CHECK (total > 0),
  mode payment_mode NOT NULL, reason text NOT NULL DEFAULT '', token uuid NOT NULL UNIQUE,
  address text NOT NULL, utr text NOT NULL, status text NOT NULL, timeline jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE store_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  student_id uuid REFERENCES students(id),
  name text NOT NULL, phone text NOT NULL, number text NOT NULL,
  lines jsonb NOT NULL, total integer NOT NULL CHECK (total > 0),
  mode payment_mode NOT NULL, reason text NOT NULL DEFAULT '', token uuid NOT NULL UNIQUE,
  order_id uuid UNIQUE REFERENCES store_orders(id), issued_on date NOT NULL,
  paid integer NOT NULL CHECK (paid BETWEEN 0 AND total), round boolean NOT NULL,
  gstin text NOT NULL, supply text NOT NULL DEFAULT '', share_token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  credit text, reversed_on date
);
--> statement-breakpoint
CREATE TABLE store_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  bill_id uuid NOT NULL REFERENCES store_bills(id),
  payment_id uuid UNIQUE REFERENCES payments(id), day date NOT NULL,
  mode payment_mode NOT NULL, amount integer NOT NULL,
  CHECK ((payment_id IS NULL) = (amount <> 0))
);
--> statement-breakpoint
CREATE INDEX store_catalogue ON store_products(branch_id, active);
--> statement-breakpoint
CREATE UNIQUE INDEX store_order_number ON store_orders(number);
--> statement-breakpoint
CREATE INDEX store_queue ON store_orders(branch_id, status, created_at);
--> statement-breakpoint
CREATE INDEX store_buyer ON store_orders(student_id);
--> statement-breakpoint
CREATE UNIQUE INDEX store_bill_number ON store_bills(branch_id, number);
--> statement-breakpoint
CREATE UNIQUE INDEX store_credit_number ON store_bills(branch_id, credit);
--> statement-breakpoint
CREATE INDEX store_sales ON store_bills(branch_id, issued_on);
--> statement-breakpoint
CREATE INDEX store_customer ON store_bills(student_id);
--> statement-breakpoint
CREATE INDEX store_close ON store_entries(branch_id, day);
--> statement-breakpoint
CREATE INDEX store_entries_bill ON store_entries(bill_id);
--> statement-breakpoint
ALTER TABLE store_products ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE store_orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE store_bills ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE store_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE store_products, store_orders, store_bills, store_entries FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE store_products, store_orders, store_bills, store_entries FROM authenticated';
  END IF;
END $$;
