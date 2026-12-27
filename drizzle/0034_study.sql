ALTER TABLE chapters ADD COLUMN subject text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE live_classes ADD COLUMN meeting_id text NOT NULL DEFAULT '',
  ADD COLUMN passcode text NOT NULL DEFAULT '',
  ADD COLUMN reusable boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE UNIQUE INDEX live_reusable_batch ON live_classes(batch_id) WHERE reusable;
--> statement-breakpoint
ALTER TABLE live_presence ADD COLUMN joined_meeting boolean NOT NULL DEFAULT false;
