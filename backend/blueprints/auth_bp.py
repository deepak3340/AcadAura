import datetime as dt
import os
import secrets
import threading
import time
from typing import Any

from flask import Blueprint, g, jsonify, request

from ..auth_middleware import authenticate_session, require_principal
from ..db import get_conn, get_supabase_client
from ..domain import (
    get_active_academic_year,
    get_school_settings,
    policy_from_settings,
    serialize_academic_year,
    serialize_school,
    write_audit_log,
)
from ..login_lookup import find_login_user, normalize_identifier
from ..otp_service import (
    complete_password_reset,
    request_password_reset_otp,
    verify_password_reset_otp,
)
from ..utils import (
    get_client_ip,
    hash_password,
    hash_session_token,
    mask_identifier,
    now_utc,
    parse_user_agent,
    sanitize_user,
    to_iso,
    validate_password_strength,
    verify_password,
)

auth_bp = Blueprint("auth", __name__, url_prefix="/auth")
principal_pw_bp = Blueprint("principal_pw", __name__, url_prefix="/principal")

# Sliding window rate limit backed by both in-process tracker and persistent audit_logs backstop
_login_attempts: dict[str, dict[str, Any]] = {}
_login_attempts_lock = threading.Lock()
MAX_FAILS = 5
WINDOW_SEC = 900
LOCKOUT_SEC = 900
_DUMMY_SCRYPT_HASH = hash_password("Dummy@AcadAura2026!")


def _rate_keys(ip: str, ident: str) -> tuple[str, str]:
    return (f"ip:{ip}", f"id:{ident.lower()}")


def _prune_login_attempts_locked(now_ms: int) -> None:
    if len(_login_attempts) <= 500:
        return
    expired = [
        k
        for k, rec in _login_attempts.items()
        if rec.get("blocked_until_ms", 0) <= now_ms
        and (now_ms - rec.get("first_fail_ms", 0)) > WINDOW_SEC * 1000
    ]
    for k in expired:
        _login_attempts.pop(k, None)


