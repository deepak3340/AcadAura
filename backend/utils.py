import calendar
import datetime as dt
import hashlib
import hmac
import re
import secrets
from typing import Any, Optional
from zoneinfo import ZoneInfo

KOLKATA_TZ = ZoneInfo("Asia/Kolkata")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
WEEKDAYS = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
]


def today_kolkata() -> str:
    return dt.datetime.now(KOLKATA_TZ).strftime("%Y-%m-%d")


def now_utc() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def now_utc_iso() -> str:
    return now_utc().isoformat().replace("+00:00", "Z")


def to_iso(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, dt.datetime):
        if val.tzinfo is None:
            val = val.replace(tzinfo=dt.timezone.utc)
        return val.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(val, dt.date):
        return val.isoformat()
    return str(val)


def to_date_str(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, (dt.datetime, dt.date)):
        return val.strftime("%Y-%m-%d")
    return str(val)[:10]


def is_valid_date_str(val: Any) -> bool:
    if not isinstance(val, str) or not DATE_RE.match(val):
        return False
    try:
        dt.date.fromisoformat(val)
        return True
    except ValueError:
        return False


def day_of_week_from_date_str(date_str: str) -> str:
    d = dt.date.fromisoformat(date_str)
    return WEEKDAYS[d.weekday()]


def get_dates_in_month(year: int, month: int) -> list[str]:
    _, num_days = calendar.monthrange(year, month)
    return [f"{year:04d}-{month:02d}-{day:02d}" for day in range(1, num_days + 1)]


def enumerate_dates_between(start_date: str, end_date: str, limit: int = 400) -> list[str]:
    cur = dt.date.fromisoformat(start_date)
    end = dt.date.fromisoformat(end_date)
    out: list[str] = []
    while cur <= end and len(out) < limit:
        out.append(cur.isoformat())
        cur += dt.timedelta(days=1)
    return out


def hash_password(plain_password: str) -> str:
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(
        plain_password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=16384,
        r=8,
        p=1,
        dklen=64,
    )
    return f"{salt}:{derived.hex()}"


def verify_password(plain_password: str, stored_hash: str) -> bool:
    if not plain_password or not stored_hash:
        return False
    if stored_hash.startswith(("$2a$", "$2b$", "$2y$")):
        try:
            import bcrypt  # type: ignore

            return bool(bcrypt.checkpw(plain_password.encode("utf-8"), stored_hash.encode("utf-8")))
        except Exception:
            return False
    if ":" not in stored_hash:
        return False
    salt, key_hex = stored_hash.split(":", 1)
    if not salt or not key_hex:
        return False
    try:
        expected = bytes.fromhex(key_hex)
        derived = hashlib.scrypt(
            plain_password.encode("utf-8"),
            salt=salt.encode("utf-8"),
            n=16384,
            r=8,
            p=1,
            dklen=len(expected),
        )
        return hmac.compare_digest(expected, derived)
    except Exception:
        return False


def validate_password_strength(password: Any) -> Optional[str]:
    if not isinstance(password, str) or not password.strip():
        return "Password is required."
    if password != password.strip():
        return "Password cannot start or end with spaces."
    if len(password) < 8:
        return "Password must be at least 8 characters long."
    if not re.search(r"[A-Za-z]", password):
        return "Password must contain at least one letter."
    if not re.search(r"[0-9]", password):
        return "Password must contain at least one number."
    return None


def generate_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(6)}"


def hash_session_token(raw_token: str) -> str:
    digest = hashlib.sha256((raw_token or "").encode("utf-8")).hexdigest()
    return f"sha256_{digest}"


def mask_identifier(ident: str) -> tuple[str, str]:
    cleaned = (ident or "").strip()
    digest = hashlib.sha256(cleaned.lower().encode("utf-8")).hexdigest()[:16]
    prefix = f"{cleaned[:2]}***" if len(cleaned) > 2 else "***"
    return prefix, f"ref:{digest}"


def generate_staff_uid(existing_uids: set[str]) -> str:
    for _ in range(100):
        candidate = str(100000 + secrets.randbelow(900000))
        if candidate not in existing_uids:
            return candidate
    return f"STF{str(int(now_utc().timestamp()))[-4:]}"


def sanitize_user(row: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not row:
        return None
    role = row.get("role") or "staff"
    out: dict[str, Any] = {
        "id": row["id"],
        "uid": row["uid"],
        "mobile": row["mobile"],
        "email": row["email"],
        "fullName": row["full_name"],
        "role": role,
        "status": row["status"],
        "gender": row.get("gender") or "Male",
        "designation": row.get("designation")
        or ("Principal & School Administrator" if role == "principal" else "Teacher"),
        "createdAt": to_iso(row.get("created_at")),
        "updatedAt": to_iso(row.get("updated_at")),
    }
    if row.get("archived_at"):
        out["archivedAt"] = to_iso(row.get("archived_at"))
    if row.get("archived_by"):
        out["archivedBy"] = row.get("archived_by")
    return out


def parse_user_agent(ua: str) -> tuple[str, str]:
    lower = (ua or "").lower()
    device_type = "Desktop"
    if "ipad" in lower or "tablet" in lower:
        device_type = "Tablet"
    elif "mobile" in lower or "iphone" in lower or "android" in lower:
        device_type = "Mobile"

    browser = "Browser"
    if "edg/" in lower:
        browser = "Edge"
    elif "chrome/" in lower:
        browser = "Chrome"
    elif "firefox/" in lower:
        browser = "Firefox"
    elif "safari/" in lower:
        browser = "Safari"
    return device_type, browser


def get_client_ip(request_obj: Any) -> str:
    return request_obj.remote_addr or "127.0.0.1"


def roll_sort_key(roll: str) -> tuple[int, str]:
    s = str(roll or "")
    return (len(s), s)
