-- A transfer affects only future rosters. Keep the student's membership on already saved sheets.
ALTER TABLE attendance_sheets ADD COLUMN transfer_roster jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE timetable_slots ADD COLUMN effective_from date;
--> statement-breakpoint
CREATE TABLE assistant_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  facts jsonb NOT NULL DEFAULT '[]',
  CONSTRAINT assistant_preferences_limit CHECK (jsonb_typeof(facts) = 'array' AND jsonb_array_length(facts) <= 50)
);
--> statement-breakpoint
CREATE FUNCTION remove_assistant_preferences() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM assistant_preferences WHERE user_id = NEW.id;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER remove_assistant_preferences AFTER UPDATE OF deleted_at ON users
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION remove_assistant_preferences();
