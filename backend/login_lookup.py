import re
import unicodedata
from typing import Any, Optional

INVISIBLE_RE = re.compile(r"[\u200b-\u200d\u2060\ufeff]")
PHONE_CHARS_RE = re.compile(r"^[+\d\s\-().]+$")


def normalize_identifier(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = unicodedata.normalize("NFKC", value)
    cleaned = INVISIBLE_RE.sub("", cleaned)
    return cleaned.strip()


def _compact_identifier(value: Any) -> str:
    return re.sub(r"\s+", "", normalize_identifier(value))


def mobile_variants(identifier: str) -> list[str]:
    variants: list[str] = []
    if identifier:
        variants.append(identifier)
    if PHONE_CHARS_RE.match(identifier):
        digits = re.sub(r"\D", "", identifier)
        if digits and digits not in variants:
            variants.append(digits)
        if len(digits) > 10:
            last10 = digits[-10:]
            if last10 not in variants:
                variants.append(last10)
    return variants


def find_login_user(conn: Any, raw_identifier: Any) -> Optional[dict[str, Any]]:
    ident = _compact_identifier(raw_identifier)
    if not ident:
        return None
    lowered = ident.lower()
    variants = mobile_variants(ident)

    with conn.cursor() as cur:
        # 1. Fast indexed lookup in deterministic priority: UID > mobile > email
        cur.execute(
            """
            SELECT * FROM public.users
            WHERE LOWER(uid) = %s
            LIMIT 1
            """,
            (lowered,),
        )
        row = cur.fetchone()
        if row:
            return row

        if variants:
            cur.execute(
                """
                SELECT * FROM public.users
                WHERE mobile = ANY(%s)
                LIMIT 1
                """,
                (variants,),
            )
            row = cur.fetchone()
            if row:
                return row

        cur.execute(
            """
            SELECT * FROM public.users
            WHERE LOWER(email) = %s
            LIMIT 1
            """,
            (lowered,),
        )
        row = cur.fetchone()
        if row:
            return row

        # 2. Tolerant fallback for stray whitespace/NBSP/zero-width characters in DB columns
        cur.execute("SELECT * FROM public.users")
        all_users = cur.fetchall()
        variant_set = set(variants)
        best_rank: Optional[int] = None
        best_user: Optional[dict[str, Any]] = None
        for user in all_users:
            rank: Optional[int] = None
            if _compact_identifier(user.get("uid")).lower() == lowered:
                rank = 0
            elif _compact_identifier(user.get("mobile")) in variant_set:
                rank = 1
            elif _compact_identifier(user.get("email")).lower() == lowered:
                rank = 2
            if rank is not None and (best_rank is None or rank < best_rank):
                best_rank = rank
                best_user = user
        if best_user:
            return best_user

        # 3. Single active principal fallback via school_settings.email
        if "@" in ident:
            cur.execute("SELECT email FROM public.school_settings WHERE id = 1")
            settings_row = cur.fetchone()
            if (
                settings_row
                and _compact_identifier(settings_row.get("email")).lower() == lowered
            ):
                cur.execute(
                    """
                    SELECT * FROM public.users
                    WHERE role = 'principal' AND status = 'active'
                    """
                )
                principals = cur.fetchall()
                if len(principals) == 1:
                    return principals[0]

    return None
