from typing import Any, Optional

from flask import g, has_request_context

from .utils import day_of_week_from_date_str, generate_id, to_date_str, to_iso


def write_audit_log(
    conn: Any,
    *,
    user_id: str,
    user_name: str,
    user_role: str,
    action: str,
    details: str,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    ip_address: Optional[str] = None,
) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO public.audit_logs (
                id, timestamp, user_id, user_name, user_role, action,
                target_type, target_id, details, ip_address
            ) VALUES (
                %s, NOW(), %s, %s, %s, %s, %s, %s, %s, %s
            )
            """,
            (
                generate_id("log"),
                user_id,
                user_name,
                user_role,
                action,
                target_type,
                target_id,
                details,
                ip_address,
            ),
        )


def _get_calendar_cache(conn: Any) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if has_request_context() and hasattr(g, "_acadaura_cal_cache"):
        return g._acadaura_cal_cache

    with conn.cursor() as cur:
        cur.execute(
            "SELECT day_name, scope, is_active FROM public.weekly_offs WHERE is_active = TRUE"
        )
        weekly_offs = cur.fetchall()
        cur.execute(
            """
            SELECT name, start_date, end_date, scope, is_active
            FROM public.holidays
            WHERE is_active = TRUE
            ORDER BY start_date ASC
            """
        )
        raw_holidays = cur.fetchall()

    holidays = [
        {
            "name": hol["name"],
            "start_d": to_date_str(hol["start_date"]),
            "end_d": to_date_str(hol["end_date"]),
            "scope": hol["scope"],
            "is_active": bool(hol["is_active"]),
        }
        for hol in raw_holidays
    ]

    payload = (weekly_offs, holidays)
    if has_request_context():
        g._acadaura_cal_cache = payload
    return payload


def check_calendar_day(
    conn: Any, date_str: str, target: str
) -> dict[str, Any]:
    scopes = ("all", "students_only") if target == "student" else ("all", "staff_only")
    day_name = day_of_week_from_date_str(date_str)
    weekly_offs, holidays = _get_calendar_cache(conn)

    for off in weekly_offs:
        if off["is_active"] and off["day_name"] == day_name and off["scope"] in scopes:
            return {
                "isWorkingDay": False,
                "reason": f"Weekly Off ({day_name})",
                "kind": "weekly_off",
            }

    for hol in holidays:
        if (
            hol["is_active"]
            and hol["start_d"] <= date_str <= hol["end_d"]
            and hol["scope"] in scopes
        ):
            hol_name = hol["name"]
            return {
                "isWorkingDay": False,
                "reason": f"Holiday: {hol_name}",
                "kind": "holiday",
            }

    return {
        "isWorkingDay": True,
        "reason": "School Working Day",
        "kind": "working",
    }


def get_active_academic_year(conn: Any) -> Optional[dict[str, Any]]:
    if has_request_context() and hasattr(g, "_acadaura_active_ay"):
        return g._acadaura_active_ay

    with conn.cursor() as cur:
        cur.execute(
            "SELECT * FROM public.academic_years WHERE status = 'active' LIMIT 1"
        )
        row = cur.fetchone()

    if has_request_context():
        g._acadaura_active_ay = row
    return row


def is_teacher_assigned_on_date(
    conn: Any,
    teacher_id: str,
    class_id: str,
    section_name: str,
    date_str: str,
) -> bool:
    sec = section_name or ""
    cache_key = (teacher_id, class_id, sec, date_str)
    if has_request_context():
        cache = getattr(g, "_acadaura_assign_cache", None)
        if cache is None:
            cache = {}
            g._acadaura_assign_cache = cache
        elif cache_key in cache:
            return cache[cache_key]

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT 1 FROM public.teacher_assignments
            WHERE teacher_id = %s
              AND class_id = %s
              AND is_active = TRUE
              AND (section_name = '' OR section_name = %s)
              AND effective_from <= %s::date
              AND (effective_to IS NULL OR effective_to >= %s::date)
            LIMIT 1
            """,
            (teacher_id, class_id, sec, date_str, date_str),
        )
        assigned = cur.fetchone() is not None

    if has_request_context():
        g._acadaura_assign_cache[cache_key] = assigned
    return assigned


