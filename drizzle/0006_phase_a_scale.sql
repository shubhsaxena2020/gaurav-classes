CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
CREATE INDEX "batches_name_trgm_idx" ON "batches" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "enrolments_batch_status_idx" ON "enrolments" USING btree ("batch_id","status");--> statement-breakpoint
CREATE INDEX "enrolments_branch_status_idx" ON "enrolments" USING btree ("branch_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_idempotency_uq" ON "payments" USING btree ("idempotency_key") WHERE "payments"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "payments_date_receipt_idx" ON "payments" USING btree ("received_on","receipt_no","id");--> statement-breakpoint
CREATE INDEX "payments_branch_date_receipt_idx" ON "payments" USING btree ("branch_id","received_on","receipt_no","id");--> statement-breakpoint
CREATE INDEX "refunds_enrolment_idx" ON "refunds" USING btree ("enrolment_id");--> statement-breakpoint
CREATE INDEX "students_branch_name_idx" ON "students" USING btree ("branch_id","name","id") WHERE "students"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "students_name_idx" ON "students" USING btree ("name","id") WHERE "students"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "students_name_trgm_idx" ON "students" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "students_phone_trgm_idx" ON "students" USING gin ("phone" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "students_guardian_phone_trgm_idx" ON "students" USING gin ("guardian_phone" gin_trgm_ops);