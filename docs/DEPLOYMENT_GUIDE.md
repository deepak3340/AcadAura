# AcadAura — Deployment Guide

## Architecture

- **Web/API**: Flask app `backend.app:app` served by **gunicorn** (`gunicorn.conf.py`). It serves `/api/*` and the static
  Vanilla-JS frontend from `frontend/` — there is no build step and no Node runtime.
- **Database**: Supabase PostgreSQL through `DATABASE_URL` (psycopg connection pool, TLS enforced by default).

## Steps

1. **Database** – in the Supabase SQL editor run `supabase/migrations/001_acadaura_schema.sql` then `002_rls_policies.sql`
   (skip if your database already has the tables). `003_performance_indexes.sql` is applied automatically at startup and is safe to
   run by hand too. `004_normalize_login_fields.sql` is optional (see README → Sign-in).
2. **Environment** – set the variables from `.env.example` on the server (at minimum `DATABASE_URL`, `FLASK_SECRET_KEY`).
   Prefer the Supabase **pooler** URL. Keep `WEB_CONCURRENCY × DB_POOL_MAX` below your connection limit.
3. **Install & run**
   ```bash
   pip install -r requirements.txt
   gunicorn -c gunicorn.conf.py backend.app:app
   ```
4. **Verify** – `GET /api/health` → `{"status":"ok"}`, then sign in.

Never commit `.env`; rotate any credential that was ever shared in a zip/chat.

## Split hosting: Vercel frontend + Render API

When the static frontend is deployed to Vercel and Flask is deployed to Render:

1. The frontend API base URL is configured in `frontend/static/js/core.js` as `https://forgettest.onrender.com`. Update that constant if the Render service URL changes.
2. In Render, set `CORS_ALLOWED_ORIGINS` to the exact Vercel production origin, for example `https://forgettest-frontend.vercel.app` (no trailing slash). For multiple trusted origins, separate them with commas.
3. Redeploy the Render service after changing its environment variables.
4. Deploy the `frontend/` directory to Vercel with no build command and no output directory override.
5. The frontend sends the session token in the `Authorization: Bearer ...` header. Cross-origin cookies are not required. Excel downloads also require the backend to expose the `Content-Disposition` response header, which the CORS handler does.
6. Verify `https://forgettest.onrender.com/api/health`, then test login, authenticated pages, forgot-password OTP, and Excel export from the Vercel URL.

Only add Vercel domains that you control to `CORS_ALLOWED_ORIGINS`; do not use `*` for production.
