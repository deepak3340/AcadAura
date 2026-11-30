#!/usr/bin/env python3
"""Diagnostic CLI for verifying AcadAura login lookup and credentials against Supabase PostgreSQL."""

import argparse
from pathlib import Path
import sys

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

from backend.db import check_db_connection, get_conn  # noqa: E402
from backend.login_lookup import find_login_user, normalize_identifier  # noqa: E402
from backend.utils import verify_password  # noqa: E402


def main() -> int:
    load_dotenv(ROOT_DIR / ".env")
    parser = argparse.ArgumentParser(description="Diagnose AcadAura user login lookup.")
    parser.add_argument("identifier", help="UID, mobile number, or email to test")
    parser.add_argument("--password", default="", help="Optional password to verify against stored scrypt hash")
    args = parser.parse_args()

    ok, err = check_db_connection()
    if not ok:
        print(f"ERROR: Database connection failed: {err}")
        return 1

    ident = normalize_identifier(args.identifier)
    with get_conn() as conn:
        user = find_login_user(conn, ident)
        if not user:
            print(f"NOT FOUND: No user matched normalized identifier '{ident}'.")
            return 2

        print(
            f"FOUND: id={user['id']} uid={user['uid']} role={user['role']} "
            f"status={user['status']} email={user['email']} mobile={user['mobile']}"
        )
        if args.password:
            matched = verify_password(args.password, user["password_hash"])
            print(f"PASSWORD CHECK: {'MATCH' if matched else 'MISMATCH'}")
            return 0 if matched else 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
