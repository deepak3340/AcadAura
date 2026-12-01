# AcadAura — Backend & Frontend Performance Audit (`Phase 7`)

**Date:** 2026-11-30  
**Scope:** End-to-end latency, database query plans, Gunicorn/connection-pool concurrency, frontend timeout handling, and redundant API calls across `backend/` and `frontend/`.

---

## 1. Root Cause Analysis: `"Server response timed out. Please retry."`

1. **Premature 20s Client Timeout vs. Render Cold Start (`frontend/static/js/core.js`)**
   - `request()` in `core.js` hardcoded `const timeoutMs = 20000` (20 seconds).
   - Render Free web services sleep after 15 minutes of inactivity and typically take **25–55 seconds** for cold container boot + Gunicorn worker startup + PostgreSQL connection pool initialization. Any login or page-load `/api/auth/me` request during a cold start aborted at 20s with `AbortError`, surfacing `"Server response timed out. Please retry."`.
   - `AA.download()` also lacked an `AbortController` timeout and clear timeout feedback on slow Excel exports.

2. **No Silent Cold-Start Warmup or Safe Idempotent Retry (`frontend/static/js/app.js`, `core.js`)**
   - When an unauthenticated user landed on the login screen (`renderLogin()`), no background `/api/health` warmup ping was sent while they typed their UID/password, forcing the entire cold-start wait onto the `POST /api/auth/login` click.
   - Read-only `GET`/`HEAD` requests had no transient retry on cold-start `AbortError` or gateway `502`/`503`/`504` responses. (Conversely, mutating `POST`/`PUT`/`DELETE` requests must **never** be retried automatically to prevent duplicate writes.)

3. **Unconditional Startup DDL on Every Gunicorn Worker (`backend/db.py` — resolved in Phase 3)**
   - Previously, `_bootstrap_if_needed()` ran `001_acadaura_schema.sql` and `003_performance_indexes.sql` unconditionally on worker startup, adding cold-start lock contention and failing to check `005_password_reset_otps.sql`.
   - Pool initialization also lacked `check=ConnectionPool.check_connection`, `timeout`, and `connect_timeout`, risking hung queries behind idle PgBouncer connections.

---

## 2. Backend Performance Bottlenecks Identified

1. **`backend/blueprints/management_bp.py` (`list_students`) — Full-Table Fetch + Python Filtering**
   - `GET /api/students` previously executed `SELECT st.*, se.* ... FROM public.students st LEFT JOIN public.student_enrollments se ... ORDER BY st.full_name ASC` with **no `WHERE` clause**, pulling all students (including archived students and all classes/sections) over the network and filtering `lifecycle_status`, `classId`, `sectionName`, `search`, and teacher `allowed_pairs` in Python.
   - Pushing `lifecycle_status`, `class_id`, `section_name`, `ILIKE` search, and teacher assignment filters into SQL eliminates unnecessary row transfer and Python iteration.

2. **`backend/domain.py` (`check_calendar_day`, `is_teacher_assigned_on_date`) — Repeated Per-Iteration Work**
   - `check_calendar_day()` converted `hol["start_date"]` and `hol["end_date"]` via `to_date_str()` inside every single holiday iteration on every call — costing thousands of redundant calls across monthly/annual reports. Pre-normalizing active holidays once inside `_get_calendar_cache()` removes all loop string conversions.
   - `is_teacher_assigned_on_date()` queried `public.teacher_assignments` uncached even when checked repeatedly within a single request. Per-request memoization on `flask.g` avoids duplicate round-trips.

3. **`backend/blueprints/auth_bp.py` & `backend/otp_service.py` — Thread-Unsafe & Unbounded Rate-Limit Maps**
   - `gunicorn.conf.py` uses `worker_class = "gthread"` with `threads = 4`, yet `_login_attempts` (in `auth_bp.py`) and `_buckets` (in `otp_service.py`) mutated module-level `dict`s without a `threading.Lock()` and never evicted stale keys over long worker lifetimes.

