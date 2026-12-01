from contextlib import contextmanager
import os
import json
from flask import g, has_request_context
from pathlib import Path
import threading
from typing import Any, Iterator, Optional

from .utils import hash_password

ROOT_DIR = Path(__file__).resolve().parent.parent
MIGRATIONS_DIR = ROOT_DIR / "supabase" / "migrations"


class DatabaseNotConfiguredError(RuntimeError):
    """Raised when DATABASE_URL is not configured for Supabase PostgreSQL."""


_pool_lock = threading.Lock()
_pool: Any = None
_bootstrapped = False
_supabase_client: Any = None


def get_database_url() -> str:
    return (os.getenv("DATABASE_URL") or os.getenv("SUPABASE_DB_URL") or "").strip()


def is_db_configured() -> bool:
    return bool(get_database_url())


def get_supabase_url() -> str:
    return (os.getenv("SUPABASE_URL") or "").strip()


def get_supabase_client() -> Optional[Any]:
    """Return configured Supabase client if SUPABASE_URL and key are present."""
    global _supabase_client
    if _supabase_client is not None:
        return _supabase_client
    url = get_supabase_url()
    key = (
        os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        or os.getenv("SUPABASE_ANON_KEY")
        or ""
    ).strip()
    if not url or not key:
        return None
    try:
        from supabase import create_client

        _supabase_client = create_client(url, key)
        return _supabase_client
    except Exception:
        return None


def _ensure_pool() -> Any:
    global _pool
    if _pool is not None:
        return _pool

    db_url = get_database_url()
    if not db_url:
        raise DatabaseNotConfiguredError(
            "DATABASE_URL is not set. Configure your Supabase PostgreSQL connection string."
        )

    with _pool_lock:
        if _pool is not None:
            return _pool
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool

        min_size = max(1, int(os.getenv("DB_POOL_MIN") or "1"))
        max_size = max(min_size, int(os.getenv("DB_POOL_MAX") or "6"))
        pool_timeout = max(5.0, float(os.getenv("DB_POOL_TIMEOUT") or "15"))

        kwargs: dict[str, Any] = {
            "row_factory": dict_row,
            "prepare_threshold": None,
            "connect_timeout": 10,
        }
        if "sslmode=" not in db_url:
            kwargs["sslmode"] = "require"

        _pool = ConnectionPool(
            conninfo=db_url,
            min_size=min_size,
            max_size=max_size,
            timeout=pool_timeout,
            max_lifetime=300.0,
            max_idle=120.0,
            check=ConnectionPool.check_connection,
            kwargs=kwargs,
            open=True,
        )
        return _pool


