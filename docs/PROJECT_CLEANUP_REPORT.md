# AcadAura — Project Cleanup & `.gitignore` Report (`Phases 4 & 5`)

**Date:** 2026-11-30  
**Audit Scope:** Safe removal of obsolete non-Flask artifacts and duplicate SQL files; `.gitignore` hardening.

---

## 1. Safety Verification Before Deletion

Before removing any file, repository-wide checks were executed:
- Searched references via `grep -rnE "package\.json|bun\.lock|server\.js|supabase/00|..."`.
- Verified `supabase/` vs `supabase/migrations/` file parity using `diff -rq supabase/ supabase/migrations/` (exit code `0`, zero byte differences across all 5 files).
- Confirmed neither `backend/`, `frontend/`, `Procfile`, `gunicorn.conf.py`, nor `tests/` imports any deleted artifact.

---

## 2. Files Safely Removed

| Deleted Path | Reason for Removal | Replacement / Preserved Canonical File |
|---|---|---|
| `/package.json` | Replaced stray Node/Express/ExcelJS manifest (which pointed to non-existent `server.js` and `src/*.js`) with a minimal, zero-dependency launcher delegating `dev`/`start`/`build`/`lint` to Python Flask + Gunicorn for preview runner compatibility | `/requirements.txt` + `/Procfile` + `/backend/app.py` (minimal launcher `/package.json` + optional jsdom test harness `/tests/e2e/package.json`) |
| `/bun.lock` | Lockfile generated for stray root `/package.json` | Not needed; Python dependencies declared in `/requirements.txt` |
| `/supabase/001_acadaura_schema.sql` | Byte-for-byte duplicate of canonical migration | `/supabase/migrations/001_acadaura_schema.sql` |
| `/supabase/002_rls_policies.sql` | Byte-for-byte duplicate of canonical migration | `/supabase/migrations/002_rls_policies.sql` |
| `/supabase/003_performance_indexes.sql` | Byte-for-byte duplicate of canonical migration | `/supabase/migrations/003_performance_indexes.sql` |
| `/supabase/004_normalize_login_fields.sql` | Byte-for-byte duplicate of canonical migration | `/supabase/migrations/004_normalize_login_fields.sql` |
| `/supabase/005_password_reset_otps.sql` | Byte-for-byte duplicate of canonical migration | `/supabase/migrations/005_password_reset_otps.sql` |

---

## 3. Files Intentionally Preserved

- `/backend/**` — canonical Flask application and test suite
- `/frontend/**` — HTML5/CSS3/Vanilla JS frontend and vendored Bootstrap 5 / Bootstrap Icons / Chart.js assets
- `/supabase/migrations/001..006*.sql` — canonical Supabase PostgreSQL schema, RLS, index, normalization, and OTP migrations
- `/tests/e2e/{package.json, e2e.js, run_server.py, README.md}` — optional jsdom end-to-end smoke suite
- `/scripts/diagnose_login.py` — standalone database login diagnostic script
- `/docs/**` — existing operational & audit documentation plus new phase reports
- `/requirements.txt`, `/.env.example`, `/Procfile`, `/gunicorn.conf.py`, `/README.md`

---

## 4. `.gitignore` Hardening (`Phase 5`)

Updated `/.gitignore` to cleanly exclude:
- **Python**: `__pycache__/`, `*.py[cod]`, `.venv/`, `venv/`, `build/`, `dist/`, `*.egg-info/`, `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/`, `.coverage`
- **Environment & Secrets**: `.env`, `.env.*` (with explicit exception `!.env.example`), `*.pem`, `*.key`
- **Node E2E Tooling**: `node_modules/`, package manager debug logs (while keeping `tests/e2e/package.json` tracked)
- **Frontend/Hosting**: `.vercel/`, `.next/`, `out/`
- **Databases, Logs & Temp Exports**: `*.db`, `*.sqlite*`, `*.log`, `*.xlsx`, `*.tmp`, `.playwright-cli/`
- **IDE & OS**: `.vscode/`, `.idea/`, `.DS_Store`, `Thumbs.db`
