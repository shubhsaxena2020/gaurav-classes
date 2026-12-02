CREATE TYPE "public"."attendance_code" AS ENUM('absent', 'late', 'leave', 'medical');--> statement-breakpoint
CREATE TABLE "attendance_exceptions" (
	"sheet_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"code" "attendance_code" NOT NULL,
	CONSTRAINT "attendance_exceptions_sheet_id_student_id_pk" PRIMARY KEY("sheet_id","student_id")
);
--> statement-breakpoint
CREATE TABLE "attendance_monthly" (
	"batch_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"month" text NOT NULL,
	"classes" integer DEFAULT 0 NOT NULL,
	"present" integer DEFAULT 0 NOT NULL,
	"late" integer DEFAULT 0 NOT NULL,
	"absent" integer DEFAULT 0 NOT NULL,
	"leave" integer DEFAULT 0 NOT NULL,
	"medical" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "attendance_monthly_batch_id_student_id_month_pk" PRIMARY KEY("batch_id","student_id","month")
);
--> statement-breakpoint
CREATE TABLE "attendance_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurrence_id" uuid,
	"branch_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"sheet_date" date NOT NULL,
	"counts" boolean DEFAULT true NOT NULL,
	"roster_size" integer DEFAULT 0 NOT NULL,
	"marked_by" uuid,
	"marked_by_name" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "timetable_occurrences" ADD COLUMN "counts_for_attendance" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_exceptions" ADD CONSTRAINT "attendance_exceptions_sheet_id_attendance_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."attendance_sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_exceptions" ADD CONSTRAINT "attendance_exceptions_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_monthly" ADD CONSTRAINT "attendance_monthly_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_monthly" ADD CONSTRAINT "attendance_monthly_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_monthly" ADD CONSTRAINT "attendance_monthly_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_sheets" ADD CONSTRAINT "attendance_sheets_occurrence_id_timetable_occurrences_id_fk" FOREIGN KEY ("occurrence_id") REFERENCES "public"."timetable_occurrences"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_sheets" ADD CONSTRAINT "attendance_sheets_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_sheets" ADD CONSTRAINT "attendance_sheets_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_exceptions_student_idx" ON "attendance_exceptions" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "attendance_monthly_student_idx" ON "attendance_monthly" USING btree ("student_id","month");--> statement-breakpoint
CREATE INDEX "attendance_monthly_branch_idx" ON "attendance_monthly" USING btree ("branch_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_sheets_occurrence_uq" ON "attendance_sheets" USING btree ("occurrence_id") WHERE "attendance_sheets"."occurrence_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_sheets_unscheduled_uq" ON "attendance_sheets" USING btree ("batch_id","sheet_date") WHERE "attendance_sheets"."occurrence_id" is null;--> statement-breakpoint
CREATE INDEX "attendance_sheets_batch_date_idx" ON "attendance_sheets" USING btree ("batch_id","sheet_date");--> statement-breakpoint
CREATE INDEX "attendance_sheets_branch_date_idx" ON "attendance_sheets" USING btree ("branch_id","sheet_date");--> statement-breakpoint
-- BACKFILL (idempotent; scripts/backfill-attendance.ts re-runs everything below this line). Old tables are only read, never changed.
-- 1. Every old (batch, date) sheet becomes a sheet, keeping its id. It is attached to the first live class of that batch on that date when
--    one exists; otherwise it stays unscheduled (occurrence_id null) and is still counted.
INSERT INTO "attendance_sheets" ("id", "occurrence_id", "branch_id", "batch_id", "sheet_date", "counts", "roster_size", "marked_by", "marked_by_name", "created_at", "updated_at")
SELECT s."id", o."id", s."branch_id", s."batch_id", s."session_date", true, (SELECT count(*)::int FROM "attendance_marks" m WHERE m."session_id" = s."id"), s."marked_by", s."marked_by_name", s."created_at", s."updated_at"
FROM "attendance_sessions" s
LEFT JOIN LATERAL (
  SELECT x."id" FROM "timetable_occurrences" x
  WHERE x."batch_id" = s."batch_id" AND x."date" = s."session_date" AND x."status" IN ('scheduled', 'extra', 'completed')
  ORDER BY x."start_min", x."id" LIMIT 1
) o ON true
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- 2. Only the students who were not present become rows.
INSERT INTO "attendance_exceptions" ("sheet_id", "student_id", "code")
SELECT m."session_id", m."student_id", m."status"::text::"attendance_code"
FROM "attendance_marks" m
WHERE m."status" <> 'present' AND EXISTS (SELECT 1 FROM "attendance_sheets" sh WHERE sh."id" = m."session_id")
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- 3. A class that has a sheet is completed.
UPDATE "timetable_occurrences" o SET "status" = 'completed', "version" = o."version" + 1
WHERE o."status" IN ('scheduled', 'extra') AND EXISTS (SELECT 1 FROM "attendance_sheets" sh WHERE sh."occurrence_id" = o."id");--> statement-breakpoint
-- 4. Monthly summary for every batch and month (same statement the app runs, without the batch/month filter).
DELETE FROM "attendance_monthly";--> statement-breakpoint
INSERT INTO "attendance_monthly" ("batch_id", "student_id", "branch_id", "month", "classes", "present", "late", "absent", "leave", "medical")
SELECT sh."batch_id", e."student_id", sh."branch_id", to_char(sh."sheet_date", 'YYYY-MM'), count(*)::int,
  (count(*) FILTER (WHERE x."code" IS NULL))::int, (count(*) FILTER (WHERE x."code" = 'late'))::int, (count(*) FILTER (WHERE x."code" = 'absent'))::int,
  (count(*) FILTER (WHERE x."code" = 'leave'))::int, (count(*) FILTER (WHERE x."code" = 'medical'))::int
FROM "attendance_sheets" sh
JOIN "enrolments" e ON e."batch_id" = sh."batch_id" AND e."status" = 'active' AND e."joined_on" <= sh."sheet_date"
JOIN "students" st ON st."id" = e."student_id" AND st."active" AND st."deleted_at" IS NULL
LEFT JOIN "attendance_exceptions" x ON x."sheet_id" = sh."id" AND x."student_id" = e."student_id"
WHERE sh."counts"
GROUP BY sh."batch_id", e."student_id", sh."branch_id", to_char(sh."sheet_date", 'YYYY-MM');
