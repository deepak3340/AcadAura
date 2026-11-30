-- 003: Performance indexes (additive + idempotent: no table/column/data changes).
-- Auto-applied once per process by backend/db.py; safe to also run by hand in the Supabase SQL editor.

-- Login lookups (uid / email are matched case-insensitively)
CREATE INDEX IF NOT EXISTS idx_users_lower_uid   ON public.users (LOWER(uid));
CREATE INDEX IF NOT EXISTS idx_users_lower_email ON public.users (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_users_role_status ON public.users (role, status);

-- Foreign-key / filter columns that were un-indexed
CREATE INDEX IF NOT EXISTS idx_enrollments_student    ON public.student_enrollments (student_id);
CREATE INDEX IF NOT EXISTS idx_student_att_date       ON public.student_attendance (attendance_date);
CREATE INDEX IF NOT EXISTS idx_student_att_student    ON public.student_attendance (student_id, academic_year_id);
CREATE INDEX IF NOT EXISTS idx_staff_att_staff_date   ON public.staff_attendance (staff_id, attendance_date);
CREATE INDEX IF NOT EXISTS idx_locks_date             ON public.attendance_locks (lock_date);
CREATE INDEX IF NOT EXISTS idx_sessions_expires       ON public.user_sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user        ON public.audit_logs (user_id);
