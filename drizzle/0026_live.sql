ALTER TYPE notification_kind ADD VALUE IF NOT EXISTS 'class_started';
--> statement-breakpoint
CREATE TABLE live_events (
  id bigserial PRIMARY KEY, branch_id uuid REFERENCES branches(id),
  audience text NOT NULL DEFAULT 'admins', kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX live_events_branch_idx ON live_events(branch_id, id);
--> statement-breakpoint
CREATE INDEX live_events_age_idx ON live_events(created_at);
--> statement-breakpoint
CREATE TABLE live_classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), branch_id uuid NOT NULL REFERENCES branches(id),
  batch_id uuid NOT NULL REFERENCES batches(id), host_id uuid NOT NULL REFERENCES users(id),
  occurrence_id uuid UNIQUE REFERENCES timetable_occurrences(id),
  title text NOT NULL, source text NOT NULL, link text NOT NULL DEFAULT '',
  planned_at timestamptz NOT NULL, duration integer NOT NULL DEFAULT 60,
  started_at timestamptz, ended_at timestamptz, confirmed_at timestamptz,
  recording text NOT NULL DEFAULT '', poll_id uuid, question text NOT NULL DEFAULT '',
  camera_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX live_classes_batch_idx ON live_classes(batch_id, planned_at);
--> statement-breakpoint
CREATE TABLE live_presence (
  class_id uuid NOT NULL REFERENCES live_classes(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES branches(id), user_id uuid NOT NULL REFERENCES users(id),
  seen_at timestamptz NOT NULL DEFAULT now(), elapsed_ms integer NOT NULL DEFAULT 0,
  muted boolean NOT NULL DEFAULT false, poll_id uuid, vote text, peer_id uuid,
  PRIMARY KEY(class_id,user_id)
);
--> statement-breakpoint
CREATE TABLE live_messages (
  id bigserial PRIMARY KEY, class_id uuid NOT NULL REFERENCES live_classes(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES branches(id), user_id uuid NOT NULL REFERENCES users(id),
  recipient uuid REFERENCES users(id), kind text NOT NULL, body jsonb NOT NULL,
  answered boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX live_messages_class_idx ON live_messages(class_id,kind,id);
--> statement-breakpoint
CREATE INDEX live_messages_age_idx ON live_messages(created_at);
--> statement-breakpoint
-- Emit only fixed labels. No text, amounts or contact fields from the source rows.
-- The trigger covers every writer (including imports and bulk timetable changes).
CREATE FUNCTION gc_live_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO live_events(branch_id,kind) VALUES (NEW.branch_id,TG_ARGV[0]);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER live_payment AFTER INSERT ON payments FOR EACH ROW EXECUTE FUNCTION gc_live_event('payment_recorded');
--> statement-breakpoint
CREATE TRIGGER live_refund AFTER INSERT ON refunds FOR EACH ROW EXECUTE FUNCTION gc_live_event('refund_recorded');
--> statement-breakpoint
CREATE TRIGGER live_request AFTER INSERT ON registration_requests FOR EACH ROW EXECUTE FUNCTION gc_live_event('admission_requested');
--> statement-breakpoint
CREATE TRIGGER live_student AFTER INSERT ON students FOR EACH ROW EXECUTE FUNCTION gc_live_event('student_added');
--> statement-breakpoint
CREATE TRIGGER live_sheet AFTER INSERT OR UPDATE ON attendance_sheets FOR EACH ROW EXECUTE FUNCTION gc_live_event('attendance_saved');
--> statement-breakpoint
CREATE TRIGGER live_cancel AFTER UPDATE OF status ON timetable_occurrences FOR EACH ROW WHEN (NEW.status='cancelled' AND OLD.status<>NEW.status) EXECUTE FUNCTION gc_live_event('class_cancelled');
--> statement-breakpoint
CREATE TRIGGER live_move AFTER UPDATE OF status ON timetable_occurrences FOR EACH ROW WHEN (NEW.status='rescheduled' AND OLD.status<>NEW.status) EXECUTE FUNCTION gc_live_event('class_moved');
--> statement-breakpoint
CREATE TRIGGER live_notice AFTER INSERT ON announcements FOR EACH ROW EXECUTE FUNCTION gc_live_event('notice_posted');
--> statement-breakpoint
CREATE TRIGGER live_test AFTER UPDATE OF submitted_at ON attempts FOR EACH ROW WHEN (OLD.submitted_at IS NULL AND NEW.submitted_at IS NOT NULL) EXECUTE FUNCTION gc_live_event('test_submitted');
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['live_events','live_classes','live_presence','live_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t);
    END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', t);
    END IF;
  END LOOP;
END $$;
