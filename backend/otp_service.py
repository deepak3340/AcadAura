import datetime as dt
import hashlib
import hmac
import html as html_lib
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Optional

from .domain import write_audit_log
from .utils import generate_id, hash_password, mask_identifier, now_utc, validate_password_strength

OTP_PURPOSE = "password_reset"
DEFAULT_OTP_EXPIRY_MINUTES = 5
DEFAULT_RESEND_COOLDOWN_SECONDS = 60
MAX_OTP_ATTEMPTS = 5
RESET_TOKEN_TTL_SECONDS = 600

EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")
OTP_RE = re.compile(r"^\d{6}$")

WINDOW_SEC = 900
MAX_REQUESTS_PER_EMAIL = 5
MAX_REQUESTS_PER_IP = 10
MAX_VERIFY_PER_IP = 20

_buckets: dict[str, list[float]] = {}
_buckets_lock = threading.Lock()


def _prune_buckets_locked(now_ts: float) -> None:
    if len(_buckets) <= 500:
        return
    for key in list(_buckets.keys()):
        arr = [t for t in _buckets[key] if now_ts - t < WINDOW_SEC]
        if arr:
            _buckets[key] = arr
        else:
            _buckets.pop(key, None)


def _is_limited(key: str, max_count: int, now_ts: float) -> bool:
    with _buckets_lock:
        arr = [t for t in _buckets.get(key, []) if now_ts - t < WINDOW_SEC]
        if arr:
            _buckets[key] = arr
        else:
            _buckets.pop(key, None)
        return len(arr) >= max_count


def _record(key: str, now_ts: float) -> None:
    with _buckets_lock:
        _prune_buckets_locked(now_ts)
        arr = [t for t in _buckets.get(key, []) if now_ts - t < WINDOW_SEC]
        arr.append(now_ts)
        _buckets[key] = arr


def _get_hmac_secret() -> str:
    secret = (
        os.getenv("OTP_HMAC_SECRET")
        or os.getenv("SESSION_SECRET")
        or os.getenv("FLASK_SECRET_KEY")
        or ""
    ).strip()
    if secret:
        return secret
    return hashlib.sha256(os.getcwd().encode("utf-8")).hexdigest()


def _get_expiry_minutes() -> int:
    try:
        val = int(os.getenv("OTP_EXPIRY_MINUTES") or DEFAULT_OTP_EXPIRY_MINUTES)
        return val if 1 <= val <= 30 else DEFAULT_OTP_EXPIRY_MINUTES
    except Exception:
        return DEFAULT_OTP_EXPIRY_MINUTES


def _get_cooldown_seconds() -> int:
    try:
        val = int(os.getenv("OTP_RESEND_COOLDOWN") or DEFAULT_RESEND_COOLDOWN_SECONDS)
        return val if 1 <= val <= 300 else DEFAULT_RESEND_COOLDOWN_SECONDS
    except Exception:
        return DEFAULT_RESEND_COOLDOWN_SECONDS


def normalize_email(raw: Any) -> str:
    return raw.strip().lower() if isinstance(raw, str) else ""


def is_valid_email(email: str) -> bool:
    return bool(email and len(email) <= 254 and EMAIL_RE.match(email))


def generate_six_digit_otp() -> str:
    return str(100000 + secrets.randbelow(900000))


