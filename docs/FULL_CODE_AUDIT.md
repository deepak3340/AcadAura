> **Note:** this document was written for the previous React/TypeScript frontend. The frontend is now Vanilla JS + Bootstrap 5 (`frontend/static/js/views/*`); the same screens, flows, API and database apply.

# AcadAura — Full Code Audit

## 1. Architecture Summary

The codebase was audited, migrated from legacy client-side/Express patterns, and stabilized on a unified architecture:

- **Backend**: Modular Python Flask application factory (`backend/app.py`) with four API blueprints:
  - `backend/blueprints/auth_bp.py`: `scrypt` authentication, rate limiting, server-side `user_sessions`, session heartbeat, password changes, Principal password resets.
  - `backend/blueprints/management_bp.py`: Academic Years lifecycle, Manual Student Promotions (`promoted`, `repeated`, `transferred`, `dropped`), Classes & Sections, Staff accounts, Effective-Dated Teacher Assignments, and Permanent Student Identities.
  - `backend/blueprints/attendance_bp.py`: Principal & Teacher dashboards, Student daily attendance marking/history, Attendance Locks/Unlocks, Staff attendance (7 marked statuses + `not_marked`), and Teacher monthly self-attendance.
  - `backend/blueprints/reports_settings_bp.py`: Student Daily/Monthly/Annual reports, Staff Monthly reports with attendance-weight `payableDays`, `openpyxl` `.xlsx` exports, School Profile, Policy Weights, Holidays, Weekly Offs, Audit Logs, and Archives.
- **Database Layer**: `backend/db.py` connects to **Supabase PostgreSQL** via `DATABASE_URL` using `psycopg`. If `DATABASE_URL` is absent at runtime, `/api/health` returns `databaseConfigured: false` and DB routes return HTTP `503` (zero silent SQLite or mock fallback).
- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 (`src/`) communicating exclusively via `/api/*` REST endpoints (`vite.config.ts` proxies `/api` to Flask in dev; Flask serves `dist/` directly in production).

## 2. Audit Findings & Resolutions

| Area | File Path | Issue / Gap Identified | Root Cause | Resolution Applied | Final Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Backend Runtime | `backend/app.py`, `backend/blueprints/*` | Required Python Flask server connected to Supabase PostgreSQL | Previous server ran Express (`server.ts`, `src/server/*`) | Replaced Express layer with modular Flask + `psycopg` + `openpyxl`; removed `server.ts` and `src/server/` | Resolved |
| Error Handling | `backend/app.py` | Unhandled `HTTPException` (e.g. 405 Method Not Allowed) fell into generic `Exception` handler and returned 500 | Missing `isinstance(err, HTTPException)` guard | Added explicit `HTTPException` pass-through returning proper JSON error & status code | Resolved |
| Python Compatibility | `backend/blueprints/attendance_bp.py` | Nested same-quote f-strings failed in Python 3.11 | PEP 701 syntax requires Python 3.12+ | Extracted clean helper string variables compatible with Python 3.11 | Resolved |
| Database Null-Safe Uniqueness | `supabase/migrations/001_acadaura_schema.sql`, `backend/db.py` | Standard SQL `UNIQUE (scope, academic_year_id, class_id, section_name, lock_date)` treats NULLs as distinct in PostgreSQL for `staff` locks | `academic_year_id` and `class_id` are `NULL` for staff locks | Added `idx_attendance_locks_nullsafe_unique` expression index using `COALESCE(..., '')` | Resolved |
| Unconfigured DB UX | `src/context/AuthContext.tsx`, `src/components/login/LoginScreen.tsx` | Missing clean setup banner when `DATABASE_URL` is unset | Health endpoint was not inspected by `AuthContext` | Added `/api/health` check + clean non-secret setup banner + removed header pill badge | Resolved |
| Scope & Dependencies | `package.json`, `requirements.txt` | Ensure strict attendance-only scope and clean launcher scripts | Node scripts pointed to `tsx server.ts` | Replaced with `scripts/dev.mjs` (Flask + Vite) and `scripts/start.mjs` (Gunicorn/Flask) | Resolved |
