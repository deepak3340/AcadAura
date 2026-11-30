-- AcadAura Safe PostgreSQL / Supabase Migration 001: Core Relational Schema
-- Safe to run on fresh or existing databases (uses IF NOT EXISTS / non-destructive alters)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Users (Principal / Admin and Teacher / Staff only)
CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  mobile TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('principal', 'staff')),
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived')),
  gender TEXT CHECK (gender IN ('Male', 'Female', 'Other')),
  designation TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ,
  archived_by TEXT
);

-- 2. Server-Validated Sessions
CREATE TABLE IF NOT EXISTS public.user_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('principal', 'staff')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  reauth_expires_at TIMESTAMPTZ,
  ip_address TEXT,
  user_agent TEXT,
  device_type TEXT DEFAULT 'Desktop',
  browser TEXT DEFAULT 'Browser'
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON public.user_sessions(user_id);

-- 3. School Settings, Attendance Policy & App Settings
CREATE TABLE IF NOT EXISTS public.school_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  school_name TEXT NOT NULL,
  school_code TEXT NOT NULL,
  tagline TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  principal_name TEXT,
  established_year TEXT,
  logo_url TEXT,
  -- Attendance policy (for payable days / leave accounting — NOT salary payroll)
  paid_leave_weight NUMERIC(4,2) NOT NULL DEFAULT 1.00,
  unpaid_leave_weight NUMERIC(4,2) NOT NULL DEFAULT 0.00,
  half_day_present_weight NUMERIC(4,2) NOT NULL DEFAULT 0.50,
  half_day_paid_leave_weight NUMERIC(4,2) NOT NULL DEFAULT 1.00,
  half_day_unpaid_leave_weight NUMERIC(4,2) NOT NULL DEFAULT 0.50,
  allow_teacher_edit_same_day BOOLEAN NOT NULL DEFAULT TRUE,
  inactivity_timeout_minutes INTEGER NOT NULL DEFAULT 15,
  max_session_lifetime_hours INTEGER NOT NULL DEFAULT 8,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Academic Years (strictly max 1 active year via partial unique index)
CREATE TABLE IF NOT EXISTS public.academic_years (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('active', 'upcoming', 'closed')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  closed_by TEXT,
  CHECK (start_date < end_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_single_active_academic_year
  ON public.academic_years(status) WHERE status = 'active';

-- 5. Classes & Sections
CREATE TABLE IF NOT EXISTS public.classes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  room TEXT,
  display_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ,
  archived_by TEXT
);

CREATE TABLE IF NOT EXISTS public.sections (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, name)
);
CREATE INDEX IF NOT EXISTS idx_sections_class_id ON public.sections(class_id);

-- 6. Teacher Class/Section Assignments (Date-effective, Attendance-Only)
CREATE TABLE IF NOT EXISTS public.teacher_assignments (
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  section_name TEXT NOT NULL DEFAULT '',
  effective_from DATE NOT NULL,
  effective_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  assigned_by TEXT REFERENCES public.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (effective_to IS NULL OR effective_from <= effective_to)
);
CREATE INDEX IF NOT EXISTS idx_teacher_assignments_teacher ON public.teacher_assignments(teacher_id, is_active);
CREATE INDEX IF NOT EXISTS idx_teacher_assignments_class ON public.teacher_assignments(class_id, section_name);

-- 7. Permanent Student Identity (Separate from Academic Year Enrollment)
CREATE TABLE IF NOT EXISTS public.students (
  id TEXT PRIMARY KEY,
  admission_no TEXT UNIQUE,
  full_name TEXT NOT NULL,
  gender TEXT NOT NULL CHECK (gender IN ('Male', 'Female', 'Other')),
  guardian_name TEXT,
  guardian_mobile TEXT,
  admission_date DATE NOT NULL,
  admission_academic_year_id TEXT REFERENCES public.academic_years(id),
  lifecycle_status TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_status IN ('active', 'inactive', 'transferred', 'dropped', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ,
  archived_by TEXT
);

-- 8. Academic Year Student Enrollments (Historical Class/Section/Roll Link)
CREATE TABLE IF NOT EXISTS public.student_enrollments (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  academic_year_id TEXT NOT NULL REFERENCES public.academic_years(id) ON DELETE RESTRICT,
  class_id TEXT NOT NULL REFERENCES public.classes(id) ON DELETE RESTRICT,
  section_name TEXT NOT NULL DEFAULT '',
  roll_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'repeated', 'transferred', 'dropped', 'completed')),
  promotion_decision TEXT NOT NULL DEFAULT 'admitted' CHECK (promotion_decision IN ('admitted', 'promoted', 'repeated', 'transferred', 'dropped')),
  previous_enrollment_id TEXT REFERENCES public.student_enrollments(id),
  remarks TEXT,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  enrolled_by TEXT REFERENCES public.users(id),
  UNIQUE (student_id, academic_year_id)
);
CREATE INDEX IF NOT EXISTS idx_enrollments_ay_class ON public.student_enrollments(academic_year_id, class_id, section_name);

