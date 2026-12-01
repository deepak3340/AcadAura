# AcadAura — Verification & Test Report

**Date:** 2026-12-01  
**Environment:** Isolated container (`Python 3`, `Gunicorn` on `0.0.0.0:3000`, `Node.js`, headless Chromium via `playwright-cli`; `DATABASE_URL` not configured in container).

---

## 1. Automated Backend Unit & Query-Budget Tests

Command:
```bash
python3 -m unittest -v \
  backend.tests.test_login_and_performance \
  backend.tests.test_excel_readability \
  backend.tests.test_acadaura \
  backend.tests.test_api_and_batch_perf
```

- **Result:** **23 passed, 1 skipped** (`SupabaseIntegrationTests.test_live_supabase_db_ping` skipped because `DATABASE_URL` is unset in the test environment).
- **Coverage Verified:**
  - `test_login_and_performance.py`: Login identifier normalization (UID, mobile/+91, email with whitespace/NBSP/zero-width chars, school email fallback), rate limiting & proxy spoofing protection, audit log masking, and calendar query budgets.
  - `test_excel_readability.py`: OpenPyXL attendance report generation, formula-injection escaping, header readability, and styling.
  - `test_acadaura.py`: Session rules, CSRF/security policies, attendance & lock rules, promotions.
  - `test_api_and_batch_perf.py`: `/api/health` connected JSON + `X-Request-ID` + sanitized logging, HTTP LAN vs HTTPS `Strict-Transport-Security` header gating, and single-batch SQL query budgets (`1` INSERT + `1` DELETE for 50 student attendance rows and 30 staff attendance rows).

---

## 2. Automated Frontend Unit & Syntax Tests

- **`node --test tests/unit/test_core_api_url.js`:** **4/4 passed**
  - Verifies `resolveApiBaseUrl` & `resolveApiUrl` across `localhost`, `127.0.0.1`, `127.0.1.1`, `[::1]`, `192.168.x.x`, `10.x.x.x`, `172.16.x.x–172.31.x.x`, `169.254.x.x`, `*.local`, `*.onrender.com`, `*.run.app`, `*.vercel.app`, public IP rejection (`172.32.0.1`), and explicit `ACADAURA_API_BASE_URL` / meta tag normalization (stripping trailing `/` and `/api`).
- **Syntax Validation (`node --check`):** Passed across all files in `frontend/static/js/*.js` and `frontend/static/js/views/*.js`.

---

## 3. Live Server & Browser (`playwright-cli`) Verification

1. **Live Gunicorn HTTP Checks (`http://127.0.0.1:3000`):**
   - `curl -i http://127.0.0.1:3000/api/health` verified `503` JSON with `"database": "unconfigured"`, `X-Request-ID`, `Cache-Control: no-store`, `Content-Security-Policy` (`connect-src 'self'`), and **no** `Strict-Transport-Security` header over plain HTTP.
   - Playwright live click on **Sign In** verified `window.AA.API_BASE_URL === ""` and request URL `POST http://127.0.0.1:3000/api/auth/login` (never `forgettest.onrender.com`).
2. **Responsive UI & Error-Recovery Checks (Mocked `/api/*` Payloads in Chromium):**
   - Checked **Principal** (`Dashboard`, `Attendance`, `People` + `Add Student` modal, `Classes`, `Reports`, `Settings`) and **Teacher** (`Dashboard`, `Attendance`, `My Summary`) screens at `320x568`, `360x740`, `390x844`, `768x1024`, and `1440x900` with `scrollWidth <= innerWidth` across all screens.
   - Verified mobile drawer (`#menu-btn` -> `.aa-sidebar.open`, `body.aa-drawer-open`, settled `left: 0` at `390x844`, Escape/close dismissal).
   - Verified automatic 1x transient `503` GET retry plus manual `[data-retry]` retry recovery on consecutive `503` failures.
   - *(Note: Authenticated screen checks used Playwright `page.route('**/api/**')` mocked responses because no live PostgreSQL database is connected in this container.)*

---

## 4. Manual Verification Required in Target Environment

Because this isolated container has no `DATABASE_URL` and cannot connect a physical phone over your Windows Wi-Fi LAN:
1. Run with your real `.env` (`DATABASE_URL` populated) and verify `GET http://localhost:3000/api/health` returns `200` with `"database": "connected"`.
2. Ensure Windows Defender Firewall allows inbound **TCP port `3000`** on the **Private** network profile.
3. Open `http://<laptop-wifi-ipv4>:3000/` on a mobile phone on the same Wi-Fi, sign in with real Principal/Teacher credentials, mark & save attendance, and export an Excel report end-to-end.