def _check_rate_limit(ip: str, ident: str) -> str | None:
    now_ms = int(time.time() * 1000)
    with _login_attempts_lock:
        for k in _rate_keys(ip, ident):
            rec = _login_attempts.get(k)
            if rec and rec.get("blocked_until_ms", 0) > now_ms:
                mins = max(1, (rec["blocked_until_ms"] - now_ms + 59999) // 60000)
                return f"Too many failed login attempts. Try again in {mins} minute(s)."
    return None


def _check_db_rate_limit(conn: Any, target_id: str) -> str | None:
    """Persistent multi-worker lockout backstop counted in audit_logs."""
    if not target_id:
        return None
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT COUNT(*) AS cnt
            FROM public.audit_logs
            WHERE action = 'LOGIN_FAILED'
              AND target_id = %s
              AND timestamp > NOW() - INTERVAL '15 minutes'
            """,
            (target_id,),
        )
        row = cur.fetchone()
    if row and int(row["cnt"]) >= MAX_FAILS:
        return "Too many failed login attempts for this account. Try again in 15 minute(s)."
    return None


def _record_failure(ip: str, ident: str) -> None:
    now_ms = int(time.time() * 1000)
    with _login_attempts_lock:
        _prune_login_attempts_locked(now_ms)
        for k in _rate_keys(ip, ident):
            rec = _login_attempts.get(k)
            if not rec or (now_ms - rec["first_fail_ms"]) > WINDOW_SEC * 1000:
                _login_attempts[k] = {
                    "count": 1,
                    "first_fail_ms": now_ms,
                    "blocked_until_ms": 0,
                }
            else:
                rec["count"] += 1
                if rec["count"] >= MAX_FAILS:
                    rec["blocked_until_ms"] = now_ms + LOCKOUT_SEC * 1000


def _clear_rate_limit(ip: str, ident: str) -> None:
    with _login_attempts_lock:
        for k in _rate_keys(ip, ident):
            _login_attempts.pop(k, None)


def _issue_session_cookie(resp: Any, raw_token: str, expires_dt: dt.datetime) -> Any:
    is_secure_req = bool(request.is_secure)
    resp.set_cookie(
        "acadaura_session",
        raw_token,
        httponly=True,
        samesite="Lax",
        secure=is_secure_req,
        expires=expires_dt,
        path="/",
    )
    return resp


def _verify_with_supabase_auth(email: str, password: str) -> bool:
    """Try verifying credentials against Supabase Auth if configured and local hash differs."""
    client = get_supabase_client()
    if client is None or not email:
        return False
    try:
        res = client.auth.sign_in_with_password({"email": email, "password": password})
        return bool(res and getattr(res, "user", None))
    except Exception:
        return False


@auth_bp.route("/login", methods=["POST"])
def login() -> Any:
    body = request.get_json(silent=True) or {}
    raw_identifier = body.get("identifier")
    password = body.get("password")
    ident = normalize_identifier(raw_identifier)
    ip = get_client_ip(request)

    if not ident or not isinstance(password, str) or not password:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Please enter both your login identifier and password.",
                }
            ),
            400,
        )
    if len(ident) > 254 or len(password) > 256:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Credentials exceed maximum allowed length.",
                }
            ),
            400,
        )

    blocked_msg = _check_rate_limit(ip, ident)
    if blocked_msg:
        return jsonify({"success": False, "error": blocked_msg}), 429

    masked_prefix, masked_ref = mask_identifier(ident)

    with get_conn() as conn:
        user = find_login_user(conn, ident)
        if not user:
            verify_password(password, _DUMMY_SCRYPT_HASH)
            db_blocked = _check_db_rate_limit(conn, masked_ref)
            if db_blocked:
                return jsonify({"success": False, "error": db_blocked}), 429
            _record_failure(ip, ident)
            write_audit_log(
                conn,
                user_id="anonymous",
                user_name="Anonymous",
                user_role="staff",
                action="LOGIN_FAILED",
                target_type="auth",
                target_id=masked_ref,
                details=f"Failed login attempt for unregistered identifier ({masked_prefix}, {masked_ref}).",
                ip_address=ip,
            )
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Invalid credentials. Check your UID, mobile, email, and password.",
                    }
                ),
                401,
            )

        db_blocked = _check_db_rate_limit(conn, user["id"])
        if db_blocked:
            verify_password(password, _DUMMY_SCRYPT_HASH)
            return jsonify({"success": False, "error": db_blocked}), 429

        if user["status"] != "active":
            verify_password(password, _DUMMY_SCRYPT_HASH)
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Your account is currently inactive or archived. Contact the Principal Administrator.",
                    }
                ),
                403,
            )

        valid_pw = verify_password(password, user["password_hash"])
        if not valid_pw and user.get("email"):
            valid_pw = _verify_with_supabase_auth(user["email"], password)
            if valid_pw:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE public.users SET password_hash = %s, updated_at = NOW() WHERE id = %s",
                        (hash_password(password), user["id"]),
                    )

        if not valid_pw:
            _record_failure(ip, ident)
            write_audit_log(
                conn,
                user_id=user["id"],
                user_name=user["full_name"],
                user_role=user["role"],
                action="LOGIN_FAILED",
                target_type="user",
                target_id=user["id"],
                details=f"Invalid password supplied for {user['uid']} ({masked_prefix}).",
                ip_address=ip,
            )
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Invalid credentials. Check your UID, mobile, email, and password.",
                    }
                ),
                401,
            )

        _clear_rate_limit(ip, ident)
        settings = get_school_settings(conn)
        policy = policy_from_settings(settings)
        max_hours = max(1, policy["maxSessionLifetimeHours"])

        now_dt = now_utc()
        expires_dt = now_dt + dt.timedelta(hours=max_hours)
        raw_session_token = f"sess_{secrets.token_hex(24)}"
        session_hash = hash_session_token(raw_session_token)
        ua = request.headers.get("User-Agent") or ""
        device_type, browser = parse_user_agent(ua)

        with conn.cursor() as cur:
            cur.execute("DELETE FROM public.user_sessions WHERE expires_at <= NOW()")
            cur.execute(
                """
                INSERT INTO public.user_sessions (
                    session_id, user_id, role, created_at, last_activity_at,
                    expires_at, ip_address, user_agent, device_type, browser
                ) VALUES (
                    %s, %s, %s, NOW(), NOW(), %s, %s, %s, %s, %s
                )
                """,
                (
                    session_hash,
                    user["id"],
                    user["role"],
                    expires_dt,
                    ip,
                    ua[:500],
                    device_type,
                    browser,
                ),
            )

        write_audit_log(
            conn,
            user_id=user["id"],
            user_name=user["full_name"],
            user_role=user["role"],
            action="LOGIN_SUCCESS",
            target_type="session",
            target_id=session_hash[:22],
            details=f"Signed in from {browser} ({device_type}).",
            ip_address=ip,
        )

        active_ay = get_active_academic_year(conn)
        resp = jsonify(
            {
                "success": True,
                "token": raw_session_token,
                "user": sanitize_user(user),
                "school": serialize_school(settings),
                "policy": policy,
                "activeAcademicYear": serialize_academic_year(active_ay),
                "session": {
                    "sessionId": session_hash[:22],
                    "expiresAt": to_iso(expires_dt),
                    "inactivityTimeoutMinutes": policy["inactivityTimeoutMinutes"],
                },
            }
        )
        return _issue_session_cookie(resp, raw_session_token, expires_dt)


@auth_bp.route("/forgot-password/request-otp", methods=["POST"])
@auth_bp.route("/forgot-password/resend-otp", methods=["POST"])
def forgot_password_request_otp() -> Any:
    body = request.get_json(silent=True) or {}
    ip = get_client_ip(request)
    with get_conn() as conn:
        settings = get_school_settings(conn)
        school_name = str(settings.get("school_name") or "AcadAura")
        status, payload = request_password_reset_otp(
            conn, body.get("email"), ip, school_name=school_name
        )
        return jsonify(payload), status


@auth_bp.route("/forgot-password/verify-otp", methods=["POST"])
def forgot_password_verify_otp() -> Any:
    body = request.get_json(silent=True) or {}
    ip = get_client_ip(request)
    with get_conn() as conn:
        status, payload = verify_password_reset_otp(
            conn, body.get("email"), body.get("otp"), ip
        )
        return jsonify(payload), status


@auth_bp.route("/forgot-password/reset-password", methods=["POST"])
def forgot_password_reset_password() -> Any:
    body = request.get_json(silent=True) or {}
    ip = get_client_ip(request)
    with get_conn() as conn:
        status, payload = complete_password_reset(
            conn,
            body.get("email"),
            body.get("resetToken"),
            body.get("newPassword"),
            body.get("confirmPassword"),
            ip,
        )
        return jsonify(payload), status


@auth_bp.route("/me", methods=["GET"])
@authenticate_session
def me() -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (sess["userId"],))
            user = cur.fetchone()
        if not user:
            return jsonify({"success": False, "error": "User not found."}), 404
        settings = get_school_settings(conn)
        policy = policy_from_settings(settings)
        active_ay = get_active_academic_year(conn)
        return jsonify(
            {
                "success": True,
                "user": sanitize_user(user),
                "school": serialize_school(settings),
                "policy": policy,
                "activeAcademicYear": serialize_academic_year(active_ay),
                "session": {
                    "sessionId": sess["sessionId"][:22],
                    "inactivityTimeoutMinutes": policy["inactivityTimeoutMinutes"],
                    "expiresAt": to_iso(
                        dt.datetime.fromtimestamp(
                            sess["expiresAtMs"] / 1000.0, tz=dt.timezone.utc
                        )
                    ),
                },
            }
        )


@auth_bp.route("/heartbeat", methods=["POST"])
@authenticate_session
def heartbeat() -> Any:
    sess = g.session
    with get_conn() as conn:
        if sess.get("authProvider") == "session":
            sess_key = sess.get("sessionHash") or sess["sessionId"]
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE public.user_sessions SET last_activity_at = NOW() WHERE session_id = %s",
                    (sess_key,),
                )
        settings = get_school_settings(conn)
        policy = policy_from_settings(settings)
        return jsonify(
            {
                "success": True,
                "inactivityTimeoutMinutes": policy["inactivityTimeoutMinutes"],
                "lastActivityAt": to_iso(now_utc()),
            }
        )


@auth_bp.route("/logout", methods=["POST"])
@authenticate_session
def logout() -> Any:
    sess = g.session
    sess_key = sess.get("sessionHash") or sess["sessionId"]
    with get_conn() as conn:
        if sess.get("authProvider") == "session":
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM public.user_sessions WHERE session_id = %s",
                    (sess_key,),
                )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="LOGOUT",
            target_type="session",
            target_id=sess_key[:22],
            details="User signed out cleanly.",
            ip_address=get_client_ip(request),
        )
    resp = jsonify({"success": True, "message": "Signed out cleanly."})
    resp.delete_cookie("acadaura_session", path="/")
    return resp


@auth_bp.route("/logout-all", methods=["POST"])
@authenticate_session
def logout_all() -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM public.user_sessions WHERE user_id = %s",
                (sess["userId"],),
            )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="LOGOUT_ALL_DEVICES",
            target_type="user",
            target_id=sess["userId"],
            details="Revoked all active sessions across devices.",
            ip_address=get_client_ip(request),
        )
    resp = jsonify({"success": True, "message": "Signed out from all devices."})
    resp.delete_cookie("acadaura_session", path="/")
    return resp


@auth_bp.route("/sessions", methods=["GET"])
@authenticate_session
def list_sessions() -> Any:
    sess = g.session
    sess_key = sess.get("sessionHash") or sess["sessionId"]
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT session_id, device_type, browser, created_at, last_activity_at, expires_at
                FROM public.user_sessions
                WHERE user_id = %s AND expires_at > NOW()
                ORDER BY last_activity_at DESC
                """,
                (sess["userId"],),
            )
            rows = cur.fetchall()
        sessions = [
            {
                "sessionId": r["session_id"][:22],
                "deviceType": r.get("device_type") or "Desktop",
                "browser": r.get("browser") or "Browser",
                "createdAt": to_iso(r.get("created_at")),
                "lastActivityAt": to_iso(r.get("last_activity_at")),
                "expiresAt": to_iso(r.get("expires_at")),
                "isCurrent": r["session_id"] == sess_key,
            }
            for r in rows
        ]
        return jsonify({"success": True, "sessions": sessions})