-- 9. Student Attendance Records (linked to permanent student, enrollment, academic year, class, section)
CREATE TABLE IF NOT EXISTS public.student_attendance (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  enrollment_id TEXT NOT NULL REFERENCES public.student_enrollments(id) ON DELETE CASCADE,
  academic_year_id TEXT NOT NULL REFERENCES public.academic_years(id) ON DELETE RESTRICT,
  class_id TEXT NOT NULL REFERENCES public.classes(id) ON DELETE RESTRICT,
  section_name TEXT NOT NULL DEFAULT '',
  attendance_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'leave')),
  note TEXT,
  marked_by TEXT NOT NULL REFERENCES public.users(id),
  marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (enrollment_id, attendance_date),
  UNIQUE (student_id, academic_year_id, attendance_date)
);
CREATE INDEX IF NOT EXISTS idx_student_att_lookup ON public.student_attendance(academic_year_id, class_id, section_name, attendance_date);

-- 10. Staff Attendance Records (8 total semantic states; DB stores 7 marked values, unrecorded = not_marked)
CREATE TABLE IF NOT EXISTS public.staff_attendance (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  attendance_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'present',
    'absent',
    'paid_leave',
    'unpaid_leave',
    'half_day_present',
    'half_day_paid_leave',
    'half_day_unpaid_leave'
  )),
  remarks TEXT,
  marked_by TEXT NOT NULL REFERENCES public.users(id),
  marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (staff_id, attendance_date)
);
CREATE INDEX IF NOT EXISTS idx_staff_att_date ON public.staff_attendance(attendance_date);

-- 11. Attendance Locks (Student class/section or Staff)
CREATE TABLE IF NOT EXISTS public.attendance_locks (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('student', 'staff')),
  academic_year_id TEXT REFERENCES public.academic_years(id),
  class_id TEXT REFERENCES public.classes(id),
  section_name TEXT NOT NULL DEFAULT '',
  lock_date DATE NOT NULL,
  is_locked BOOLEAN NOT NULL DEFAULT TRUE,
  locked_by TEXT REFERENCES public.users(id),
  locked_at TIMESTAMPTZ,
  unlocked_by TEXT REFERENCES public.users(id),
  unlocked_at TIMESTAMPTZ,
  unlock_reason TEXT,
  UNIQUE (scope, academic_year_id, class_id, section_name, lock_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_locks_nullsafe_unique
  ON public.attendance_locks (scope, COALESCE(academic_year_id, ''), COALESCE(class_id, ''), section_name, lock_date);

-- 12. Holidays (Separate Student & Staff Applicability)
CREATE TABLE IF NOT EXISTS public.holidays (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'students_only', 'staff_only')),
  type TEXT NOT NULL DEFAULT 'school' CHECK (type IN ('national', 'festival', 'vacation', 'school')),
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (start_date <= end_date)
);

-- 13. Weekly Offs (Separate Student & Staff Scopes)
CREATE TABLE IF NOT EXISTS public.weekly_offs (
  id TEXT PRIMARY KEY,
  day_name TEXT NOT NULL CHECK (day_name IN ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday')),
  scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'students_only', 'staff_only')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (day_name, scope)
);

-- 14. Audit Logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_role TEXT NOT NULL CHECK (user_role IN ('principal', 'staff')),
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details TEXT NOT NULL,
  ip_address TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON public.audit_logs(timestamp DESC);
