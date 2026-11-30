# AcadAura — Database & Supabase Audit

## 1. Schema & Migrations

- **Core Schema (`supabase/migrations/001_acadaura_schema.sql`)**: Defines 14 normalized PostgreSQL tables:
  1. `users` (`principal`, `staff`) with `scrypt` hashed passwords (`password_hash`)
  2. `user_sessions` (server-side session tokens, inactivity & expiration tracking)
  3. `school_settings` (singleton row `id = 1`, school metadata + policy weights + session timeout limits)
  4. `academic_years` (`upcoming`, `active`, `closed`; partial unique index `idx_single_active_academic_year` guarantees at most 1 active year)
  5. `classes` & `sections`
  6. `teacher_assignments` (date-effective `effective_from` .. `effective_to`, overlap validation in `backend/blueprints/management_bp.py`)
  7. `students` (permanent student identity independent of academic year)
  8. `student_enrollments` (`UNIQUE (student_id, academic_year_id)` prevents duplicate enrollments per academic year while preserving multi-year history)
  9. `student_attendance` (`UNIQUE (enrollment_id, attendance_date)` and `UNIQUE (student_id, academic_year_id, attendance_date)`)
  10. `staff_attendance` (`UNIQUE (staff_id, attendance_date)`, stores 7 marked states; absence of row = `not_marked`)
  11. `attendance_locks` (protected by `idx_attendance_locks_nullsafe_unique` on `(scope, COALESCE(academic_year_id, ''), COALESCE(class_id, ''), section_name, lock_date)`)
  12. `holidays` (`all`, `students_only`, `staff_only`)
  13. `weekly_offs` (`all`, `students_only`, `staff_only`)
  14. `audit_logs` (immutable operational trail)
- **RLS Policies (`supabase/migrations/002_rls_policies.sql`)**: Enables Row Level Security across all 14 tables so direct unauthenticated/client access is locked down while the server-side Flask `psycopg` connection performs role-authorized operations.

## 2. Historical Data Preservation Guarantees

- Promoting a student in `POST /api/promotions/execute` inserts a new row into `student_enrollments` linked via `previous_enrollment_id` and leaves all previous-year `student_enrollments` and `student_attendance` rows untouched.
- Reports query `student_enrollments` + `student_attendance` scoped by `(academic_year_id, class_id, section_name)`, so `2026–27` Class 5 registers remain accurate after a student moves to Class 6 in `2027–28`.
- Staff and student calendar rules (`holidays` and `weekly_offs`) evaluate scope cleanly (`students_only` vs `staff_only` vs `all`).
