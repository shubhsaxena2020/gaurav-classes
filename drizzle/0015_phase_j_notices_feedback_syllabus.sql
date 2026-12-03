CREATE TYPE "public"."announcement_category" AS ENUM('general', 'exam', 'fee', 'holiday', 'event');--> statement-breakpoint
CREATE TABLE "session_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"teacher_id" uuid,
	"subject" text DEFAULT '' NOT NULL,
	"rating" integer NOT NULL,
	"comment" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_feedback_once_uq" UNIQUE("sheet_id","student_id")
);
--> statement-breakpoint
CREATE TABLE "syllabus_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"title" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"target_date" date NOT NULL,
	"covered_at" timestamp with time zone,
	"covered_by" uuid,
	"covered_by_name" text DEFAULT '' NOT NULL,
	"covered_occurrence_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "announcements" ADD COLUMN "category" "announcement_category" DEFAULT 'general' NOT NULL;--> statement-breakpoint
ALTER TABLE "announcements" ADD COLUMN "programme_id" uuid;--> statement-breakpoint
ALTER TABLE "announcements" ADD COLUMN "for_students" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "announcements" ADD COLUMN "for_parents" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "announcements" ADD COLUMN "for_teachers" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "announcements" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "session_feedback" ADD CONSTRAINT "session_feedback_sheet_id_attendance_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."attendance_sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_feedback" ADD CONSTRAINT "session_feedback_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_feedback" ADD CONSTRAINT "session_feedback_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_feedback" ADD CONSTRAINT "session_feedback_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "syllabus_units" ADD CONSTRAINT "syllabus_units_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "syllabus_units" ADD CONSTRAINT "syllabus_units_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_feedback_teacher_idx" ON "session_feedback" USING btree ("teacher_id","created_at");--> statement-breakpoint
CREATE INDEX "session_feedback_batch_idx" ON "session_feedback" USING btree ("batch_id","created_at");--> statement-breakpoint
CREATE INDEX "session_feedback_branch_idx" ON "session_feedback" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "syllabus_units_batch_idx" ON "syllabus_units" USING btree ("batch_id","subject","position");--> statement-breakpoint
CREATE INDEX "syllabus_units_branch_idx" ON "syllabus_units" USING btree ("branch_id");--> statement-breakpoint
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_programme_id_programmes_id_fk" FOREIGN KEY ("programme_id") REFERENCES "public"."programmes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcements_programme_idx" ON "announcements" USING btree ("programme_id") WHERE "announcements"."programme_id" is not null;--> statement-breakpoint
CREATE INDEX "attendance_sheets_batch_created_idx" ON "attendance_sheets" USING btree ("batch_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_events_announcement_idx" ON "notification_events" USING btree ("announcement_id") WHERE "notification_events"."announcement_id" is not null;