# AcadAura — Complete Architecture Audit (`Phase 1`)

**Date:** 2026-11-30  
**Repository:** `AcadAura` (School Attendance Management System)  
**Audit Scope:** Full-repository inspection prior to stack finalization, persistence hardening, cleanup, responsiveness fixes, and performance optimization.

---

## 1. Executive Summary

AcadAura is a school attendance management system serving **Principals** and **Teachers / Staff** across:
- Multi-identifier login (UID, mobile number, email) with `scrypt` password verification and optional Supabase Auth fallback
- Role-based access control (`principal` vs `staff`) with teacher class/section date-window assignment scoping
- Academic Year lifecycle (`upcoming` -> `active` -> `closed`), student enrollment, mid-year enrollment, and year-end bulk promotion
- Student and Staff attendance marking, date locks, working-day calendar rules (holidays & weekly offs), attendance weights, and audit logs
- Daily, Monthly, and Annual reports with Chart.js visualizations and `.xlsx` register exports
- Email OTP password reset using Resend + HMAC-SHA256

Inspection revealed that the core **Python Flask** backend (`backend/`) and **Vanilla JS + Bootstrap 5 + Chart.js** frontend (`frontend/`) are present and largely well-structured, **but** several stack-consistency, persistence, deployment, responsiveness, and latency defects exist—alongside stray root Node.js artifacts (`package.json`, `bun.lock`) and duplicate SQL migration files.

---

## 2. Current vs. Target Architecture Comparison

| Layer | Target Stack | Inspected State Before Remediation | Status / Action Needed |
|---|---|---|---|
| **Frontend UI** | HTML5, CSS3, Vanilla JS, Bootstrap 5, Chart.js | `frontend/index.html`, `frontend/static/css/app.css`, `frontend/static/js/*.js`, vendored Bootstrap 5.3 + Bootstrap Icons + Chart.js | **Keep**, fix Vercel->Render API base routing, cold-start timeout/retry behavior, and mobile/tablet responsiveness |
| **Backend Runtime** | Python Flask (single canonical backend) | `backend/app.py` + 4 blueprints (`auth_bp`, `attendance_bp`, `management_bp`, `reports_settings_bp`) **PLUS** stray root `/package.json` & `/bun.lock` referencing Express/ExcelJS/non-existent `server.js` | **Keep Flask**, remove stray root `/package.json` & `/bun.lock`, create missing `requirements.txt` |
| **Database** | Supabase PostgreSQL (`psycopg` + `psycopg_pool`) | `supabase/migrations/001..005.sql` + identical duplicate copies in `supabase/001..005.sql`; `backend/db.py` skips `005_password_reset_otps.sql` during bootstrap | **Keep Supabase PostgreSQL**, fix `_bootstrap_if_needed()`, tune pool health/timeouts, add `006_performance_indexes.sql`, remove duplicate `supabase/00*.sql` |
| **Authentication** | Flask server-side sessions + Bearer/HttpOnly cookie + re-auth + RBAC | `backend/auth_middleware.py`, `backend/blueprints/auth_bp.py`, `backend/login_lookup.py` | **Keep & verify** (`scrypt`, `sha256_` session hashes, inactivity + max lifetime, reauth window, RLS JWT claims) |
| **Email OTP** | Resend API + HMAC-SHA256 | `backend/otp_service.py` | **Keep**, add thread-safe bounded rate-limit storage & `FLASK_SECRET_KEY` fallback |
| **Excel Exports** | Pandas + OpenPyXL | `backend/excel_service.py` uses OpenPyXL only (no Pandas); formula-injection protection & auto-fit formatting already present | **Upgrade** to integrate Pandas DataFrame normalization cleanly into `build_register_workbook()` alongside OpenPyXL styling |
| **Hosting** | Frontend on Vercel, Backend on Render (`gunicorn`), DB on Supabase | `Procfile` (`gunicorn backend.app:app`), `gunicorn.conf.py`, `.env.example`, `frontend/static/js/core.js` (`API_BASE_URL` overwritten to `''`) | **Fix** `core.js` split-origin API resolution (`https://forgettest.onrender.com` on non-Render/non-local hosts), sync `.env.example` & `gunicorn.conf.py` |

---

## 3. Repository Inventory & Findings

### 3.1 Root Files
- `Procfile` (`web: gunicorn backend.app:app`) and `gunicorn.conf.py` properly target `backend.app:app`.
- **`requirements.txt` is missing** even though `README.md` and `docs/DEPLOYMENT_GUIDE.md` require `pip install -r requirements.txt`.
- **Stray Node artifacts**: Root `/package.json` (declaring `express`, `cookie-parser`, `dotenv`, `exceljs`, and non-existent `server.js` / `src/*.js`) and `/bun.lock` violate the canonical Flask stack and must be removed.
- `.env.example` omits several backend/Gunicorn env vars already read by Python code (`FLASK_SECRET_KEY`, `SUPABASE_DB_URL`, `DB_POOL_MIN`, `DB_POOL_MAX`, `WEB_CONCURRENCY`, `GUNICORN_THREADS`, `GUNICORN_TIMEOUT`, `LOG_LEVEL`, `TRUSTED_PROXY_COUNT`, `PORT`).

