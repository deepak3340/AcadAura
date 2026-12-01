import datetime as dt
import io
import logging
import os
import unittest
from contextlib import contextmanager
from unittest.mock import patch

from backend.app import create_app
from backend.utils import hash_session_token


def _make_session_row(role: str = "principal", hashed_token: str = "sha256_tok") -> dict:
    now = dt.datetime.now(dt.timezone.utc)
    return {
        "session_id": hashed_token,
        "user_id": "usr_prin" if role == "principal" else "usr_staff",
        "role": role,
        "last_activity_at": now,
        "expires_at": now + dt.timedelta(hours=4),
        "reauth_expires_at": now + dt.timedelta(minutes=5),
        "full_name": "Principal Admin" if role == "principal" else "Teacher One",
        "user_status": "active",
        "inactivity_timeout_minutes": 15,
    }


class BatchQueryBudgetAndLanSecurityTests(unittest.TestCase):
    def test_health_connected_payload_and_request_id_logging(self) -> None:
        app = create_app()
        client = app.test_client()

        log_stream = io.StringIO()
        handler = logging.StreamHandler(log_stream)
        app.logger.addHandler(handler)
        try:
            with (
                patch("backend.app.is_db_configured", return_value=True),
                patch("backend.app.check_db_connection", return_value=(True, None)),
            ):
                res = client.get(
                    "/api/health",
                    headers={
                        "X-Request-ID": "lan-probe-123",
                        "Authorization": "Bearer super_secret_token_never_log",
                    },
                )
        finally:
            app.logger.removeHandler(handler)

        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertTrue(data["success"])
        self.assertEqual(data["status"], "ok")
        self.assertEqual(data["database"], "connected")
        self.assertTrue(data["dbReachable"])
        self.assertEqual(res.headers.get("X-Request-ID"), "lan-probe-123")

        logged = log_stream.getvalue()
        self.assertIn("request_id=lan-probe-123", logged)
        self.assertIn("path=/api/health", logged)
        self.assertIn("status=200", logged)
        self.assertNotIn("super_secret_token_never_log", logged)

    def test_http_lan_never_receives_hsts_even_in_production_env(self) -> None:
        with patch.dict(os.environ, {"APP_ENV": "production"}):
            app = create_app()
            client = app.test_client()

            http_res = client.get("/", base_url="http://192.168.1.50:3000")
            try:
                self.assertEqual(http_res.status_code, 200)
                self.assertNotIn("Strict-Transport-Security", http_res.headers)
            finally:
                http_res.close()

            https_res = client.get(
                "/",
                base_url="https://acadaura.onrender.com",
                headers={"X-Forwarded-Proto": "https"},
            )
            try:
                self.assertEqual(https_res.status_code, 200)
                self.assertIn("Strict-Transport-Security", https_res.headers)
            finally:
                https_res.close()

    def test_save_student_attendance_batches_50_records_into_single_upsert(self) -> None:
        raw_token = "sess_" + "c" * 48
        hashed = hash_session_token(raw_token)
        enrollments = [
            {"id": f"enr_{i}", "student_id": f"stu_{i}", "section_name": "A"}
            for i in range(50)
        ]
        executed_sqls: list[str] = []

        class _Cur:
            def __init__(self) -> None:
                self._res: list[dict] = []

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return None

            def execute(self, sql: str, params: tuple = ()) -> None:
                s = " ".join(sql.split()).lower()
                executed_sqls.append(s)
                if "from public.user_sessions s" in s:
                    self._res = [_make_session_row("principal", hashed)]
                elif "from public.weekly_offs" in s or "from public.holidays" in s:
                    self._res = []
                elif "from public.attendance_locks" in s:
                    self._res = []
                elif "from public.academic_years where id = %s" in s:
                    self._res = [{"status": "active"}]
                elif "from public.student_enrollments se" in s:
                    self._res = enrollments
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
        records = [
            {
                "studentId": f"stu_{i}",
                "enrollmentId": f"enr_{i}",
                "status": "present" if i % 5 != 0 else "not_marked",
                "note": f"note {i}",
            }
            for i in range(50)
        ]

        with (
            patch("backend.auth_middleware.get_conn", _fake_conn),
            patch("backend.blueprints.attendance_bp.get_conn", _fake_conn),
        ):
            res = client.post(
                "/api/attendance/student",
                json={
                    "academicYearId": "ay_2025",
                    "classId": "cls_10",
                    "sectionName": "A",
                    "date": "2026-04-01",
                    "records": records,
                },
                headers={"Authorization": f"Bearer {raw_token}"},
            )

        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertTrue(data["success"])
        self.assertEqual(data["summary"]["presentCount"], 40)
        self.assertEqual(data["summary"]["notMarkedCount"], 10)

        upserts = [q for q in executed_sqls if "insert into public.student_attendance" in q]
        deletes = [q for q in executed_sqls if "delete from public.student_attendance" in q]
        self.assertEqual(len(upserts), 1)
        self.assertEqual(len(deletes), 1)

    def test_save_staff_attendance_batches_30_records_into_single_upsert(self) -> None:
        raw_token = "sess_" + "d" * 48
        hashed = hash_session_token(raw_token)
        executed_sqls: list[str] = []

        class _Cur:
            def __init__(self) -> None:
                self._res: list[dict] = []

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return None

            def execute(self, sql: str, params: tuple = ()) -> None:
                s = " ".join(sql.split()).lower()
                executed_sqls.append(s)
                if "from public.user_sessions s" in s:
                    self._res = [_make_session_row("principal", hashed)]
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
        records = [
            {
                "staffId": f"stf_{i}",
                "status": "present" if i < 25 else "not_marked",
                "remarks": "",
            }
            for i in range(30)
        ]

        with (
            patch("backend.auth_middleware.get_conn", _fake_conn),
            patch("backend.blueprints.attendance_bp.get_conn", _fake_conn),
        ):
            res = client.post(
                "/api/attendance/staff",
                json={"date": "2026-04-01", "records": records},
                headers={"Authorization": f"Bearer {raw_token}"},
            )

        self.assertEqual(res.status_code, 200)
        upserts = [q for q in executed_sqls if "insert into public.staff_attendance" in q]
        deletes = [q for q in executed_sqls if "delete from public.staff_attendance" in q]
        self.assertEqual(len(upserts), 1)
        self.assertEqual(len(deletes), 1)


if __name__ == "__main__":
    unittest.main()