@auth_bp.route("/reauthenticate", methods=["POST"])
@authenticate_session
def reauthenticate() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    password = body.get("password")
    if not isinstance(password, str) or not password:
        return jsonify({"success": False, "error": "Password is required."}), 400

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, password_hash, email FROM public.users WHERE id = %s LIMIT 1",
                (sess["userId"],),
            )
            user = cur.fetchone()
        if not user:
            return jsonify({"success": False, "error": "User not found."}), 404

        valid = verify_password(password, user["password_hash"])
        if not valid and user.get("email"):
            valid = _verify_with_supabase_auth(user["email"], password)
        if not valid:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Incorrect password. Verification failed.",
                    }
                ),
                401,
            )

        reauth_exp = now_utc() + dt.timedelta(minutes=5)
        if sess.get("authProvider") == "session":
            sess_key = sess.get("sessionHash") or sess["sessionId"]
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE public.user_sessions SET reauth_expires_at = %s WHERE session_id = %s",
                    (reauth_exp, sess_key),
                )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="REAUTHENTICATION_SUCCESS",
            target_type="user",
            target_id=sess["userId"],
            details="Password re-verified for sensitive administrative operation.",
            ip_address=get_client_ip(request),
        )
        return jsonify(
            {"success": True, "reauthExpiresAt": to_iso(reauth_exp)}
        )