def _bootstrap_if_needed(conn: Any) -> None:
    global _bootstrapped
    if _bootstrapped:
        return

    with _pool_lock:
        if _bootstrapped:
            return

        schema_sql_path = MIGRATIONS_DIR / "001_acadaura_schema.sql"
        indexes_sql_path = MIGRATIONS_DIR / "003_performance_indexes.sql"
        otp_sql_path = MIGRATIONS_DIR / "005_password_reset_otps.sql"
        perf_v6_sql_path = MIGRATIONS_DIR / "006_performance_indexes.sql"

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    to_regclass('public.users') IS NOT NULL AS has_users,
                    to_regclass('public.password_reset_otps') IS NOT NULL AS has_otps,
                    to_regclass('public.idx_audit_logs_action_target_ts') IS NOT NULL AS has_perf_v6
                """
            )
            state = cur.fetchone() or {}
            has_users = bool(state.get("has_users"))
            has_otps = bool(state.get("has_otps"))
            has_perf_v6 = bool(state.get("has_perf_v6"))

            if not has_users:
                if schema_sql_path.exists():
                    cur.execute(schema_sql_path.read_text(encoding="utf-8"))
                if indexes_sql_path.exists():
                    cur.execute(indexes_sql_path.read_text(encoding="utf-8"))
                if otp_sql_path.exists():
                    cur.execute(otp_sql_path.read_text(encoding="utf-8"))
                if perf_v6_sql_path.exists():
                    cur.execute(perf_v6_sql_path.read_text(encoding="utf-8"))
            else:
                if not has_otps and otp_sql_path.exists():
                    cur.execute(otp_sql_path.read_text(encoding="utf-8"))
                if not has_perf_v6:
                    if indexes_sql_path.exists():
                        cur.execute(indexes_sql_path.read_text(encoding="utf-8"))
                    if perf_v6_sql_path.exists():
                        cur.execute(perf_v6_sql_path.read_text(encoding="utf-8"))

            cur.execute(
                """
                SELECT
                    EXISTS (SELECT 1 FROM public.school_settings WHERE id = 1) AS has_school,
                    EXISTS (SELECT 1 FROM public.weekly_offs) AS has_wo,
                    EXISTS (SELECT 1 FROM public.academic_years) AS has_ay
                """
            )
            seed_state = cur.fetchone() or {}

            if not seed_state.get("has_school"):
                cur.execute(
                    """
                    INSERT INTO public.school_settings (
                        id, school_name, school_code, tagline, address, phone, email,
                        principal_name, established_year, logo_url
                    ) VALUES (
                        1, %s, %s, %s, %s, %s, %s, %s, %s, %s
                    ) ON CONFLICT (id) DO NOTHING
                    """,
                    (
                        os.getenv("SCHOOL_NAME") or "AcadAura Demo Academy",
                        os.getenv("SCHOOL_CODE") or "ACADAURA",
                        "Structured Attendance Workspace for Schools",
                        "Sector 14, Academic Enclave",
                        "+91 98000 00000",
                        os.getenv("SEED_PRINCIPAL_EMAIL") or "principal@acadaura.school",
                        os.getenv("SEED_PRINCIPAL_NAME") or "Principal Administrator",
                        "2024",
                        "",
                    ),
                )

            if not seed_state.get("has_wo"):
                cur.execute(
                    """
                    INSERT INTO public.weekly_offs (id, day_name, scope, is_active)
                    VALUES ('wo_sun', 'Sunday', 'all', TRUE)
                    ON CONFLICT DO NOTHING
                    """
                )

            if not seed_state.get("has_ay"):
                cur.execute(
                    """
                    INSERT INTO public.academic_years (
                        id, name, start_date, end_date, status, notes, activated_at
                    ) VALUES (
                        'ay_2026_27', '2026–27', '2026-04-01', '2027-03-31',
                        'active', 'Default academic session.', NOW()
                    ) ON CONFLICT DO NOTHING
                    """
                )

            seed_pw = (os.getenv("SEED_PRINCIPAL_PASSWORD") or "").strip()
            if seed_pw:
                cur.execute("SELECT EXISTS (SELECT 1 FROM public.users) AS has_any_user")
                if not (cur.fetchone() or {}).get("has_any_user"):
                    p_uid = (os.getenv("SEED_PRINCIPAL_UID") or "PRIN01").strip().upper()
                    p_email = (
                        os.getenv("SEED_PRINCIPAL_EMAIL") or "principal@acadaura.school"
                    ).strip().lower()
                    p_mobile = (os.getenv("SEED_PRINCIPAL_MOBILE") or "9000000001").strip()
                    p_name = (os.getenv("SEED_PRINCIPAL_NAME") or "Principal Administrator").strip()
                    cur.execute(
                        """
                        INSERT INTO public.users (
                            id, uid, mobile, email, full_name, role, password_hash,
                            status, gender, designation
                        ) VALUES (
                            'usr_prin_01', %s, %s, %s, %s, 'principal', %s,
                            'active', 'Male', 'Principal & School Administrator'
                        ) ON CONFLICT DO NOTHING
                        """,
                        (p_uid, p_mobile, p_email, p_name, hash_password(seed_pw)),
                    )
        conn.commit()
        _bootstrapped = True



@contextmanager
def get_conn() -> Iterator[Any]:
    pool = _ensure_pool()

    with pool.connection() as conn:
        _bootstrap_if_needed(conn)

        try:
            # Set the authenticated user's identity on THIS connection.
            # This allows PostgreSQL RLS policies using auth.uid() to work.
            if has_request_context():
                session = getattr(g, "session", None)

                if session and session.get("userId"):
                    user_id = str(session["userId"])

                    claims = {
                        "sub": user_id,
                        "role": "authenticated",
                    }

                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            SELECT
                                set_config(
                                    'request.jwt.claim.sub',
                                    %s,
                                    true
                                ),
                                set_config(
                                    'request.jwt.claims',
                                    %s,
                                    true
                                )
                            """,
                            (user_id, json.dumps(claims)),
                        )

            yield conn
            conn.commit()

        except Exception:
            conn.rollback()
            raise



def check_db_connection() -> tuple[bool, Optional[str]]:
    if not is_db_configured():
        return False, "DATABASE_URL is not configured."
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
        return True, None
    except Exception as exc:
        return False, str(exc)