def get_attendance_lock(
    conn: Any,
    *,
    scope: str,
    lock_date: str,
    academic_year_id: Optional[str] = None,
    class_id: Optional[str] = None,
    section_name: str = "",
) -> Optional[dict[str, Any]]:
    with conn.cursor() as cur:
        if scope == "staff":
            cur.execute(
                """
                SELECT al.*, u.full_name AS locked_by_name
                FROM public.attendance_locks al
                LEFT JOIN public.users u ON u.id = al.locked_by
                WHERE al.scope = 'staff'
                  AND COALESCE(al.academic_year_id, '') = ''
                  AND COALESCE(al.class_id, '') = ''
                  AND al.section_name = ''
                  AND al.lock_date = %s::date
                LIMIT 1
                """,
                (lock_date,),
            )
        else:
            cur.execute(
                """
                SELECT al.*, u.full_name AS locked_by_name
                FROM public.attendance_locks al
                LEFT JOIN public.users u ON u.id = al.locked_by
                WHERE al.scope = 'student'
                  AND COALESCE(al.academic_year_id, '') = %s
                  AND COALESCE(al.class_id, '') = %s
                  AND al.section_name = %s
                  AND al.lock_date = %s::date
                LIMIT 1
                """,
                (academic_year_id or "", class_id or "", section_name or "", lock_date),
            )
        return cur.fetchone()


def get_school_settings(conn: Any) -> dict[str, Any]:
    if has_request_context() and hasattr(g, "_acadaura_settings"):
        return g._acadaura_settings
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM public.school_settings WHERE id = 1")
        row = cur.fetchone() or {
            "id": 1,
            "school_name": "AcadAura School",
            "school_code": "ACADAURA",
            "tagline": "",
            "address": "",
            "phone": "",
            "email": "",
            "principal_name": "",
            "established_year": "",
            "logo_url": "",
            "paid_leave_weight": 1.0,
            "unpaid_leave_weight": 0.0,
            "half_day_present_weight": 0.5,
            "half_day_paid_leave_weight": 1.0,
            "half_day_unpaid_leave_weight": 0.5,
            "allow_teacher_edit_same_day": True,
            "inactivity_timeout_minutes": 15,
            "max_session_lifetime_hours": 8,
        }
    if has_request_context():
        g._acadaura_settings = row
    return row


def policy_from_settings(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "paidLeaveWeight": float(row.get("paid_leave_weight") if row.get("paid_leave_weight") is not None else 1.0),
        "unpaidLeaveWeight": float(row.get("unpaid_leave_weight") if row.get("unpaid_leave_weight") is not None else 0.0),
        "halfDayPresentWeight": float(row.get("half_day_present_weight") if row.get("half_day_present_weight") is not None else 0.5),
        "halfDayPaidLeaveWeight": float(row.get("half_day_paid_leave_weight") if row.get("half_day_paid_leave_weight") is not None else 1.0),
        "halfDayUnpaidLeaveWeight": float(row.get("half_day_unpaid_leave_weight") if row.get("half_day_unpaid_leave_weight") is not None else 0.5),
        "allowTeacherEditSameDay": bool(row.get("allow_teacher_edit_same_day") if row.get("allow_teacher_edit_same_day") is not None else True),
        "inactivityTimeoutMinutes": int(row.get("inactivity_timeout_minutes") or 15),
        "maxSessionLifetimeHours": int(row.get("max_session_lifetime_hours") or 8),
    }


def compute_payable_contribution(status: str, policy: dict[str, Any]) -> float:
    mapping = {
        "present": 1.0,
        "absent": 0.0,
        "paid_leave": policy["paidLeaveWeight"],
        "unpaid_leave": policy["unpaidLeaveWeight"],
        "half_day_present": policy["halfDayPresentWeight"],
        "half_day_paid_leave": policy["halfDayPaidLeaveWeight"],
        "half_day_unpaid_leave": policy["halfDayUnpaidLeaveWeight"],
    }
    return float(mapping.get(status, 0.0))


def serialize_academic_year(row: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not row:
        return None
    out: dict[str, Any] = {
        "id": row["id"],
        "name": row["name"],
        "startDate": to_date_str(row["start_date"]),
        "endDate": to_date_str(row["end_date"]),
        "status": row["status"],
        "notes": row.get("notes") or "",
        "createdAt": to_iso(row.get("created_at")),
    }
    if row.get("activated_at"):
        out["activatedAt"] = to_iso(row.get("activated_at"))
    if row.get("closed_at"):
        out["closedAt"] = to_iso(row.get("closed_at"))
    if row.get("closed_by"):
        out["closedBy"] = row.get("closed_by")
    return out


def serialize_school(school: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": school.get("school_name") or "AcadAura School",
        "code": school.get("school_code") or "ACADAURA",
        "tagline": school.get("tagline") or "",
        "address": school.get("address") or "",
        "phone": school.get("phone") or "",
        "email": school.get("email") or "",
        "principalName": school.get("principal_name") or "",
        "establishedYear": school.get("established_year") or "",
        "logoUrl": school.get("logo_url") or "",
    }
