import datetime as dt
from functools import wraps
import os
from typing import Any, Callable, Optional
from urllib.parse import urlparse

from flask import g, jsonify, request

from .db import get_conn, get_supabase_client
from .utils import hash_session_token, now_utc

ACTIVITY_WRITE_INTERVAL_SECONDS = 30


def extract_token() -> Optional[str]:
    auth_header = request.headers.get("Authorization") or ""
    if auth_header.startswith("Bearer "):
        token = auth_header[7:].strip()
        if token:
            return token
    cookie_token = request.cookies.get("acadaura_session")
    if isinstance(cookie_token, str) and cookie_token.strip():
        return cookie_token.strip()
    return None


def _verify_supabase_jwt(token: str) -> Optional[dict[str, Any]]:
    """Verify a Supabase Auth JWT when SUPABASE_JWT_SECRET or SUPABASE_URL is configured."""
    jwt_secret = (os.getenv("SUPABASE_JWT_SECRET") or "").strip()
    if jwt_secret:
        try:
            import jwt

            return jwt.decode(
                token,
                jwt_secret,
                algorithms=["HS256"],
                options={"verify_aud": False},
            )
        except Exception:
            return None

    client = get_supabase_client()
    if client is not None and "." in token:
        try:
            res = client.auth.get_user(token)
            if res and getattr(res, "user", None):
                return {
                    "sub": res.user.id,
                    "email": res.user.email,
                }
        except Exception:
            return None
    return None


def _as_utc(val: Any) -> Optional[dt.datetime]:
    if val is None:
        return None
    if isinstance(val, dt.datetime):
        return val if val.tzinfo else val.replace(tzinfo=dt.timezone.utc)
    if isinstance(val, str):
        parsed = dt.datetime.fromisoformat(val.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)
    return None


def authenticate_session(fn: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        token = extract_token()

        if not token:
            return (
                jsonify({
                    "success": False,
                    "error": "Unauthorized: Session token is missing."
                }),
                401,
            )

        has_bearer = (
            request.headers.get("Authorization") or ""
        ).startswith("Bearer ")

        if not has_bearer and request.method not in ("GET", "HEAD", "OPTIONS"):
            origin = (
                request.headers.get("Origin")
                or request.headers.get("Referer")
                or ""
            )

            if not origin:
                return (
                    jsonify({
                        "success": False,
                        "error": "Cross-site request blocked: missing Origin."
                    }),
                    403,
                )

            try:
                if urlparse(origin).netloc != request.host:
                    return (
                        jsonify({
                            "success": False,
                            "error": "Cross-site request blocked."
                        }),
                        403,
                    )
            except Exception:
                return (
                    jsonify({
                        "success": False,
                        "error": "Cross-site request blocked."
                    }),
                    403,
                )

        token_hash = hash_session_token(token)

        # Verify Supabase JWT before acquiring a DB connection.
        supa_claims = (
            _verify_supabase_jwt(token)
            if "." in token else None
        )

        session_data = None
        auth_error = None
        auth_status = 401

        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT
                        s.session_id,
                        s.user_id,
                        s.role,
                        s.last_activity_at,
                        s.expires_at,
                        s.reauth_expires_at,
                        u.full_name,
                        u.status AS user_status,
                        st.inactivity_timeout_minutes
                    FROM public.user_sessions s
                    JOIN public.users u ON u.id = s.user_id
                    LEFT JOIN public.school_settings st ON st.id = 1
                    WHERE s.session_id = %s
                    LIMIT 1
                    """,
                    (token_hash,),
                )

                row = cur.fetchone()

                if row:
                    if row["user_status"] != "active":
                        cur.execute(
                            """
                            DELETE FROM public.user_sessions
                            WHERE session_id = %s
                            """,
                            (token_hash,),
                        )

                        auth_error = (
                            "Your account is inactive or archived."
                        )
                        auth_status = 403

                    else:
                        now_dt = now_utc()
                        expires_dt = _as_utc(row["expires_at"])
                        last_act_dt = _as_utc(row["last_activity_at"])

                        timeout_mins = max(
                            5,
                            int(row.get("inactivity_timeout_minutes") or 15)
                        )

                        inactivity_delta = dt.timedelta(
                            minutes=timeout_mins
                        )

                        if (
                            not expires_dt
                            or not last_act_dt
                            or expires_dt <= now_dt
                            or (now_dt - last_act_dt) > inactivity_delta
                        ):
                            cur.execute(
                                """
                                DELETE FROM public.user_sessions
                                WHERE session_id = %s
                                """,
                                (token_hash,),
                            )

                            auth_error = (
                                "Session expired due to timeout. "
                                "Please sign in again."
                            )
                            auth_status = 401

                        else:
                            if (
                                now_dt - last_act_dt
                            ).total_seconds() >= ACTIVITY_WRITE_INTERVAL_SECONDS:
                                cur.execute(
                                    """
                                    UPDATE public.user_sessions
                                    SET last_activity_at = NOW()
                                    WHERE session_id = %s
                                    """,
                                    (token_hash,),
                                )

                            reauth_dt = _as_utc(
                                row.get("reauth_expires_at")
                            )

                            session_data = {
                                "sessionId": row["session_id"],
                                "sessionHash": token_hash,
                                "userId": row["user_id"],
                                "userName": row["full_name"],
                                "role": row["role"],
                                "expiresAtMs": int(
                                    expires_dt.timestamp() * 1000
                                ),
                                "lastActivityAtMs": int(
                                    now_dt.timestamp() * 1000
                                ),
                                "reauthExpiresAtMs": (
                                    int(reauth_dt.timestamp() * 1000)
                                    if reauth_dt else 0
                                ),
                                "authProvider": "session",
                            }

                elif supa_claims:
                    sub = str(supa_claims.get("sub") or "")
                    email = str(
                        supa_claims.get("email") or ""
                    ).lower()

                    if sub or email:
                        cur.execute(
                            """
                            SELECT *
                            FROM public.users
                            WHERE id = %s OR LOWER(email) = %s
                            LIMIT 1
                            """,
                            (sub, email),
                        )

                        user_row = cur.fetchone()

                        if user_row and user_row["status"] == "active":
                            now_dt = now_utc()

                            session_data = {
                                "sessionId": f"supa_{sub[:16]}",
                                "userId": user_row["id"],
                                "userName": user_row["full_name"],
                                "role": user_row["role"],
                                "expiresAtMs": int(
                                    (now_dt + dt.timedelta(hours=1)).timestamp()
                                    * 1000
                                ),
                                "lastActivityAtMs": int(
                                    now_dt.timestamp() * 1000
                                ),
                                "reauthExpiresAtMs": 0,
                                "authProvider": "supabase",
                            }

        # IMPORTANT:
        # The database connection is released before executing the route.
        if session_data:
            g.session = session_data
            return fn(*args, **kwargs)

        return (
            jsonify({
                "success": False,
                "error": auth_error or (
                    "Session invalid or expired. Please sign in again."
                ),
            }),
            auth_status,
        )

    return wrapper

def require_principal(fn: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        sess = getattr(g, "session", None)
        if not sess or sess.get("role") != "principal":
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Forbidden: Principal privileges required.",
                    }
                ),
                403,
            )
        return fn(*args, **kwargs)

    return wrapper
