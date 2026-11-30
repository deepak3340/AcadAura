# AcadAura — School Attendance Management System

Secure attendance system for Principals and Teachers: student & staff attendance, academic years, class locks,
promotions, and Excel registers.

## Stack

| Layer | Technology |
| :-- | :-- |
| Backend | Python 3, **Flask** + **Blueprints**, REST APIs (`/api/*`), gunicorn |
| Database | **Supabase PostgreSQL** (SQL migrations in `supabase/migrations/`), `psycopg` with a **connection pool** |
| Auth | Server-side sessions (scrypt password hashes, opaque tokens, inactivity + absolute expiry), **role-based** checks on every endpoint (`principal` / `staff`), re-authentication for destructive actions |
| Frontend | HTML5, CSS3, **Vanilla JavaScript**, **Bootstrap 5**, **Chart.js** (all vendored in `frontend/static/vendor/` — no CDN, no build step) |
| Reports | **Pandas** (tables) + **OpenPyXL** (styling) → `.xlsx` |
| Dev | Git, environment variables, `requirements.txt`, `.env.example` |

## Project layout

```
backend/            Flask app, blueprints (auth, management, attendance, reports/settings), DB layer, tests
frontend/           index.html + static/{css,js,vendor}   (served by Flask, no Node needed)
supabase/migrations 001 schema · 002 RLS · 003 performance indexes (auto-applied) · 004 optional login-field cleanup
scripts/            diagnose_login.py  (why can't X sign in?)
tests/e2e/          optional jsdom UI smoke test
```

## Run locally

```bash
python -m venv .venv && source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                                     # then fill DATABASE_URL, FLASK_SECRET_KEY, SEED_PRINCIPAL_PASSWORD
python -m backend.app                                    # http://localhost:3000
```

Production: `gunicorn -c gunicorn.conf.py backend.app:app` (see `Procfile`, `docs/DEPLOYMENT_GUIDE.md`).

First start on an **empty** database creates the schema and a Principal from `SEED_PRINCIPAL_*`.
Existing data is never modified or dropped.

## Sign-in

Principals and teachers sign in with **UID, mobile number or email** + password. The lookup is tolerant of upper/lower
case, stray/invisible whitespace in stored values, `+91`/spaced phone numbers, and the Principal's school email from
Settings. If someone still cannot sign in:

```bash
python scripts/diagnose_login.py "principal@myschool.in"
```

## Security settings you must set in production

`APP_ENV=production`, a long random `FLASK_SECRET_KEY`, and `TRUSTED_PROXY_COUNT` (1 behind Render/Railway/Nginx, 0 if exposed directly) — see `.env.example` and `docs/SECURITY_AUDIT.md`. Serve over HTTPS only.

## Tests

```bash
python -m unittest discover -s backend/tests        # 21 tests: security, attendance rules, login variants, rate-limit/CSRF/XSS-safe exports, query budget
```

## Performance notes (what makes it fast)

* One pooled DB connection per request instead of a new TLS connection each time.
* Session validation is a single query; "last activity" is written at most every 30 s.
* Dashboards, class lists, attendance history and month registers use grouped queries (no per-row queries);
  calendar/policy/assignments are cached for the duration of a request.
* gzip for JSON/HTML/CSS/JS, long-lived caching for vendored libraries, no network call before the login screen shows.
* Use the Supabase **pooler** connection string in `DATABASE_URL` and a region close to your server.