### 3.2 Backend Modules (`backend/`)
- `backend/app.py`: Security headers (CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`), strict `CORS_ALLOWED_ORIGINS` origin allowlisting, static/vendor cache control, gzip compression (`>= 1024B`), `/api/health` readiness endpoint. Reads `FLASK_SECRET_KEY` only (should also support `SESSION_SECRET` fallback from `.env.example`).
- `backend/db.py`:
  - Uses `psycopg_pool.ConnectionPool` and injects Supabase RLS JWT claims (`request.jwt.claim.sub`, `request.jwt.claims`) per request when authenticated.
  - **Defect 1**: `_bootstrap_if_needed()` unconditionally executes `001_acadaura_schema.sql` and `003_performance_indexes.sql` on startup of every Gunicorn worker, creating DDL lock contention on cold starts.
  - **Defect 2**: `_bootstrap_if_needed()` omits `005_password_reset_otps.sql` (fresh DBs lack `password_reset_otps` unless applied manually).
  - **Defect 3**: `ConnectionPool` lacks `connect_timeout`, `timeout` (acquire), `max_lifetime`, `max_idle`, and `check=ConnectionPool.check_connection`—exposing requests to stale PgBouncer sockets or indefinite hangs.
- `backend/blueprints/auth_bp.py`:
  - Rate limits logins (`_login_attempts` in-memory + `audit_logs` persistent backstop). `_login_attempts` has no pruning or thread lock under `gthread` (`threads=4`).
  - `_check_db_rate_limit` filters `(action, target_id, timestamp)` without a composite index on `audit_logs`.
- `backend/blueprints/management_bp.py`:
  - `list_students()` performs an unfiltered `SELECT` across all students and joins/filters `lifecycle_status`, `class_id`, `section_name`, `search`, and teacher `allowed_pairs` in Python instead of SQL.
- `backend/domain.py`:
  - `check_calendar_day()` converts `start_date`/`end_date` strings repeatedly inside tight date loops during annual/monthly reports.
  - `is_teacher_assigned_on_date()` queries DB repeatedly when marking/checking rows in loops without request-level memoization.
- `backend/excel_service.py`:
  - Produces well-formatted `.xlsx` registers with formula-injection neutralization (`safe_cell`), line-wrap height calculation, frozen headers, AutoFilter, and print setup—using `openpyxl` alone without `pandas`.

### 3.3 Database Migrations (`supabase/`)
- Canonical directory is `supabase/migrations/` containing `001_acadaura_schema.sql` through `005_password_reset_otps.sql` (13 tables, helper functions, RLS policies, performance indexes, login-field normalization trigger, OTP table).
- `supabase/001_acadaura_schema.sql` .. `supabase/005_password_reset_otps.sql` at the `supabase/` root are byte-for-byte duplicates of `supabase/migrations/001..005.sql` (verified via `diff -rq supabase/ supabase/migrations/`).

### 3.4 Frontend (`frontend/`)
- `frontend/static/js/core.js`:
  - `API_BASE_URL` was set to `''` with an inaccurate comment (`// API is served from the same Node.js origin.`), breaking Vercel -> Render cross-origin requests.
  - Hardcoded 20s request timeout (`timeoutMs = 20000`) causes `"Server response timed out. Please retry."` during Render Free cold starts (~30–55s).
  - No background `/api/health` warmup ping when login renders; no safe idempotent `GET` retry on transient timeout/502/503/504.
- Mobile/Tablet UI (`app.css` + view modules):
  - `.aa-seg` (4-option P/A/L/Clear control) does not wrap on `<576px`, overflowing table cells on `320px–430px` screens.
  - `#audit-q` enforces inline `min-width:260px`; several card headers lack `flex-wrap`; filter rows use `col-6` at `320px`; table selects/inputs in attendance and promotions lack minimum readable widths inside horizontal scroll containers.

### 3.5 Tests (`backend/tests/`, `tests/e2e/`)
- `backend/tests/test_acadaura.py`, `test_excel_readability.py`, `test_login_and_performance.py` cover core utils, CORS, headers, auth, login lookup normalization, and Excel math/readability.
- `tests/e2e/run_server.py` has a path bug (`Path(__file__).resolve().parent.parent` points to `tests/` instead of repository root), and `tests/e2e/README.md` inaccurately describes a "throw-away SQLite DB".

---

## 4. Prioritized Remediation Plan (Phases 2–9)

1. **Phases 2 & 3 (Stack & Supabase Persistence)**: Add `requirements.txt`, integrate `pandas` into `excel_service.py`, fix `db.py` pooling + idempotent bootstrap (`001..006`), add `006_performance_indexes.sql`, restore Vercel/Render/local `API_BASE_URL` auto-resolution in `core.js`, sync `.env.example`, fix `tests/e2e/run_server.py` & `README.md`.
2. **Phases 4 & 5 (Cleanup & `.gitignore`)**: Delete `/package.json`, `/bun.lock`, and duplicate `/supabase/00*.sql`; harden `.gitignore`.
3. **Phase 6 (Mobile & Tablet Responsiveness)**: Audit and fix `320px–1440px` layouts across `app.css`, `core.js`, `app.js`, and all view scripts while preserving branding, palette, and desktop layout.
4. **Phase 7 (Performance & Timeout Elimination)**: Eliminate Render cold-start 20s timeout failures, optimize `domain.py` calendar/assignment checks, push `list_students()` filters to SQL, make rate limiters thread-safe/bounded, reduce redundant frontend `loadAll()` calls, and add duplicate-submit protection.
5. **Phases 8 & 9 (Testing & Final Docs)**: Execute all runnable checks, verify syntax/imports/configs, and publish honest final reports.
