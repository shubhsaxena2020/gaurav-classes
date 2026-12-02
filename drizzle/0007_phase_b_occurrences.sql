CREATE TYPE "public"."exception_kind" AS ENUM('cancel', 'reschedule', 'extra', 'substitute', 'room_change');--> statement-breakpoint
CREATE TYPE "public"."exception_status" AS ENUM('published', 'reverted');--> statement-breakpoint
CREATE TYPE "public"."occurrence_source" AS ENUM('template', 'exception');--> statement-breakpoint
CREATE TYPE "public"."occurrence_status" AS ENUM('scheduled', 'cancelled', 'rescheduled', 'extra', 'completed');--> statement-breakpoint
CREATE TABLE "timetable_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"kind" "exception_kind" NOT NULL,
	"status" "exception_status" DEFAULT 'published' NOT NULL,
	"occurrence_id" uuid NOT NULL,
	"result_occurrence_id" uuid,
	"reason_code" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"before" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"new_date" date,
	"new_start_min" integer,
	"new_end_min" integer,
	"new_room" text,
	"new_teacher_id" uuid,
	"target_version" integer DEFAULT 1 NOT NULL,
	"result_version" integer,
	"created_by" uuid,
	"created_by_name" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reverted_by" uuid,
	"reverted_by_name" text DEFAULT '' NOT NULL,
	"reverted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "timetable_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slot_id" uuid,
	"batch_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"date" date NOT NULL,
	"start_min" integer NOT NULL,
	"end_min" integer NOT NULL,
	"room" text DEFAULT '' NOT NULL,
	"teacher_id" uuid,
	"subject" text DEFAULT '' NOT NULL,
	"status" "occurrence_status" DEFAULT 'scheduled' NOT NULL,
	"source" "occurrence_source" DEFAULT 'template' NOT NULL,
	"exception_id" uuid,
	"moved_from_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "timetable_exceptions" ADD CONSTRAINT "timetable_exceptions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_occurrences" ADD CONSTRAINT "timetable_occurrences_slot_id_timetable_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."timetable_slots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_occurrences" ADD CONSTRAINT "timetable_occurrences_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_occurrences" ADD CONSTRAINT "timetable_occurrences_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_occurrences" ADD CONSTRAINT "timetable_occurrences_teacher_id_users_id_fk" FOREIGN KEY ("teacher_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exceptions_branch_created_idx" ON "timetable_exceptions" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "exceptions_occurrence_idx" ON "timetable_exceptions" USING btree ("occurrence_id");--> statement-breakpoint
CREATE UNIQUE INDEX "occurrences_slot_date_uq" ON "timetable_occurrences" USING btree ("slot_id","date") WHERE "timetable_occurrences"."slot_id" is not null;--> statement-breakpoint
CREATE INDEX "occurrences_batch_date_idx" ON "timetable_occurrences" USING btree ("batch_id","date");--> statement-breakpoint
CREATE INDEX "occurrences_teacher_date_idx" ON "timetable_occurrences" USING btree ("teacher_id","date");--> statement-breakpoint
CREATE INDEX "occurrences_branch_date_idx" ON "timetable_occurrences" USING btree ("branch_id","date");