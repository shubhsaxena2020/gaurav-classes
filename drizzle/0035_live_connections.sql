ALTER TYPE notification_kind ADD VALUE IF NOT EXISTS 'class_planned';
--> statement-breakpoint
ALTER TABLE live_classes
  ADD COLUMN origin text NOT NULL DEFAULT '',
  ADD COLUMN request_id uuid UNIQUE,
  ADD COLUMN managed boolean NOT NULL DEFAULT false,
  ADD COLUMN check_after timestamptz;
--> statement-breakpoint
ALTER TABLE notification_events ADD COLUMN live_class_id uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX live_notice_once ON notification_events(live_class_id, kind);
--> statement-breakpoint
CREATE TABLE live_google (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token text NOT NULL,
  youtube boolean NOT NULL,
  meet boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE live_wa_consent (
  student_id uuid PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  phone text NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE live_wa (
  event_id uuid NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
  phone text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, phone)
);
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['live_google','live_wa_consent','live_wa'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t);
    END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', t);
    END IF;
  END LOOP;
END $$;
