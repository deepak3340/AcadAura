import importlib.util
import os
import unittest

from backend.utils import (
    day_of_week_from_date_str,
    enumerate_dates_between,
    get_dates_in_month,
    hash_password,
    hash_session_token,
    is_valid_date_str,
    mask_identifier,
    parse_user_agent,
    roll_sort_key,
    sanitize_user,
    validate_password_strength,
    verify_password,
)

HAS_FLASK = importlib.util.find_spec("flask") is not None
HAS_PSYCOPG = importlib.util.find_spec("psycopg") is not None
HAS_LIVE_DB = bool(os.getenv("DATABASE_URL") and HAS_FLASK and HAS_PSYCOPG)


class CoreUtilsTests(unittest.TestCase):
    def test_scrypt_password_hashing_and_verification(self) -> None:
        hashed = hash_password("Principal@2026")
        self.assertIn(":", hashed)
        self.assertTrue(verify_password("Principal@2026", hashed))
        self.assertFalse(verify_password("WrongPass@2026", hashed))
        self.assertFalse(verify_password("", hashed))
        self.assertFalse(verify_password("Principal@2026", "malformed"))

    def test_session_token_hashing_and_identifier_masking(self) -> None:
        raw_token = "sess_" + "a" * 48
        hashed_a = hash_session_token(raw_token)
        hashed_b = hash_session_token(raw_token)
        self.assertEqual(hashed_a, hashed_b)
        self.assertTrue(hashed_a.startswith("sha256_"))
        self.assertNotIn(raw_token, hashed_a)

        masked_prefix, masked_ref = mask_identifier("PRIN01")
        self.assertEqual(masked_prefix, "PR***")
        self.assertTrue(masked_ref.startswith("ref:"))
        self.assertNotIn("PRIN01", masked_ref)

        pw_prefix, _ = mask_identifier("SuperSecretPassword!")
        self.assertEqual(pw_prefix, "Su***")
        self.assertNotIn("SuperSecret", pw_prefix)

    def test_password_strength_rules(self) -> None:
        self.assertIsNotNone(validate_password_strength(""))
        self.assertIsNotNone(validate_password_strength("Abc123"))
        self.assertIsNotNone(validate_password_strength("OnlyLettersHere"))
        self.assertIsNotNone(validate_password_strength("1234567890"))
        self.assertIsNotNone(validate_password_strength(" LeadingSpace1"))
        self.assertIsNone(validate_password_strength("Teacher@123"))

    def test_calendar_date_helpers(self) -> None:
        self.assertTrue(is_valid_date_str("2026-04-01"))
        self.assertFalse(is_valid_date_str("2026-02-30"))
        self.assertFalse(is_valid_date_str("01-04-2026"))
        self.assertEqual(day_of_week_from_date_str("2026-04-05"), "Sunday")
        feb_2024 = get_dates_in_month(2024, 2)
        self.assertEqual(len(feb_2024), 29)
        self.assertEqual(feb_2024[0], "2024-02-01")
        self.assertEqual(feb_2024[-1], "2024-02-29")
        span = enumerate_dates_between("2026-04-01", "2026-04-05")
        self.assertEqual(len(span), 5)

    def test_roll_sort_and_user_agent_and_sanitize(self) -> None:
        rolls = ["10", "2", "1", "11", "03"]
        self.assertEqual(sorted(rolls, key=roll_sort_key), ["1", "2", "03", "10", "11"])
        self.assertEqual(parse_user_agent("Mozilla/5.0 Chrome/120.0"), ("Desktop", "Chrome"))
        self.assertEqual(parse_user_agent("Mozilla/5.0 (iPhone) Safari/604"), ("Mobile", "Safari"))

        sanitized = sanitize_user(
            {
                "id": "u1",
                "uid": "PRIN01",
                "mobile": "9000000001",
                "email": "p@school.in",
                "full_name": "Principal Admin",
                "role": "principal",
                "status": "active",
                "password_hash": "secret_salt:secret_hash",
            }
        )
        assert sanitized is not None
        self.assertNotIn("password_hash", sanitized)
        self.assertEqual(sanitized["uid"], "PRIN01")