4. **`gunicorn.conf.py` — Worker Timeout & Recycling Defaults**
   - Default `GUNICORN_TIMEOUT` of `60`s risked premature worker termination during heavy annual multi-class OpenPyXL report generation under cold DB conditions, and missing `max_requests` / `graceful_timeout` settings left worker memory unrecycled across long-running deployments.

---

## 3. Frontend Redundant Fetch & Double-Submit Bottlenecks Identified

1. **`frontend/static/js/views/principal-settings.js`**
   - Adding or deleting a holiday or updating weekly offs called `await loadAll()`, re-fetching 5 endpoints (`/api/settings`, `/api/calendar/holidays`, `/api/calendar/weekly-offs`, `/api/staff`, and up to 150 rows from `/api/audit-logs`) even though only holidays or weekly offs changed.
   - Holiday/weekly-off buttons also lacked in-flight disabled guards against rapid double-clicks.

2. **`frontend/static/js/views/principal-people.js`**
   - `loadMaster()` fetched `/api/academic-years`, `/api/classes`, `/api/staff`, and `/api/assignments` without `{ ttl }` cache options, and row action buttons (`status`, `toggle`, `del`) could fire duplicate requests on double-click.

3. **`frontend/static/js/views/principal-attendance.js` & `principal-classes.js`**
   - `#lock-stu`, `#lock-staff`, `[data-section]`, and `[data-add-section]` lacked button disable guards during async requests.

---

## 4. Attendance & Promotion Batch SQL + Diagnostics Fixes (`2026-12-01`)

1. **Batch Student Attendance Save (`backend/blueprints/attendance_bp.py` — `save_student_attendance`)**
   - Replaced per-student N+1 SQL `DELETE` / `INSERT ... ON CONFLICT` loops with upfront full-batch validation followed by at most **1 batch `DELETE ... WHERE student_id = ANY(%s)`** (for `clear`) and **1 batch `INSERT INTO public.student_attendance ... SELECT * FROM unnest(...) ON CONFLICT ... DO UPDATE`** (for present/absent/leave marks).

2. **Batch Staff Attendance Save (`backend/blueprints/attendance_bp.py` — `save_staff_attendance`)**
   - Validated all submitted staff rows before mutating state and consolidated writes into at most **1 batch `DELETE ... WHERE staff_id = ANY(%s)`** and **1 batch `INSERT INTO public.staff_attendance ... SELECT * FROM unnest(...) ON CONFLICT ... DO UPDATE`**.

3. **Principal Dashboard Scalar Subquery Consolidation (`backend/blueprints/attendance_bp.py` — `principal_dashboard`)**
   - Combined 3 separate archived record `COUNT(*)` queries (archived years, classes, and students) into 1 combined scalar subquery.

4. **Lock Metadata Join (`backend/domain.py` — `get_attendance_lock`)**
   - Left-joined `public.users` inside `get_attendance_lock()` so `locked_by_name` is returned without an extra user lookup query.

5. **Promotion Enrollment Prefetch (`backend/blueprints/management_bp.py` — `execute_promotions`)**
   - Prefetched all source and target academic-year enrollments in **2 batch `ANY(%s)` queries** and validated every promotion decision before opening DB writes.

6. **Health Check & Sanitized Request Observability (`backend/app.py`)**
   - Extended `GET /api/health` with explicit `"database": "connected" | "error" | "unconfigured"` status.
   - Added `start_request_tracking` / `add_security_and_compression` hooks generating `X-Request-ID` headers and logging sanitized `api_request` timings (`request_id`, `method`, `path`, `status`, `duration_ms`, `error_category`) without exposing credentials or bodies.
   - Verified via `backend/tests/test_api_and_batch_perf.py` (including query-budget assertions capping 50 student rows and 30 staff rows to at most `1` batch INSERT + `1` batch DELETE).