@auth_bp.route("/profile", methods=["PUT"])
@authenticate_session
def update_profile() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    full_name = normalize_identifier(body.get("fullName"))
    email = normalize_identifier(body.get("email")).lower()
    mobile = normalize_identifier(body.get("mobile"))
    gender = body.get("gender")

    if not full_name:
        return jsonify({"success": False, "error": "Full name is required."}), 400
    if not mobile:
        return jsonify({"success": False, "error": "Mobile number is required."}), 400
    if not email:
        return jsonify({"success": False, "error": "Email address is required."}), 400

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id FROM public.users
                WHERE id <> %s AND (mobile = %s OR LOWER(email) = %s)
                LIMIT 1
                """,
                (sess["userId"], mobile, email),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Another account already uses this mobile number or email address.",
                        }
                    ),
                    409,
                )

            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (sess["userId"],))
            existing = cur.fetchone()
            if not existing:
                return jsonify({"success": False, "error": "Account not found."}), 404

            next_gender = gender if gender in ("Male", "Female", "Other") else existing.get("gender")
            cur.execute(
                """
                UPDATE public.users
                SET full_name = %s, mobile = %s, email = %s, gender = %s, updated_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (full_name, mobile, email, next_gender, sess["userId"]),
            )
            updated = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=full_name,
            user_role=sess["role"],
            action="PROFILE_UPDATED",
            target_type="user",
            target_id=sess["userId"],
            details=f"Updated profile details for {updated['uid']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "user": sanitize_user(updated)})


