# AcadAura — Local Network Connectivity & Mobile API Audit

**Date:** 2026-12-01  
**Symptom Investigated:** Mobile browsers on the same Wi-Fi network opened `http://<laptop-lan-ip>:3000/` and `GET /api/health` successfully, yet clicking **Sign In** displayed `"Unable to reach the server. Check your connection and retry."` with zero `POST /api/auth/login` entries in local Flask logs.

---

## 1. Root Cause Analysis

1. **Primary Root Cause — `API_BASE_URL` Mismatch in `frontend/static/js/core.js`**
   - Previously, `core.js` only returned same-origin `''` for `localhost`, `127.0.0.1`, `[::1]`, and `*.onrender.com`.
   - Any private LAN IPv4 address (`192.168.x.x`, `10.x.x.x`, `172.16.x.x–172.31.x.x`, `169.254.x.x`) or `.local` mDNS host fell through to the remote Render URL (`https://forgettest.onrender.com`).
   - Because Flask's `Content-Security-Policy` restricts XHR/fetch to `connect-src 'self'` (and cross-origin LAN-to-Render POSTs lack CORS allowlisting), the browser blocked `POST https://forgettest.onrender.com/api/auth/login` client-side before any request left for the local Flask server—producing `"Unable to reach the server. Check your connection and retry."` with nothing logged by local Flask.

2. **Secondary LAN Traps Fixed**
   - **HSTS over plain HTTP (`backend/app.py`):** `Strict-Transport-Security` previously fired whenever `APP_ENV=production` even on local `http://` LAN traffic, risking automatic browser HTTPS upgrades against a plain HTTP dev server. Now sent strictly `if request.is_secure:`.
   - **Session cookie `Secure` flag (`backend/blueprints/auth_bp.py`):** Previously gated on `APP_ENV == "production"`, which could block cookie transmission on local HTTP LAN testing when `.env` sets `APP_ENV=production`. Now set with `secure=bool(request.is_secure)` (`ProxyFix` marks proxied HTTPS on Render/Cloud Run as secure while plain HTTP LAN remains `False`).
   - **Flask `__main__` debug flag (`backend/app.py`):** Explicitly binds `host="0.0.0.0"`, `port=int(os.getenv("PORT") or "3000")`, with `debug=False`.

---

## 2. Updated URL Resolution Matrix (`frontend/static/js/core.js`)

Implemented `normalizeApiBase()`, `isPrivateIPv4Host()`, `resolveApiBaseUrl()`, and `resolveApiUrl()`:

| Origin / Configuration | Resolved `AA.API_BASE_URL` | Resulting `/api/auth/login` Target |
|---|---|---|
| `http://localhost:3000` / `*.localhost` | `""` (same-origin) | `/api/auth/login` |
| `http://127.0.0.1:3000` / `127.x.x.x` / `[::1]` | `""` (same-origin) | `/api/auth/login` |
| `http://192.168.x.x:3000` | `""` (same-origin) | `/api/auth/login` |
| `http://10.x.x.x:3000` | `""` (same-origin) | `/api/auth/login` |
| `http://172.16.x.x:3000` – `http://172.31.x.x:3000` | `""` (same-origin) | `/api/auth/login` |
| `http://169.254.x.x:3000` / `http://host.local:3000` | `""` (same-origin) | `/api/auth/login` |
| `https://<service>.onrender.com` / `*.run.app` | `""` (same-origin) | `/api/auth/login` |
| Static `https://<site>.vercel.app` (no override) | `https://forgettest.onrender.com` | `https://forgettest.onrender.com/api/auth/login` |
| `window.ACADAURA_API_BASE_URL` or `<meta name="acadaura-api-base">` | Normalized origin (trailing `/` and accidental `/api` stripped) | `<configured>/api/auth/login` |

---

## 3. Server Binding, Structured Diagnostics & Windows LAN Setup

- **Server Binding (`backend/app.py` & `gunicorn.conf.py`):** Listens on `0.0.0.0:3000`, serving both `/`, `/static/*`, and `/api/*` from the same origin.
- **Health Endpoint (`GET /api/health`):** Returns JSON with `"database": "connected" | "error" | "unconfigured"`, `dbReachable`, `databaseConfigured`, `X-Request-ID`, and `Cache-Control: no-store`.
- **Sanitized Request Logs (`backend/app.py`):** Logs `request_id`, `method`, `path`, `status`, `duration_ms`, and `error_category` on `/api/*` and error responses without logging passwords, OTPs, tokens, or `Authorization` headers.
- **Windows Laptop Firewall Checklist (when testing on physical Wi-Fi):**
  1. Ensure the Wi-Fi connection on the Windows laptop is set to **Private** network profile (not Public).
  2. Allow inbound **TCP port `3000`** only on the **Private** profile in Windows Defender Firewall (e.g., `New-NetFirewallRule -DisplayName "AcadAura Local Dev 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Profile Private -Action Allow`).
  3. Find the laptop's Wi-Fi IPv4 address via `ipconfig` and open `http://<WiFi-IPv4>:3000/` on the mobile phone.

---

## 4. Verification Summary

- **Automated JS Unit Tests (`tests/unit/test_core_api_url.js`):** 4/4 tests pass covering loopback, private IPv4 ranges (`10.x`, `172.16-31.x`, `192.168.x`, `169.254.x`), public IP rejection (`172.32.0.1`), `.local`, Render, Cloud Run, Vercel, and explicit overrides with `/api/` suffix normalization.
- **Live Server + Playwright Login Request Check:** Confirmed `window.AA.API_BASE_URL === ""` and clicking **Sign In** dispatches `POST http://127.0.0.1:3000/api/auth/login` (never `forgettest.onrender.com`).
- **Python Header/Security Tests (`backend/tests/test_api_and_batch_perf.py`):** Verified `/api/health` fields, `X-Request-ID`, no `Strict-Transport-Security` header on plain HTTP even when `APP_ENV=production`, and HSTS enabled when `X-Forwarded-Proto: https` is present.
- **Manual Check Pending User Environment:** Testing from a physical phone over the user's Windows Wi-Fi network against a configured `DATABASE_URL` cannot be executed inside this isolated container (which lacks `DATABASE_URL` and local Wi-Fi hardware).