def hash_otp(otp: str, user_id: str, purpose: str, secret: str) -> str:
    msg = f"{purpose}:{user_id}:{otp}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def hash_reset_token(token: str, secret: str) -> str:
    msg = f"reset_token:{token}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def send_via_resend(
    *,
    api_key: str,
    sender: str,
    recipient: str,
    recipient_name: str,
    otp: str,
    expiry_minutes: int,
    school_name: str = "AcadAura",
) -> tuple[bool, Optional[str]]:
    safe_school = school_name or "AcadAura"
    safe_name = recipient_name or "User"
    subject = f"{safe_school} Password Reset Verification Code"
    text_body = "\n".join(
        [
            f"Hello {safe_name},",
            "",
            f"Your {safe_school} password reset verification code is: {otp}",
            "",
            f"This code expires in {expiry_minutes} minutes and can only be used once.",
            "If you did not request a password reset, you can safely ignore this email.",
        ]
    )
    html_body = f"""
    <div style="font-family:Arial,Helvetica,sans-serif;background:#f6f7fb;padding:24px;color:#0f172a;">
      <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
        <div style="background:#111936;color:#ffffff;padding:18px 24px;">
          <div style="font-size:18px;font-weight:700;">{html_lib.escape(safe_school)}</div>
          <div style="font-size:12px;color:#cbd5e1;margin-top:2px;">Account Security &amp; Password Reset</div>
        </div>
        <div style="padding:24px;">
          <p style="margin:0 0 12px;font-size:14px;">Hello {html_lib.escape(safe_name)},</p>
          <p style="margin:0 0 16px;font-size:14px;color:#334155;">
            Use the 6-digit verification code below to reset your password:
          </p>
          <div style="text-align:center;margin:20px 0;">
            <span style="display:inline-block;font-family:'Courier New',monospace;font-size:28px;font-weight:700;letter-spacing:6px;background:#eef2ff;color:#4f46e5;border:1px solid #c7d2fe;border-radius:10px;padding:12px 24px;">
              {html_lib.escape(otp)}
            </span>
          </div>
          <p style="margin:0 0 8px;font-size:13px;color:#475569;">
            This code expires in <strong>{expiry_minutes} minutes</strong> and works only once.
          </p>
          <p style="margin:0;font-size:12px;color:#64748b;">
            If you did not request a password reset, please ignore this email.
          </p>
        </div>
      </div>
    </div>
    """.strip()

    payload = json.dumps(
        {
            "from": sender,
            "to": [recipient],
            "subject": subject,
            "html": html_body,
            "text": text_body,
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        "https://api.resend.com/emails",
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "AcadAura/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            if 200 <= resp.status < 300:
                return True, None
            return False, f"HTTP {resp.status}"
    except urllib.error.HTTPError as exc:
        detail = f"HTTP {exc.code}"
        try:
            err_data = json.loads(exc.read().decode("utf-8"))
            if isinstance(err_data, dict) and err_data.get("message"):
                detail = str(err_data["message"])
        except Exception:
            pass
        return False, detail
    except Exception as exc:
        return False, str(exc)


def _generic_sent_payload(cooldown: int, expiry: int) -> dict[str, Any]:
    return {
        "success": True,
        "message": "If an active account is registered with that email address, a 6-digit verification code has been sent.",
        "resendCooldownSeconds": cooldown,
        "expiresInMinutes": expiry,
    }


def request_password_reset_otp(conn: Any, raw_email: Any, ip: str, school_name: str = "AcadAura") -> tuple[int, dict[str, Any]]:
    email = normalize_email(raw_email)
    if not is_valid_email(email):
        return 400, {"success": False, "error": "Please enter a valid registered email address."}

    api_key = (os.getenv("RESEND_API_KEY") or "").strip()
    sender = (os.getenv("MAIL_FROM") or "").strip()
    if not api_key or not sender:
        return 503, {
            "success": False,
            "error": "Email delivery is not configured yet. Set RESEND_API_KEY and MAIL_FROM in your .env file.",
        }

    now_ts = time.time()
    ip_key = f"req:ip:{ip}"
    email_key = f"req:email:{email}"
    if _is_limited(ip_key, MAX_REQUESTS_PER_IP, now_ts) or _is_limited(email_key, MAX_REQUESTS_PER_EMAIL, now_ts):
        return 429, {"success": False, "error": "Too many OTP requests. Please wait a few minutes before trying again."}

    _record(ip_key, now_ts)
    _record(email_key, now_ts)

    cooldown = _get_cooldown_seconds()
    expiry_min = _get_expiry_minutes()

    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, full_name, email, role, status FROM public.users WHERE LOWER(email) = %s AND status = 'active' LIMIT 1",
            (email,),
        )
        user = cur.fetchone()

    if not user:
        prefix, ref = mask_identifier(email)
        write_audit_log(
            conn,
            user_id="anonymous",
            user_name="Anonymous",
            user_role="staff",
            action="PASSWORD_RESET_OTP_REQUESTED_UNREGISTERED",
            target_type="auth",
            target_id=ref,
            details=f"Password reset OTP requested for unregistered/inactive email ({prefix}).",
            ip_address=ip,
        )
        return 200, _generic_sent_payload(cooldown, expiry_min)

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, last_sent_at
            FROM public.password_reset_otps
            WHERE user_id = %s AND purpose = %s AND used_at IS NULL AND invalidated_at IS NULL
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (user["id"], OTP_PURPOSE),
        )
        latest = cur.fetchone()

    now_dt = now_utc()
    if latest and latest.get("last_sent_at"):
        last_sent = latest["last_sent_at"]
        if last_sent.tzinfo is None:
            last_sent = last_sent.replace(tzinfo=dt.timezone.utc)
        elapsed = (now_dt - last_sent).total_seconds()
        if elapsed < cooldown:
            rem = max(1, int(cooldown - elapsed + 0.999))
            return 429, {
                "success": False,
                "error": f"Please wait {rem} second(s) before requesting a new code.",
                "retryAfterSeconds": rem,
            }

    otp = generate_six_digit_otp()
    secret = _get_hmac_secret()
    otp_hash = hash_otp(otp, user["id"], OTP_PURPOSE, secret)
    expires_at = now_dt + dt.timedelta(minutes=expiry_min)

    ok, _err = send_via_resend(
        api_key=api_key,
        sender=sender,
        recipient=user["email"],
        recipient_name=user["full_name"],
        otp=otp,
        expiry_minutes=expiry_min,
        school_name=school_name,
    )
    if not ok:
        return 502, {
            "success": False,
            "error": "Unable to send verification email right now. Check your Resend sender configuration and try again.",
        }

    rec_id = generate_id("otp")
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE public.password_reset_otps
            SET invalidated_at = NOW()
            WHERE user_id = %s AND purpose = %s AND used_at IS NULL AND invalidated_at IS NULL
            """,
            (user["id"], OTP_PURPOSE),
        )
        cur.execute(
            """
            INSERT INTO public.password_reset_otps (
                id, user_id, purpose, otp_hash, expires_at, attempt_count, max_attempts, last_sent_at, request_ip, created_at
            ) VALUES (
                %s, %s, %s, %s, %s, 0, %s, NOW(), %s, NOW()
            )
            """,
            (rec_id, user["id"], OTP_PURPOSE, otp_hash, expires_at, MAX_OTP_ATTEMPTS, ip),
        )

    write_audit_log(
        conn,
        user_id=user["id"],
        user_name=user["full_name"],
        user_role=user["role"],
        action="PASSWORD_RESET_OTP_SENT",
        target_type="user",
        target_id=user["id"],
        details="Issued single-use 6-digit password reset OTP via email.",
        ip_address=ip,
    )
    return 200, _generic_sent_payload(cooldown, expiry_min)


def verify_password_reset_otp(conn: Any, raw_email: Any, raw_otp: Any, ip: str) -> tuple[int, dict[str, Any]]:
    email = normalize_email(raw_email)
    otp = raw_otp.strip() if isinstance(raw_otp, str) else ""

    if not is_valid_email(email):
        return 400, {"success": False, "error": "Valid email address is required."}
    if not OTP_RE.match(otp):
        return 400, {"success": False, "error": "Please enter the 6-digit numeric OTP."}

    now_ts = time.time()
    verify_ip_key = f"verify:ip:{ip}"
    if _is_limited(verify_ip_key, MAX_VERIFY_PER_IP, now_ts):
        return 429, {"success": False, "error": "Too many verification attempts. Please try again later."}
    _record(verify_ip_key, now_ts)

    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, full_name, role, status FROM public.users WHERE LOWER(email) = %s AND status = 'active' LIMIT 1",
            (email,),
        )
        user = cur.fetchone()
    if not user:
        return 400, {"success": False, "error": "Invalid or expired verification code."}

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT *
            FROM public.password_reset_otps
            WHERE user_id = %s AND purpose = %s AND used_at IS NULL AND invalidated_at IS NULL
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (user["id"], OTP_PURPOSE),
        )
        rec = cur.fetchone()

    if not rec:
        return 400, {"success": False, "error": "Invalid or expired verification code."}

    now_dt = now_utc()
    exp = rec["expires_at"]
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=dt.timezone.utc)
    if now_dt > exp:
        with conn.cursor() as cur:
            cur.execute("UPDATE public.password_reset_otps SET invalidated_at = NOW() WHERE id = %s", (rec["id"],))
        return 400, {"success": False, "error": "Verification code has expired. Please request a new OTP."}

    if int(rec["attempt_count"]) >= int(rec["max_attempts"]):
        with conn.cursor() as cur:
            cur.execute("UPDATE public.password_reset_otps SET invalidated_at = NOW() WHERE id = %s", (rec["id"],))
        return 429, {"success": False, "error": "Maximum verification attempts exceeded. Please request a new OTP."}

    secret = _get_hmac_secret()
    candidate_hash = hash_otp(otp, user["id"], OTP_PURPOSE, secret)
    if not hmac.compare_digest(candidate_hash, rec["otp_hash"]):
        new_attempts = int(rec["attempt_count"]) + 1
        max_attempts = int(rec["max_attempts"])
        locked = new_attempts >= max_attempts
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.password_reset_otps
                SET attempt_count = %s, invalidated_at = CASE WHEN %s THEN NOW() ELSE invalidated_at END
                WHERE id = %s
                """,
                (new_attempts, locked, rec["id"]),
            )
        if locked:
            write_audit_log(
                conn,
                user_id=user["id"],
                user_name=user["full_name"],
                user_role=user["role"],
                action="PASSWORD_RESET_OTP_LOCKED",
                target_type="user",
                target_id=user["id"],
                details="OTP locked after reaching maximum incorrect verification attempts.",
                ip_address=ip,
            )
            return 429, {"success": False, "error": "Maximum verification attempts exceeded. Please request a new OTP."}
        rem = max(0, max_attempts - new_attempts)
        return 400, {"success": False, "error": f"Incorrect verification code. {rem} attempt(s) remaining."}

    raw_reset_token = f"rst_{secrets.token_hex(24)}"
    token_hash = hash_reset_token(raw_reset_token, secret)
    token_exp = now_dt + dt.timedelta(seconds=RESET_TOKEN_TTL_SECONDS)
    consumed_otp_hash = hash_otp(secrets.token_hex(16), user["id"], OTP_PURPOSE, secret)

    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE public.password_reset_otps
            SET reset_token_hash = %s, reset_token_expires_at = %s, otp_hash = %s
            WHERE id = %s
            """,
            (token_hash, token_exp, consumed_otp_hash, rec["id"]),
        )

    write_audit_log(
        conn,
        user_id=user["id"],
        user_name=user["full_name"],
        user_role=user["role"],
        action="PASSWORD_RESET_OTP_VERIFIED",
        target_type="user",
        target_id=user["id"],
        details="Password reset OTP verified cleanly.",
        ip_address=ip,
    )
    return 200, {
        "success": True,
        "message": "OTP verified. You can now set a new password.",
        "resetToken": raw_reset_token,
    }


def complete_password_reset(
    conn: Any,
    raw_email: Any,
    raw_token: Any,
    new_password: Any,
    confirm_password: Any,
    ip: str,
) -> tuple[int, dict[str, Any]]:
    email = normalize_email(raw_email)
    reset_token = raw_token.strip() if isinstance(raw_token, str) else ""
    if not is_valid_email(email) or not reset_token:
        return 400, {"success": False, "error": "Your verification session is invalid or has expired. Please start again."}

    weak = validate_password_strength(new_password)
    if weak:
        return 400, {"success": False, "error": weak}
    if not isinstance(new_password, str) or len(new_password) > 256:
        return 400, {"success": False, "error": "Password exceeds maximum allowed length."}
    if new_password != confirm_password:
        return 400, {"success": False, "error": "New password and confirmation do not match."}

    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, full_name, role, status FROM public.users WHERE LOWER(email) = %s AND status = 'active' LIMIT 1",
            (email,),
        )
        user = cur.fetchone()
    if not user:
        return 400, {"success": False, "error": "Your verification session is invalid or has expired."}

    secret = _get_hmac_secret()
    token_hash = hash_reset_token(reset_token, secret)

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT *
            FROM public.password_reset_otps
            WHERE user_id = %s
              AND purpose = %s
              AND used_at IS NULL
              AND invalidated_at IS NULL
              AND reset_token_hash IS NOT NULL
            ORDER BY created_at DESC
            LIMIT 5
            """,
            (user["id"], OTP_PURPOSE),
        )
        candidates = cur.fetchall()

    matched = None
    for cand in candidates:
        if hmac.compare_digest(token_hash, cand["reset_token_hash"]):
            matched = cand
            break

    now_dt = now_utc()
    if not matched or not matched.get("reset_token_expires_at"):
        return 400, {"success": False, "error": "Password reset session expired or already used. Please request a new OTP."}

    tok_exp = matched["reset_token_expires_at"]
    if tok_exp.tzinfo is None:
        tok_exp = tok_exp.replace(tzinfo=dt.timezone.utc)
    if now_dt > tok_exp:
        return 400, {"success": False, "error": "Password reset session expired or already used. Please request a new OTP."}

    new_pw_hash = hash_password(new_password)
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE public.password_reset_otps
            SET used_at = NOW(), reset_token_hash = NULL
            WHERE id = %s
            """,
            (matched["id"],),
        )
        cur.execute(
            "UPDATE public.users SET password_hash = %s, updated_at = NOW() WHERE id = %s",
            (new_pw_hash, user["id"]),
        )
        cur.execute("DELETE FROM public.user_sessions WHERE user_id = %s", (user["id"],))

    write_audit_log(
        conn,
        user_id=user["id"],
        user_name=user["full_name"],
        user_role=user["role"],
        action="PASSWORD_RESET_COMPLETED",
        target_type="user",
        target_id=user["id"],
        details="Password reset via Email OTP; all active sessions invalidated.",
        ip_address=ip,
    )
    return 200, {
        "success": True,
        "message": "Your password has been updated successfully. Please sign in with your new password.",
    }
