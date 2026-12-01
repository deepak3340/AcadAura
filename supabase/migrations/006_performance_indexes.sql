-- Additive performance indexes for login rate-limit lookup, student roster filtering,
-- and academic-year attendance summaries.
-- Safe to run multiple times (IF NOT EXISTS).

CREATE INDEX IF NOT EXISTS idx_audit_logs_action_target_ts
    ON public.audit_logs (action, target_id, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_students_lifecycle_name
    ON public.students (lifecycle_status, full_name);

CREATE INDEX IF NOT EXISTS idx_student_att_ay_date_status
    ON public.student_attendance (academic_year_id, attendance_date, status);
