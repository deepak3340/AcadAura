# AcadAura — Stack Migration & Persistence Report (`Phases 2 & 3`)

**Date:** 2026-11-30  
**Target Architecture:** HTML5 / CSS3 / Vanilla JS / Bootstrap 5 / Chart.js (Vercel) -> Python Flask + Gunicorn (Render) -> Supabase PostgreSQL (`psycopg` + `psycopg_pool`)

---

## 1. Stack Verification & Corrections Completed

1. **Canonical Single Backend (Python Flask)**
   - Verified `backend/app.py`, `backend/auth_middleware.py`, `backend/db.py`, `backend/domain.py`, `backend/login_lookup.py`, `backend/otp_service.py`, `backend/excel_service.py`, `backend/utils.py`, and all four modular blueprints (`auth_bp`, `attendance_bp`, `management_bp`, `reports_settings_bp`) as the sole canonical API backend.
   - Verified `Procfile` (`web: gunicorn backend.app:app`) and `gunicorn.conf.py` point directly to `backend.app:app`.
   - Fixed `backend/app.py` and `backend/otp_service.py` so both `FLASK_SECRET_KEY` and `SESSION_SECRET` work seamlessly.

2. **Created Canonical Python Dependency Manifest (`requirements.txt`)**
   - Added `/requirements.txt` covering: `Flask`, `Werkzeug`, `python-dotenv`, `gunicorn`, `psycopg[binary]`, `psycopg-pool`, `pandas`, `openpyxl`, `PyJWT`, `bcrypt`, and `supabase`.

3. **Excel Export Pipeline (`Pandas` + `OpenPyXL`)**
   - Updated `/backend/excel_service.py` with `normalize_table_with_pandas()` to normalize tabular attendance registers through `pandas.DataFrame` (handling `NaN`/`None` sanitization, numpy scalar unboxing, column padding, and `safe_cell()` formula-injection neutralization) prior to OpenPyXL worksheet generation, column auto-fit, dynamic wrap heights, freeze panes, AutoFilter, and A4 landscape print layout.

4. **Frontend -> Render Flask Origin Routing (`frontend/static/js/core.js`)**
   - Restored split-origin Vercel -> Render API resolution while retaining zero-config same-origin behavior on local development and Render hosts:
     - Respects explicit `<meta name="acadaura-api-base">` or `window.ACADAURA_API_BASE_URL` if provided.
     - Uses same-origin `''` automatically on `localhost`, `127.0.0.1`, `[::1]`, or `*.onrender.com`.
     - Routes cross-origin static deployments (such as Vercel `*.vercel.app`) to `https://forgettest.onrender.com`.

5. **Environment & E2E Test Harness Alignment**
   - Updated `.env.example` with empty placeholders (no secrets) for all runtime/pool/Gunicorn variables used by the backend.
   - Fixed `tests/e2e/run_server.py` `ROOT_DIR` resolution (`parent.parent.parent`) so `backend.app` imports cleanly when launched directly.
   - Updated `tests/e2e/README.md` to reference Supabase PostgreSQL (`DATABASE_URL`) rather than SQLite.

---

## 2. Supabase PostgreSQL Persistence & Migration Integrity (`Phase 3`)

### 2.1 Existing Tables Preserved (`supabase/migrations/001..005.sql`)
All 13 tables in `public` remain intact with existing foreign keys, check constraints, unique indexes, normalization triggers, and RLS policies:
- `school_settings`, `academic_years`, `users`, `user_sessions`
- `classes`, `sections`, `students`, `student_enrollments`
- `teacher_assignments`, `student_attendance`, `staff_attendance`, `attendance_locks`
- `holidays`, `weekly_offs`, `audit_logs`, `password_reset_otps`

### 2.2 Bootstrap & Connection Pool Fixes (`backend/db.py`)
- **Schema Check Before DDL:** `_bootstrap_if_needed()` now inspects `to_regclass('public.users')`, `to_regclass('public.password_reset_otps')`, and `to_regclass('public.idx_audit_logs_action_target_ts')` first instead of re-executing `001_acadaura_schema.sql` and `003_performance_indexes.sql` unconditionally on every Gunicorn worker startup.
- **Missing OTP Migration Fixed:** `_bootstrap_if_needed()` now applies `005_password_reset_otps.sql` and `006_performance_indexes.sql` when absent on fresh or partially migrated databases.
- **Non-Destructive Additive Indexes (`supabase/migrations/006_performance_indexes.sql`):**
  - `idx_audit_logs_action_target_ts` (`public.audit_logs (action, target_id, timestamp DESC)`)
  - `idx_students_lifecycle_name` (`public.students (lifecycle_status, full_name)`)
  - `idx_student_att_ay_date_status` (`public.student_attendance (academic_year_id, attendance_date, status)`)
- **Connection Pool Health & Timeouts:** Configured `connect_timeout=10`, pool acquire `timeout=15.0` (`DB_POOL_TIMEOUT`), `max_lifetime=300.0`, `max_idle=120.0`, `max_size=6` default (`DB_POOL_MAX`), and `check=ConnectionPool.check_connection` to guard against stale PgBouncer sockets.
