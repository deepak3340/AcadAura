-- AcadAura Safe PostgreSQL / Supabase Migration 005: Password Reset Email OTPs
-- Safe, non-destructive migration using IF NOT EXISTS and Row Level Security.

CREATE TABLE IF NOT EXISTS public.password_reset_otps (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL DEFAULT 'password_reset' CHECK (purpose IN ('password_reset')),
  otp_hash TEXT NOT NULL,
  reset_token_hash TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  reset_token_expires_at TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0 AND attempt_count <= 10),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1 AND max_attempts <= 10),
  last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  used_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  request_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_otps_user_active
  ON public.password_reset_otps(user_id, purpose, created_at DESC)
  WHERE used_at IS NULL AND invalidated_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_password_reset_otps_expires_at
  ON public.password_reset_otps(expires_at);

ALTER TABLE public.password_reset_otps ENABLE ROW LEVEL SECURITY;

-- Restrict direct client-side Supabase access; backend connects with service/database privileges.
DROP POLICY IF EXISTS password_reset_otps_deny_all ON public.password_reset_otps;
CREATE POLICY password_reset_otps_deny_all ON public.password_reset_otps
  FOR ALL USING (FALSE) WITH CHECK (FALSE);
