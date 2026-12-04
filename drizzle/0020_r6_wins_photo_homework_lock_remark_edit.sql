ALTER TYPE "public"."notification_kind" ADD VALUE 'homework_reminder';--> statement-breakpoint
ALTER TABLE "homework" ADD COLUMN "lock_after_due" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "homework" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "homework" ADD COLUMN "reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "teacher_remarks" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wins" ADD COLUMN "photo_storage_kind" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "wins" ADD COLUMN "photo_storage_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "wins" ADD COLUMN "photo_content_type" text DEFAULT '' NOT NULL;