CREATE TYPE "public"."bulk_kind" AS ENUM('shift', 'teacher_swap');--> statement-breakpoint
CREATE TYPE "public"."closure_kind" AS ENUM('holiday', 'exam', 'weather', 'event');--> statement-breakpoint
CREATE TABLE "bulk_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"kind" "bulk_kind" NOT NULL,
	"status" "exception_status" DEFAULT 'published' NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"class_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"reason_code" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_by_name" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reverted_by" uuid,
	"reverted_by_name" text DEFAULT '' NOT NULL,
	"reverted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "closures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid,
	"date_from" date NOT NULL,
	"date_to" date NOT NULL,
	"title" text NOT NULL,
	"kind" "closure_kind" DEFAULT 'holiday' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" "exception_status" DEFAULT 'published' NOT NULL,
	"created_by" uuid,
	"created_by_name" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reverted_by" uuid,
	"reverted_by_name" text DEFAULT '' NOT NULL,
	"reverted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "notification_events" ADD COLUMN "closure_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_events" ADD COLUMN "bulk_id" uuid;--> statement-breakpoint
ALTER TABLE "timetable_exceptions" ADD COLUMN "closure_id" uuid;--> statement-breakpoint
ALTER TABLE "timetable_exceptions" ADD COLUMN "bulk_id" uuid;--> statement-breakpoint
ALTER TABLE "bulk_changes" ADD CONSTRAINT "bulk_changes_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "closures" ADD CONSTRAINT "closures_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bulk_changes_branch_created_idx" ON "bulk_changes" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "closures_dates_idx" ON "closures" USING btree ("date_from","date_to") WHERE "closures"."status" = 'published';--> statement-breakpoint
CREATE INDEX "closures_branch_created_idx" ON "closures" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "exceptions_closure_idx" ON "timetable_exceptions" USING btree ("closure_id") WHERE "timetable_exceptions"."closure_id" is not null;--> statement-breakpoint
CREATE INDEX "exceptions_bulk_idx" ON "timetable_exceptions" USING btree ("bulk_id") WHERE "timetable_exceptions"."bulk_id" is not null;