# AcadAura — Security Audit

## 1. Authentication & Credential Protection

- **Password Hashing (`backend/utils.py`)**: Uses Python's `hashlib.scrypt(n=16384, r=8, p=1, dklen=64)` with per-user random 16-byte hex salts and constant-time comparison via `hmac.compare_digest`.
- **Password Policy**: Minimum 8 characters, at least one letter, at least one digit, no leading/trailing spaces.
- **No Plaintext Secrets**: No default passwords are hardcoded in client bundles or documentation; empty DB Principal bootstrap reads `SEED_PRINCIPAL_PASSWORD` strictly from server environment variables (`backend/db.py`).
- **Response Sanitization (`sanitize_user`)**: `password_hash` is stripped from all API responses.

## 2. Session & Access Control

- **Server-Side Sessions (`backend/auth_middleware.py`)**: Bearer tokens (`acadaura_session`) are validated on every `/api/*` request against `user_sessions` (enforcing user `status == 'active'`, absolute `expires_at`, and configurable inactivity timeout `inactivity_timeout_minutes`).
- **Role-Based Access Control (RBAC)**:
  - Principal-only endpoints enforce `@require_principal` (`403 Forbidden` for `staff`).
  - Teacher student attendance & student reports enforce date-effective `is_teacher_assigned_on_date(...)` (`403 Forbidden` for unassigned classes/sections or dates outside `effective_from..effective_to`).
- **Brute-Force Protection (`backend/blueprints/auth_bp.py`)**: Sliding 15-minute window locks out repeated failed logins from the same IP/identifier after 5 attempts (`429 Too Many Requests`).
- **Destructive Action Re-Auth**: Permanent deletions require recent Principal password re-authentication (`/api/auth/reauthenticate`, 5-minute window) and exact entity name confirmation.
- **HTTP Headers (`backend/app.py`)**: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and safe JSON error handling without leaking stack traces to clients.


## Post-migration review (Flask + Vanilla JS)

Fixed in code (each has a regression test in `backend/tests/test_login_and_performance.py`):

| Issue | Risk | Fix |
| :-- | :-- | :-- |
| Client-controlled `X-Forwarded-For` chose the rate-limit key | Unlimited password guessing | `ProxyFix` + `TRUSTED_PROXY_COUNT`; header typed by the client is never trusted |
| Login limiter lived in process memory | Lost on restart, multiplied by gunicorn workers | Extra per-account backstop counted in `audit_logs` (works across workers/IPs) |
| Missing-account logins skipped the password hash | Account enumeration by response time | One dummy scrypt always runs |
| Typed login ID stored verbatim in audit log | A password typed into the ID box was saved in clear text | Identifier masked (`PR***`) + hashed reference |
| No request-size / credential-length limits | Memory / CPU abuse | 1 MB body cap, ID ≤ 254, password ≤ 256 chars |
| Session cookie `Secure` depended on `NODE_ENV` | Cookie could travel over HTTP | Secure when request is HTTPS or `APP_ENV=production`; HSTS added |
| Hard-coded fallback `SECRET_KEY` | Publicly known key | Random per-process key when unset |
| Excel formula injection (`=HYPERLINK(...)` in a name) | Malicious formula in downloaded registers | Cells starting with `=` stored as plain text |
| Cookie-only state-changing requests | CSRF | Origin/Referer must match host (SPA uses Bearer header and is unaffected) |

Verified: every API route except `login`/`logout` requires a session; all write routes are principal-only; teacher read routes are scoped
to assigned classes; all SQL uses bound parameters; a dynamic XSS test (HTML/script payloads in every text field, every screen) injected nothing.

Known / recommended (not changed):

* `user_sessions.session_id` holds the raw token. Anyone who can read that table can hijack live sessions → store a SHA-256 of the token.
* The token is kept in `sessionStorage` (readable by script if an XSS ever appears; mitigated by escaping + CSP `script-src 'self'`).
* No 2-factor authentication; a locked identifier can be kept locked by an attacker (availability trade-off of any lockout).
* Old `LOGIN_ATTEMPT_FAILED` audit rows written before this version contain the raw typed identifier. Review/purge:
  `DELETE FROM audit_logs WHERE action = 'LOGIN_ATTEMPT_FAILED' AND details NOT LIKE '%ref:%';`
* Serve only over HTTPS, keep the DB password and `DATABASE_URL` out of git/chat, keep Supabase's Data API closed (RLS is enabled with no policies),
  never use the service-role key in this app, and run `pip-audit` on `requirements.txt` regularly.
