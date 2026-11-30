import unittest
from typing import Any

from backend.login_lookup import find_login_user, mobile_variants, normalize_identifier


class _FakeCursor:
    def __init__(self, users: list[dict[str, Any]], school_email: str = "") -> None:
        self.users = users
        self.school_email = school_email
        self.queries: list[str] = []
        self._result: list[dict[str, Any]] = []

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        return None

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> None:
        self.queries.append(sql)
        normalized_sql = " ".join(sql.split()).lower()
        if "where lower(uid) = %s" in normalized_sql:
            target = params[0]
            self._result = [u for u in self.users if u["uid"].lower() == target][:1]
        elif "where mobile = any(%s)" in normalized_sql:
            variants = set(params[0])
            self._result = [u for u in self.users if u["mobile"] in variants][:1]
        elif "where lower(email) = %s" in normalized_sql:
            target = params[0]
            self._result = [u for u in self.users if u["email"].lower() == target][:1]
        elif "from public.school_settings where id = 1" in normalized_sql:
            self._result = [{"email": self.school_email}] if self.school_email else []
        elif "where role = 'principal' and status = 'active'" in normalized_sql:
            self._result = [
                u for u in self.users if u["role"] == "principal" and u["status"] == "active"
            ]
        elif normalized_sql == "select * from public.users":
            self._result = list(self.users)
        else:
            self._result = []

    def fetchone(self) -> dict[str, Any] | None:
        return self._result[0] if self._result else None

    def fetchall(self) -> list[dict[str, Any]]:
        return list(self._result)


class _FakeConn:
    def __init__(self, users: list[dict[str, Any]], school_email: str = "") -> None:
        self.users = users
        self.school_email = school_email
        self.last_cursor: _FakeCursor | None = None

    def cursor(self) -> _FakeCursor:
        self.last_cursor = _FakeCursor(self.users, self.school_email)
        return self.last_cursor


class LoginLookupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.users = [
            {
                "id": "usr_prin_01",
                "uid": "PRIN01",
                "mobile": "9000000001",
                "email": "principal@acadaura.school",
                "role": "principal",
                "status": "active",
            },
            {
                "id": "stf_01",
                "uid": "445566",
                "mobile": "9876543210",
                "email": "rohit@school.in",
                "role": "staff",
                "status": "active",
            },
            {
                "id": "stf_02",
                "uid": " 998877\u00a0",
                "mobile": "9123456789 ",
                "email": "meera@school.in\u200b",
                "role": "staff",
                "status": "active",
            },
        ]

    def test_normalize_identifier_strips_zero_width_and_nfkc(self) -> None:
        self.assertEqual(normalize_identifier("  \uff30RIN01\u200b\ufeff  "), "PRIN01")
        self.assertEqual(normalize_identifier(None), "")

    def test_mobile_variants_supports_country_code_and_formatting(self) -> None:
        variants = mobile_variants("+91 98765-43210")
        self.assertIn("919876543210", variants)
        self.assertIn("9876543210", variants)

    def test_uid_mobile_email_lookup_priority_and_query_budget(self) -> None:
        conn = _FakeConn(self.users)
        by_uid = find_login_user(conn, "prin01")
        self.assertIsNotNone(by_uid)
        assert by_uid is not None
        self.assertEqual(by_uid["id"], "usr_prin_01")
        assert conn.last_cursor is not None
        self.assertEqual(len(conn.last_cursor.queries), 1)

        by_phone = find_login_user(conn, "+91-98765 43210")
        self.assertIsNotNone(by_phone)
        assert by_phone is not None
        self.assertEqual(by_phone["id"], "stf_01")

        by_email = find_login_user(conn, "ROHIT@School.in")
        self.assertIsNotNone(by_email)
        assert by_email is not None
        self.assertEqual(by_email["id"], "stf_01")

    def test_tolerant_fallback_handles_nbsp_and_zero_width_in_db(self) -> None:
        conn = _FakeConn(self.users)
        found = find_login_user(conn, "meera@school.in")
        self.assertIsNotNone(found)
        assert found is not None
        self.assertEqual(found["id"], "stf_02")

        found_uid = find_login_user(conn, "998877")
        self.assertIsNotNone(found_uid)
        assert found_uid is not None
        self.assertEqual(found_uid["id"], "stf_02")

    def test_single_active_principal_school_email_fallback(self) -> None:
        conn = _FakeConn(self.users, school_email="office@acadaura.school")
        found = find_login_user(conn, "Office@AcadAura.School")
        self.assertIsNotNone(found)
        assert found is not None
        self.assertEqual(found["id"], "usr_prin_01")

        # Ambiguous when two active principals exist -> refuse fallback
        two_principals = self.users + [
            {
                "id": "usr_prin_02",
                "uid": "PRIN02",
                "mobile": "9000000002",
                "email": "prin2@acadaura.school",
                "role": "principal",
                "status": "active",
            }
        ]
        conn2 = _FakeConn(two_principals, school_email="office@acadaura.school")
        self.assertIsNone(find_login_user(conn2, "office@acadaura.school"))


if __name__ == "__main__":
    unittest.main()
