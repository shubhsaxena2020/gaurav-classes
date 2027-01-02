-- Older demo instances may already have cached pages. Preserve them and close API access.
CREATE TABLE IF NOT EXISTS public.ai_public_notices (
  url text PRIMARY KEY,
  board text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  checked bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE public.ai_public_notices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.ai_public_notices FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.ai_public_notices FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.ai_public_notices FROM authenticated;
  END IF;
END $$;
