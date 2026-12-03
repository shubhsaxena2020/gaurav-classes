CREATE TYPE "public"."service_request_kind" AS ENUM('leave', 'correction', 'certificate', 'grievance');--> statement-breakpoint
CREATE TYPE "public"."service_request_status" AS ENUM('pending', 'approved', 'rejected', 'withdrawn', 'closed');--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'request_new';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'request_decided';--> statement-breakpoint
ALTER TYPE "public"."notification_role" ADD VALUE 'admin';--> statement-breakpoint
CREATE TABLE "attendance_premarks" (
	"student_id" uuid NOT NULL,
	"date" date NOT NULL,
	"branch_id" uuid NOT NULL,
	"code" text NOT NULL,
	"request_id" uuid NOT NULL,
	CONSTRAINT "attendance_premarks_student_id_date_pk" PRIMARY KEY("student_id","date")
);
--> statement-breakpoint
CREATE TABLE "service_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "service_request_kind" NOT NULL,
	"status" "service_request_status" DEFAULT 'pending' NOT NULL,
	"branch_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"batch_id" uuid,
	"sheet_id" uuid,
	"requested_by" uuid NOT NULL,
	"requested_by_name" text DEFAULT '' NOT NULL,
	"subtype" text DEFAULT '' NOT NULL,
	"from_code" text DEFAULT '' NOT NULL,
	"from_date" date,
	"to_date" date,
	"reason" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"decided_by" uuid,
	"decided_by_name" text DEFAULT '' NOT NULL,
	"decided_at" timestamp with time zone,
	"decision_note" text DEFAULT '' NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attendance_premarks" ADD CONSTRAINT "attendance_premarks_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_premarks" ADD CONSTRAINT "attendance_premarks_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_premarks" ADD CONSTRAINT "attendance_premarks_request_id_service_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."service_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_sheet_id_attendance_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."attendance_sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_premarks_request_idx" ON "attendance_premarks" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "service_requests_branch_status_idx" ON "service_requests" USING btree ("branch_id","status","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "service_requests_pending_idx" ON "service_requests" USING btree ("created_at","id") WHERE "service_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "service_requests_requester_idx" ON "service_requests" USING btree ("requested_by","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "service_requests_student_idx" ON "service_requests" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "service_requests_batch_idx" ON "service_requests" USING btree ("batch_id") WHERE "service_requests"."batch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "service_requests_one_correction_uq" ON "service_requests" USING btree ("student_id","sheet_id") WHERE "service_requests"."kind" = 'correction' and "service_requests"."status" = 'pending';