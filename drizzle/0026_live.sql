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
  poll_options jsonb NOT NULL DEFAULT '[]', correct_answer text, poll_closed boolean NOT NULL DEFAULT false,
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
-- Staff-only snapshots. Never copy contact fields, message bodies or receipt references.
CREATE FUNCTION gc_live_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE detail jsonb := '{}'; batch uuid;
BEGIN
  IF TG_TABLE_NAME IN ('payments','refunds') THEN
    SELECT e.batch_id, jsonb_build_object('name',s.name,'paise',NEW.amount_paise)
      INTO batch,detail FROM enrolments e JOIN students s ON s.id=e.student_id AND s.branch_id=e.branch_id
      WHERE e.id=NEW.enrolment_id AND e.branch_id=NEW.branch_id;
  ELSIF TG_TABLE_NAME='attendance_sheets' THEN
    batch := NEW.batch_id;
    detail := jsonb_build_object('name',NEW.marked_by_name,'total',NEW.roster_size,
      'present',NEW.roster_size-(SELECT count(*) FROM attendance_exceptions WHERE sheet_id=NEW.id AND code<>'late'));
  ELSIF TG_TABLE_NAME='students' THEN
    detail := jsonb_build_object('name',NEW.name);
  ELSIF TG_TABLE_NAME='registration_requests' THEN
    batch := NEW.batch_id;
    detail := jsonb_build_object('name',NEW.name);
  ELSIF TG_TABLE_NAME='attempts' THEN
    batch := NEW.batch_id;
    detail := jsonb_build_object('name',(SELECT name FROM students WHERE id=NEW.student_id AND branch_id=NEW.branch_id),
      'title',(SELECT title FROM tests WHERE id=NEW.test_id AND branch_id=NEW.branch_id));
  ELSIF TG_TABLE_NAME='announcements' THEN
    batch := NEW.batch_id;
    detail := jsonb_build_object('title',NEW.title);
  ELSE
    batch := NEW.batch_id;
  END IF;
  IF batch IS NOT NULL THEN
    detail := detail || jsonb_build_object('batch',(SELECT name FROM batches WHERE id=batch AND branch_id=NEW.branch_id));
  END IF;
  INSERT INTO live_events(branch_id,kind,payload) VALUES (NEW.branch_id,TG_ARGV[0],coalesce(detail,'{}'));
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
-- Absences are written after the sheet in the same transaction.
CREATE CONSTRAINT TRIGGER live_sheet AFTER INSERT OR UPDATE ON attendance_sheets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gc_live_event('attendance_saved');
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
