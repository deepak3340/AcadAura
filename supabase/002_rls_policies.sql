-- AcadAura Safe PostgreSQL / Supabase Migration 002: Row Level Security (RLS) Policies
-- Enforces strict Principal vs Teacher scoping at the database layer.

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weekly_offs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Helper functions to inspect authenticated role cleanly from JWT/session mapping
CREATE OR REPLACE FUNCTION public.acadaura_current_role()
RETURNS TEXT AS $$
  SELECT role FROM public.users WHERE id = auth.uid()::text AND status = 'active' LIMIT 1;
$$ LANGUAGE SQL STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.acadaura_is_principal()
RETURNS BOOLEAN AS $$
  SELECT COALESCE(public.acadaura_current_role() = 'principal', FALSE);
$$ LANGUAGE SQL STABLE SECURITY DEFINER;

-- Users: Principal sees/manages all; Teacher sees only own profile
DROP POLICY IF EXISTS users_principal_all ON public.users;
CREATE POLICY users_principal_all ON public.users
  FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS users_self_select ON public.users;
CREATE POLICY users_self_select ON public.users
  FOR SELECT USING (id = auth.uid()::text);

-- School settings, Academic Years, Holidays, Weekly Offs, Classes, Sections:
-- Readable by authenticated school staff; writable only by Principal
DROP POLICY IF EXISTS school_settings_read ON public.school_settings;
CREATE POLICY school_settings_read ON public.school_settings FOR SELECT USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS school_settings_write ON public.school_settings;
CREATE POLICY school_settings_write ON public.school_settings FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS academic_years_read ON public.academic_years;
CREATE POLICY academic_years_read ON public.academic_years FOR SELECT USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS academic_years_write ON public.academic_years;
CREATE POLICY academic_years_write ON public.academic_years FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS classes_read ON public.classes;
CREATE POLICY classes_read ON public.classes FOR SELECT USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS classes_write ON public.classes;
CREATE POLICY classes_write ON public.classes FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS sections_read ON public.sections;
CREATE POLICY sections_read ON public.sections FOR SELECT USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS sections_write ON public.sections;
CREATE POLICY sections_write ON public.sections FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS holidays_read ON public.holidays;
CREATE POLICY holidays_read ON public.holidays FOR SELECT USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS holidays_write ON public.holidays;
CREATE POLICY holidays_write ON public.holidays FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS weekly_offs_read ON public.weekly_offs;
CREATE POLICY weekly_offs_read ON public.weekly_offs FOR SELECT USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS weekly_offs_write ON public.weekly_offs;
CREATE POLICY weekly_offs_write ON public.weekly_offs FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

-- Teacher Assignments: Principal full access; Teacher sees only own assignments
DROP POLICY IF EXISTS assignments_principal_all ON public.teacher_assignments;
CREATE POLICY assignments_principal_all ON public.teacher_assignments
  FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS assignments_teacher_select ON public.teacher_assignments;
CREATE POLICY assignments_teacher_select ON public.teacher_assignments
  FOR SELECT USING (teacher_id = auth.uid()::text);

-- Students & Enrollments: Principal full access; Teacher read-only for currently assigned classes
DROP POLICY IF EXISTS students_principal_all ON public.students;
CREATE POLICY students_principal_all ON public.students
  FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS students_teacher_assigned_select ON public.students;
CREATE POLICY students_teacher_assigned_select ON public.students
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.student_enrollments se
      JOIN public.teacher_assignments ta
        ON ta.class_id = se.class_id
       AND (ta.section_name = '' OR ta.section_name = se.section_name)
       AND ta.teacher_id = auth.uid()::text
       AND ta.is_active = TRUE
       AND CURRENT_DATE >= ta.effective_from
       AND (ta.effective_to IS NULL OR CURRENT_DATE <= ta.effective_to)
      WHERE se.student_id = students.id
    )
  );

DROP POLICY IF EXISTS enrollments_principal_all ON public.student_enrollments;
CREATE POLICY enrollments_principal_all ON public.student_enrollments
  FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS enrollments_teacher_assigned_select ON public.student_enrollments;
CREATE POLICY enrollments_teacher_assigned_select ON public.student_enrollments
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.teacher_assignments ta
      WHERE ta.class_id = student_enrollments.class_id
        AND (ta.section_name = '' OR ta.section_name = student_enrollments.section_name)
        AND ta.teacher_id = auth.uid()::text
        AND ta.is_active = TRUE
        AND CURRENT_DATE >= ta.effective_from
        AND (ta.effective_to IS NULL OR CURRENT_DATE <= ta.effective_to)
    )
  );

-- Student Attendance: Principal full access; Teacher only for assigned class/section and unlocked non-future dates
DROP POLICY IF EXISTS student_att_principal_all ON public.student_attendance;
CREATE POLICY student_att_principal_all ON public.student_attendance
  FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS student_att_teacher_select ON public.student_attendance;
CREATE POLICY student_att_teacher_select ON public.student_attendance
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.teacher_assignments ta
      WHERE ta.class_id = student_attendance.class_id
        AND (ta.section_name = '' OR ta.section_name = student_attendance.section_name)
        AND ta.teacher_id = auth.uid()::text
        AND ta.is_active = TRUE
        AND student_attendance.attendance_date >= ta.effective_from
        AND (ta.effective_to IS NULL OR student_attendance.attendance_date <= ta.effective_to)
    )
  );

DROP POLICY IF EXISTS student_att_teacher_insert_update ON public.student_attendance;
CREATE POLICY student_att_teacher_insert_update ON public.student_attendance
  FOR INSERT WITH CHECK (
    attendance_date <= CURRENT_DATE AND
    EXISTS (
      SELECT 1 FROM public.teacher_assignments ta
      WHERE ta.class_id = student_attendance.class_id
        AND (ta.section_name = '' OR ta.section_name = student_attendance.section_name)
        AND ta.teacher_id = auth.uid()::text
        AND ta.is_active = TRUE
        AND student_attendance.attendance_date >= ta.effective_from
        AND (ta.effective_to IS NULL OR student_attendance.attendance_date <= ta.effective_to)
    )
  );

-- Staff Attendance: Principal full access; Teacher read-only for OWN attendance
DROP POLICY IF EXISTS staff_att_principal_all ON public.staff_attendance;
CREATE POLICY staff_att_principal_all ON public.staff_attendance
  FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

DROP POLICY IF EXISTS staff_att_self_select ON public.staff_attendance;
CREATE POLICY staff_att_self_select ON public.staff_attendance
  FOR SELECT USING (staff_id = auth.uid()::text);

-- Attendance Locks: Readable by staff; Principal-only mutations
DROP POLICY IF EXISTS locks_read ON public.attendance_locks;
CREATE POLICY locks_read ON public.attendance_locks FOR SELECT USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS locks_write ON public.attendance_locks;
CREATE POLICY locks_write ON public.attendance_locks FOR ALL USING (public.acadaura_is_principal()) WITH CHECK (public.acadaura_is_principal());

-- Audit Logs: Principal-only read
DROP POLICY IF EXISTS audit_logs_principal_select ON public.audit_logs;
CREATE POLICY audit_logs_principal_select ON public.audit_logs
  FOR SELECT USING (public.acadaura_is_principal());
