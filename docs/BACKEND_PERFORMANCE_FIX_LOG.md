# AcadAura — Backend & Frontend Performance Fix Log (`Phase 7`)

**Date:** 2026-11-30  
**Companion Audit:** `docs/BACKEND_PERFORMANCE_AUDIT.md`

---

## 1. Backend & Worker Fixes Applied

1. **`backend/domain.py`**
   - Pre-normalized active holiday start/end date strings (`start_d`, `end_d`) inside `_get_calendar_cache(conn)` once per request so `check_calendar_day()` executes pure string comparisons instead of calling `to_date_str()` on every loop iteration.
   - Added per-request memoization cache (`g._acadaura_assign_cache`) in `is_teacher_assigned_on_date()` to eliminate duplicate DB round-trips within attendance mark/read handlers while keeping behavior identical outside Flask request contexts.

2. **`backend/blueprints/management_bp.py` (`list_students`)**
   - Replaced full-table Python filtering with parameterized SQL `WHERE` conditions covering:
     - `st.lifecycle_status <> 'archived'` (when `includeArchived` is not `'true'`)
     - Teacher `allowed_pairs` `(se.class_id, COALESCE(se.section_name, ''))` scope
     - `se.class_id = %s` and `COALESCE(se.section_name, '') = %s` filters
     - Escaped `LOWER(...) LIKE %s ESCAPE '\'` search across `full_name`, `roll_no`, `admission_no`, and `guardian_name`
   - Replaced `SELECT st.*` with explicit columns while preserving exact API payload fields and `roll_sort_key` ordering.

3. **`backend/blueprints/auth_bp.py` & `backend/otp_service.py`**
   - Added `threading.Lock()` protection (`_login_attempts_lock`, `_buckets_lock`) around module-level sliding-window rate-limit maps for safe concurrent access under Gunicorn `gthread` (`threads=4`).
   - Added bounded periodic expired-entry pruning (`len > 500`) to prevent unbounded memory growth on long-lived workers.

4. **`gunicorn.conf.py`**
   - Raised default `GUNICORN_TIMEOUT` from `60`s to `90`s to accommodate cold-start DB queries and heavy multi-class OpenPyXL report exports cleanly.
   - Added `graceful_timeout = 30`, `max_requests = int(os.getenv("GUNICORN_MAX_REQUESTS", "1000"))`, and `max_requests_jitter = 100` for staggered worker memory recycling.

5. **Database Pool & Indexes (Verified from Phase 3)**
   - `backend/db.py`: `to_regclass` fast schema verification before DDL, `ConnectionPool.check_connection` health check, `connect_timeout=10`, `timeout=15.0`, `max_lifetime=300.0`, `max_idle=120.0`.
   - `supabase/migrations/006_performance_indexes.sql`: additive indexes on `audit_logs(action, target_id, timestamp DESC)`, `students(lifecycle_status, full_name)`, and `student_attendance(academic_year_id, attendance_date, status)`.

---

## 2. Frontend Cold-Start Timeout & Request Optimization Fixes

1. **`frontend/static/js/core.js`**
   - Raised default API timeout in `request()` from `20000`ms to `45000`ms (with optional `options.timeoutMs` override) so Render Free cold starts do not prematurely trigger `"Server response timed out. Please retry."`.
   - Added **1 automatic transient retry** (1200ms backoff) restricted strictly to idempotent `GET` and `HEAD` requests (when `!options.noRetry`) on `AbortError`, network failures, or gateway `502`/`503`/`504` statuses. Mutating `POST`/`PUT`/`DELETE` requests never auto-retry.
   - Added `AbortController` (`60000`ms) and user-friendly timeout error handling to `AA.download()`.
   - Added `AA.warmup()` one-time non-blocking `/api/health` ping.

2. **`frontend/static/js/app.js`**
   - Invokes `AA.warmup()` inside `renderLogin()` so Render begins waking up silently while the user enters credentials.

3. **`frontend/static/js/views/principal-settings.js`**
   - Added `{ ttl: 30000 }` caching to initial `/api/staff` read.
   - Replaced post-mutation `await loadAll()` calls on Holidays and Weekly Offs with targeted `reloadHolidays()` / `reloadWeeklyOffs()` calls (eliminating 4 unnecessary API re-fetches including `/api/audit-logs` per calendar edit).
   - Added disabled button guards during holiday, weekly-off, and school-profile submissions.

4. **`frontend/static/js/views/principal-people.js`**
   - Added `{ ttl: 30000 }` caching to `loadMaster()` (`/api/academic-years`, `/api/classes`, `/api/staff`, `/api/assignments`) — automatically invalidated on any `AA.post`/`AA.put`/`AA.del` mutation.
   - Disabled row action buttons (`status`, `toggle`, `del`) while requests are in flight to prevent duplicate submissions.

5. **`frontend/static/js/views/principal-attendance.js` & `frontend/static/js/views/principal-classes.js`**
   - Added disabled button guards on `#lock-stu`, `#lock-staff`, `[data-section]`, and `[data-add-section]` during async requests.

6. **`frontend/index.html`**
   - Bumped `?v=` cache-busting query strings (`app.css?v=2`, `core.js?v=3`, `app.js?v=3`, view modules `?v=2`).