@unittest.skipUnless(HAS_FLASK, "Flask package is not installed in this environment")
class FlaskRouteSmokeTests(unittest.TestCase):
    def test_health_returns_503_when_database_unconfigured(self) -> None:
        from backend.app import create_app

        prev = os.environ.pop("DATABASE_URL", None)
        try:
            app = create_app()
            client = app.test_client()
            res = client.get("/api/health")
            self.assertEqual(res.status_code, 503)
            data = res.get_json()
            self.assertFalse(data["success"])
            self.assertFalse(data["databaseConfigured"])
            self.assertIn("Content-Security-Policy", res.headers)
            self.assertEqual(res.headers.get("X-Content-Type-Options"), "nosniff")
            self.assertEqual(res.headers.get("Cache-Control"), "no-store")
        finally:
            if prev is not None:
                os.environ["DATABASE_URL"] = prev

    def test_cors_allows_only_configured_frontend_origin(self) -> None:
        from unittest.mock import patch

        from backend.app import create_app

        allowed_origin = "https://forgettest-frontend.vercel.app"
        with patch.dict(os.environ, {"CORS_ALLOWED_ORIGINS": allowed_origin}):
            app = create_app()
            client = app.test_client()

            preflight = client.options(
                "/api/auth/login",
                headers={
                    "Origin": allowed_origin,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization,content-type",
                },
            )
            self.assertEqual(preflight.status_code, 200)
            self.assertEqual(preflight.headers.get("Access-Control-Allow-Origin"), allowed_origin)
            self.assertIn("Authorization", preflight.headers.get("Access-Control-Allow-Headers", ""))

            denied = client.options(
                "/api/auth/login",
                headers={"Origin": "https://untrusted.example"},
            )
            self.assertNotIn("Access-Control-Allow-Origin", denied.headers)

    def test_static_vendor_and_app_caching_headers(self) -> None:
        from backend.app import create_app

        app = create_app()
        client = app.test_client()
        static_res = client.get("/static/js/core.js")
        try:
            self.assertEqual(static_res.status_code, 200)
            self.assertIn("max-age=3600", static_res.headers.get("Cache-Control", ""))
        finally:
            static_res.close()

        vendor_res = client.get("/static/vendor/bootstrap/bootstrap.min.css")
        try:
            self.assertEqual(vendor_res.status_code, 200)
            self.assertIn("immutable", vendor_res.headers.get("Cache-Control", ""))
        finally:
            vendor_res.close()

    def test_protected_endpoints_require_auth_and_cookie_csrf_origin(self) -> None:
        from backend.app import create_app

        app = create_app()
        client = app.test_client()
        res = client.get("/api/students")
        self.assertEqual(res.status_code, 401)

        bulk_res = client.delete("/api/archived/bulk", json={"type": "students", "confirmationInput": "DELETE ALL"})
        self.assertEqual(bulk_res.status_code, 401)

        # Cookie-only state-changing request from a foreign Origin must be rejected with 403 before DB touch
        client.set_cookie("acadaura_session", "sess_dummy_token")
        csrf_res = client.delete(
            "/api/archived/bulk",
            json={"type": "students", "confirmationInput": "DELETE ALL"},
            headers={"Origin": "https://evil.example.com"},
        )
        self.assertEqual(csrf_res.status_code, 403)

    def test_archived_endpoint_and_bulk_delete_filtering(self) -> None:
        import datetime as dt
        from contextlib import contextmanager
        from unittest.mock import patch

        from backend.app import create_app
        from backend.utils import hash_session_token

        raw_token = "sess_" + "b" * 48
        hashed = hash_session_token(raw_token)
        now = dt.datetime.now(dt.timezone.utc)

        students = [
            {
                "id": "stu_1",
                "full_name": "Rohan Kumar",
                "admission_no": "ADM-1",
                "lifecycle_status": "archived",
                "archived_at": now,
                "class_id": "cls_10",
                "class_name": "Class 10",
                "section_name": "A",
                "roll_no": "1",
            },
            {
                "id": "stu_2",
                "full_name": "Ananya Verma",
                "admission_no": "ADM-2",
                "lifecycle_status": "archived",
                "archived_at": now,
                "class_id": "cls_10",
                "class_name": "Class 10",
                "section_name": "B",
                "roll_no": "2",
            },
        ]
        deleted_student_ids: list[str] = []
        reauth_valid = True

        class _Cur:
            def __init__(self) -> None:
                self._res: list[dict] = []

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return None

            def execute(self, sql: str, params: tuple = ()) -> None:
                s = " ".join(sql.split()).lower()
                if "from public.user_sessions s" in s:
                    self._res = [
                        {
                            "session_id": hashed,
                            "user_id": "usr_prin",
                            "role": "principal",
                            "last_activity_at": now,
                            "expires_at": now + dt.timedelta(hours=4),
                            "reauth_expires_at": (
                                now + dt.timedelta(minutes=5) if reauth_valid else None
                            ),
                            "full_name": "Principal Admin",
                            "user_status": "active",
                            "inactivity_timeout_minutes": 15,
                        }
                    ]
                elif "select reauth_expires_at from public.user_sessions" in s:
                    self._res = [
                        {
                            "reauth_expires_at": (
                                now + dt.timedelta(minutes=5) if reauth_valid else None
                            )
                        }
                    ]
                elif "from public.classes where status = 'archived'" in s:
                    self._res = []
                elif "from public.users where role = 'staff' and status = 'archived'" in s:
                    self._res = []
                elif "from public.students st" in s:
                    self._res = [st for st in students if st["id"] not in deleted_student_ids]
                elif "from public.classes order by display_order" in s:
                    self._res = [{"id": "cls_10", "name": "Class 10", "display_order": 10}]
                elif "from public.sections order by name" in s:
                    self._res = [
                        {"class_id": "cls_10", "name": "A"},
                        {"class_id": "cls_10", "name": "B"},
                    ]
                elif s.startswith("delete from public.students where id = any"):
                    for sid in params[0]:
                        if sid not in deleted_student_ids:
                            deleted_student_ids.append(sid)
                    self._res = []
                else:
                    self._res = []

            def fetchone(self):
                return self._res[0] if self._res else None

            def fetchall(self):
                return list(self._res)

        class _Conn:
            def cursor(self):
                return _Cur()

        @contextmanager
        def _fake_conn():
            yield _Conn()

        app = create_app()
        client = app.test_client()
        headers = {"Authorization": f"Bearer {raw_token}"}

        with (
            patch("backend.auth_middleware.get_conn", _fake_conn),
            patch("backend.blueprints.reports_settings_bp.get_conn", _fake_conn),
        ):
            res = client.get("/api/archived", headers=headers)
            self.assertEqual(res.status_code, 200)
            payload = res.get_json()
            self.assertEqual(len(payload["archived"]["students"]), 2)
            self.assertEqual(payload["archived"]["students"][0]["sectionName"], "A")
            self.assertEqual(payload["studentClassOptions"][0]["sections"], ["A", "B"])

            bad_confirm = client.delete(
                "/api/archived/bulk",
                json={"type": "students", "confirmationInput": "wrong"},
                headers=headers,
            )
            self.assertEqual(bad_confirm.status_code, 400)

            reauth_valid = False
            no_reauth = client.delete(
                "/api/archived/bulk",
                json={"type": "students", "confirmationInput": "DELETE ALL"},
                headers=headers,
            )
            self.assertEqual(no_reauth.status_code, 403)

            reauth_valid = True
            bulk_sec = client.delete(
                "/api/archived/bulk",
                json={
                    "type": "students",
                    "confirmationInput": "DELETE ALL",
                    "classId": "cls_10",
                    "sectionName": "A",
                },
                headers=headers,
            )
            self.assertEqual(bulk_sec.status_code, 200)
            bdata = bulk_sec.get_json()
            self.assertEqual(bdata["deletedCount"], 1)
            self.assertEqual(bdata["deletedIds"], ["stu_1"])


@unittest.skipUnless(HAS_LIVE_DB, "Live DATABASE_URL / psycopg not configured in this environment")
class SupabaseIntegrationTests(unittest.TestCase):
    def test_live_health_and_schema(self) -> None:
        from backend.db import check_db_connection

        ok, err = check_db_connection()
        self.assertTrue(ok, msg=err or "Expected live Supabase PostgreSQL connection")


if __name__ == "__main__":
    unittest.main()