@auth_bp.route("/change-password", methods=["POST"])
@authenticate_session
def change_password() -> Any:
    sess = g.session
    sess_key = sess.get("sessionHash") or sess["sessionId"]
    body = request.get_json(silent=True) or {}
    cur_pw = body.get("currentPassword")
    new_pw = body.get("newPassword")
    confirm_pw = body.get("confirmPassword")

    if not isinstance(cur_pw, str) or not cur_pw:
        return jsonify({"success": False, "error": "Current password is required."}), 400
    weak = validate_password_strength(new_pw)
    if weak:
        return jsonify({"success": False, "error": weak}), 400
    if confirm_pw is not None and new_pw != confirm_pw:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "New password and confirmation do not match.",
                }
            ),
            400,
        )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (sess["userId"],))
            user = cur.fetchone()
            if not user:
                return jsonify({"success": False, "error": "User not found."}), 404
            if not verify_password(cur_pw, user["password_hash"]):
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Current password is incorrect.",
                        }
                    ),
                    401,
                )

            cur.execute(
                "UPDATE public.users SET password_hash = %s, updated_at = NOW() WHERE id = %s",
                (hash_password(new_pw), user["id"]),
            )
            cur.execute(
                "DELETE FROM public.user_sessions WHERE user_id = %s AND session_id <> %s",
                (user["id"], sess_key),
            )

        write_audit_log(
            conn,
            user_id=user["id"],
            user_name=user["full_name"],
            user_role=user["role"],
            action="PASSWORD_CHANGED",
            target_type="user",
            target_id=user["id"],
            details="User updated their own password.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": "Password updated successfully."})


@principal_pw_bp.route("/teachers/<target_id>/reset-password", methods=["POST"])
@authenticate_session
@require_principal
def reset_teacher_password(target_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    new_pw = body.get("newPassword")
    confirm_pw = body.get("confirmPassword")

    weak = validate_password_strength(new_pw)
    if weak:
        return jsonify({"success": False, "error": weak}), 400
    if confirm_pw is not None and new_pw != confirm_pw:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "New password and confirmation do not match.",
                }
            ),
            400,
        )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (target_id,))
            target = cur.fetchone()
            if not target or target["role"] != "staff":
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Teacher / Staff account not found.",
                        }
                    ),
                    404,
                )

            cur.execute(
                "UPDATE public.users SET password_hash = %s, updated_at = NOW() WHERE id = %s",
                (hash_password(new_pw), target["id"]),
            )
            cur.execute(
                "DELETE FROM public.user_sessions WHERE user_id = %s",
                (target["id"],),
            )

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="TEACHER_PASSWORD_RESET",
            target_type="user",
            target_id=target["id"],
            details=f"Principal reset password for {target['full_name']} ({target['uid']}).",
            ip_address=get_client_ip(request),
        )
        return jsonify(
            {
                "success": True,
                "message": f"Password updated for {target['full_name']}. Existing teacher sessions were invalidated.",
            }
        )
