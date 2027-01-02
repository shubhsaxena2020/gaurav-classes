CREATE INDEX IF NOT EXISTS payments_student_date_idx ON payments (student_id, received_on, receipt_no);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS refunds_date_idx ON refunds (refunded_on);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS occurrences_date_status_idx ON timetable_occurrences (date, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS attendance_sheets_counted_date_idx ON attendance_sheets (sheet_date, batch_id) WHERE counts;
