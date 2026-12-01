from typing import Any

from flask import Blueprint, g, jsonify, request

from ..auth_middleware import authenticate_session, require_principal
from ..db import get_conn
from ..domain import (
    check_calendar_day,
    compute_payable_contribution,
    get_active_academic_year,
    get_attendance_lock,
    get_school_settings,
    is_teacher_assigned_on_date,
    policy_from_settings,
    serialize_academic_year,
    write_audit_log,
)
from ..utils import (
    generate_id,
    get_client_ip,
    get_dates_in_month,
    is_valid_date_str,
    roll_sort_key,
    to_date_str,
    to_iso,
    today_kolkata,
)

attendance_bp = Blueprint("attendance", __name__)


def _serialize_lock(row: dict[str, Any], class_name: str = "") -> dict[str, Any]:
    return {
        "id": row["id"],
        "scope": row["scope"],
        "academicYearId": row.get("academic_year_id"),
        "classId": row.get("class_id"),
        "className": class_name or row.get("class_name") or "",
        "sectionName": row.get("section_name") or "",
        "lockDate": to_date_str(row["lock_date"]),
        "isLocked": bool(row["is_locked"]),
        "lockedBy": row.get("locked_by"),
        "lockedByName": row.get("locked_by_name") or "",
        "lockedAt": to_iso(row.get("locked_at")),
        "unlockedBy": row.get("unlocked_by"),
        "unlockedAt": to_iso(row.get("unlocked_at")),
        "unlockReason": row.get("unlock_reason") or "",
    }


@attendance_bp.route("/dashboard/principal", methods=["GET"])
@authenticate_session
@require_principal
def principal_dashboard() -> Any:
    today = today_kolkata()
    with get_conn() as conn:
        active_ay = get_active_academic_year(conn)
        student_cal = check_calendar_day(conn, today, "student")
        staff_cal = check_calendar_day(conn, today, "staff")

        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM public.classes WHERE status = 'active' ORDER BY display_order ASC, name ASC"
            )
            classes = cur.fetchall()

            total_students = 0
            class_progress = []
            present_today = 0
            absent_today = 0
            leave_today = 0

            if active_ay:
                cur.execute(
                    """
                    SELECT se.class_id, COUNT(*) AS cnt
                    FROM public.student_enrollments se
                    JOIN public.students st ON st.id = se.student_id
                    WHERE se.academic_year_id = %s
                      AND se.status = 'active'
                      AND st.lifecycle_status = 'active'
                    GROUP BY se.class_id
                    """,
                    (active_ay["id"],),
                )
                enr_counts = {r["class_id"]: int(r["cnt"]) for r in cur.fetchall()}

                cur.execute(
                    """
                    SELECT sa.class_id, sa.status, COUNT(*) AS cnt
                    FROM public.student_attendance sa
                    JOIN public.student_enrollments se ON se.id = sa.enrollment_id
                    JOIN public.students st ON st.id = se.student_id
                    WHERE sa.academic_year_id = %s
                      AND sa.attendance_date = %s::date
                      AND st.lifecycle_status = 'active'
                    GROUP BY sa.class_id, sa.status
                    """,
                    (active_ay["id"], today),
                )
                att_by_cls: dict[str, dict[str, int]] = {}
                for r in cur.fetchall():
                    b = att_by_cls.setdefault(
                        r["class_id"], {"present": 0, "absent": 0, "leave": 0}
                    )
                    b[r["status"]] = int(r["cnt"])

                cur.execute(
                    """
                    SELECT class_id FROM public.attendance_locks
                    WHERE scope = 'student'
                      AND COALESCE(academic_year_id, '') = %s
                      AND lock_date = %s::date
                      AND is_locked = TRUE
                    """,
                    (active_ay["id"], today),
                )
                locked_classes = {r["class_id"] for r in cur.fetchall() if r.get("class_id")}

                for cls in classes:
                    cid = cls["id"]
                    cls_total = enr_counts.get(cid, 0)
                    b = att_by_cls.get(cid, {"present": 0, "absent": 0, "leave": 0})
                    p_cnt = b["present"]
                    a_cnt = b["absent"]
                    l_cnt = b["leave"]
                    m_cnt = p_cnt + a_cnt + l_cnt
                    nm_cnt = max(0, cls_total - m_cnt)

                    total_students += cls_total
                    present_today += p_cnt
                    absent_today += a_cnt
                    leave_today += l_cnt

                    class_progress.append(
                        {
                            "classId": cid,
                            "className": cls["name"],
                            "totalStudents": cls_total,
                            "presentCount": p_cnt,
                            "absentCount": a_cnt,
                            "leaveCount": l_cnt,
                            "markedCount": m_cnt,
                            "notMarkedCount": nm_cnt,
                            "isLocked": cid in locked_classes,
                        }
                    )

            not_marked_today = max(
                0, total_students - (present_today + absent_today + leave_today)
            )

            cur.execute(
                "SELECT id FROM public.users WHERE role = 'staff' AND status = 'active'"
            )
            active_staff_ids = [r["id"] for r in cur.fetchall()]
            total_active_staff = len(active_staff_ids)

            staff_counts = {
                "present": 0,
                "absent": 0,
                "paid_leave": 0,
                "unpaid_leave": 0,
                "half_day_present": 0,
                "half_day_paid_leave": 0,
                "half_day_unpaid_leave": 0,
            }
            if active_staff_ids:
                cur.execute(
                    """
                    SELECT status, COUNT(*) AS cnt
                    FROM public.staff_attendance
                    WHERE attendance_date = %s::date AND staff_id = ANY(%s)
                    GROUP BY status
                    """,
                    (today, active_staff_ids),
                )
                for r in cur.fetchall():
                    if r["status"] in staff_counts:
                        staff_counts[r["status"]] = int(r["cnt"])
            marked_staff = sum(staff_counts.values())

            cur.execute(
                """
                SELECT action, details, timestamp, user_name, user_role
                FROM public.audit_logs
                ORDER BY timestamp DESC
                LIMIT 10
                """
            )
            recent_logs = [
                {
                    "action": r["action"],
                    "details": r["details"],
                    "timestamp": to_iso(r["timestamp"]),
                    "userName": r["user_name"],
                    "userRole": r["user_role"],
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT
                    (SELECT COUNT(*) FROM public.classes WHERE status = 'archived') AS archived_classes,
                    (SELECT COUNT(*) FROM public.users WHERE role = 'staff' AND status = 'archived') AS archived_staff,
                    (SELECT COUNT(*) FROM public.students WHERE lifecycle_status = 'archived') AS archived_students
                """
            )
            arch_row = cur.fetchone() or {}
            arch_classes = int(arch_row.get("archived_classes") or 0)
            arch_staff = int(arch_row.get("archived_staff") or 0)
            arch_students = int(arch_row.get("archived_students") or 0)

        return jsonify(
            {
                "success": True,
                "today": today,
                "activeAcademicYear": serialize_academic_year(active_ay),
                "calendar": {"student": student_cal, "staff": staff_cal},
                "students": {
                    "totalActive": total_students,
                    "presentToday": present_today,
                    "absentToday": absent_today,
                    "leaveToday": leave_today,
                    "notMarkedToday": not_marked_today,
                },
                "staff": {
                    "totalActiveStaff": total_active_staff,
                    "present": staff_counts["present"],
                    "absent": staff_counts["absent"],
                    "paidLeave": staff_counts["paid_leave"],
                    "unpaidLeave": staff_counts["unpaid_leave"],
                    "halfDayPresent": staff_counts["half_day_present"],
                    "halfDayPaidLeave": staff_counts["half_day_paid_leave"],
                    "halfDayUnpaidLeave": staff_counts["half_day_unpaid_leave"],
                    "notMarked": max(0, total_active_staff - marked_staff),
                },
                "classProgress": class_progress,
                "recentAuditLogs": recent_logs,
                "archivedCounts": {
                    "classes": arch_classes,
                    "staff": arch_staff,
                    "students": arch_students,
                },
            }
        )


@attendance_bp.route("/dashboard/teacher", methods=["GET"])
@authenticate_session
def teacher_dashboard() -> Any:
    sess = g.session
    today = today_kolkata()
    cur_year, cur_month = map(int, today.split("-")[:2])

    with get_conn() as conn:
        active_ay = get_active_academic_year(conn)
        student_cal = check_calendar_day(conn, today, "student")
        staff_cal = check_calendar_day(conn, today, "staff")
        settings = get_school_settings(conn)
        policy = policy_from_settings(settings)

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT ta.*, c.name AS class_name
                FROM public.teacher_assignments ta
                JOIN public.classes c ON c.id = ta.class_id
                WHERE ta.teacher_id = %s
                  AND ta.is_active = TRUE
                  AND c.status = 'active'
                  AND ta.effective_from <= %s::date
                  AND (ta.effective_to IS NULL OR ta.effective_to >= %s::date)
                ORDER BY c.display_order ASC, c.name ASC
                """,
                (sess["userId"], today, today),
            )
            asg_rows = cur.fetchall()

            assigned_classes = []
            if active_ay and asg_rows:
                class_ids = list({a["class_id"] for a in asg_rows})

                cur.execute(
                    """
                    SELECT se.class_id, se.section_name, COUNT(*) AS cnt
                    FROM public.student_enrollments se
                    JOIN public.students st ON st.id = se.student_id
                    WHERE se.academic_year_id = %s
                      AND se.class_id = ANY(%s)
                      AND se.status = 'active'
                      AND st.lifecycle_status = 'active'
                    GROUP BY se.class_id, se.section_name
                    """,
                    (active_ay["id"], class_ids),
                )
                enr_by_cls_sec: dict[tuple[str, str], int] = {}
                enr_by_cls_all: dict[str, int] = {}
                for r in cur.fetchall():
                    cid = r["class_id"]
                    sec_val = r.get("section_name") or ""
                    cnt = int(r["cnt"])
                    enr_by_cls_sec[(cid, sec_val)] = enr_by_cls_sec.get((cid, sec_val), 0) + cnt
                    enr_by_cls_all[cid] = enr_by_cls_all.get(cid, 0) + cnt

                cur.execute(
                    """
                    SELECT class_id, section_name, status, COUNT(*) AS cnt
                    FROM public.student_attendance
                    WHERE academic_year_id = %s
                      AND class_id = ANY(%s)
                      AND attendance_date = %s::date
                    GROUP BY class_id, section_name, status
                    """,
                    (active_ay["id"], class_ids, today),
                )
                att_by_cls_sec: dict[tuple[str, str], dict[str, int]] = {}
                att_by_cls_all: dict[str, dict[str, int]] = {}
                for r in cur.fetchall():
                    cid = r["class_id"]
                    sec_val = r.get("section_name") or ""
                    st_val = r["status"]
                    cnt = int(r["cnt"])
                    if st_val in ("present", "absent", "leave"):
                        bucket_sec = att_by_cls_sec.setdefault(
                            (cid, sec_val), {"present": 0, "absent": 0, "leave": 0}
                        )
                        bucket_sec[st_val] += cnt
                        bucket_all = att_by_cls_all.setdefault(
                            cid, {"present": 0, "absent": 0, "leave": 0}
                        )
                        bucket_all[st_val] += cnt

                cur.execute(
                    """
                    SELECT class_id, section_name
                    FROM public.attendance_locks
                    WHERE scope = 'student'
                      AND COALESCE(academic_year_id, '') = %s
                      AND class_id = ANY(%s)
                      AND lock_date = %s::date
                      AND is_locked = TRUE
                    """,
                    (active_ay["id"], class_ids, today),
                )
                locked_keys = {
                    (r["class_id"], r.get("section_name") or "") for r in cur.fetchall()
                }

                for a in asg_rows:
                    cid = a["class_id"]
                    sec = a.get("section_name") or ""
                    if sec:
                        stu_total = enr_by_cls_sec.get((cid, sec), 0)
                        counts = att_by_cls_sec.get(
                            (cid, sec), {"present": 0, "absent": 0, "leave": 0}
                        )
                    else:
                        stu_total = enr_by_cls_all.get(cid, 0)
                        counts = att_by_cls_all.get(
                            cid, {"present": 0, "absent": 0, "leave": 0}
                        )

                    assigned_classes.append(
                        {
                            "assignmentId": a["id"],
                            "classId": cid,
                            "className": a["class_name"],
                            "sectionName": sec,
                            "effectiveFrom": to_date_str(a["effective_from"]),
                            "effectiveTo": (
                                to_date_str(a["effective_to"])
                                if a.get("effective_to")
                                else None
                            ),
                            "totalStudents": stu_total,
                            "presentCount": counts["present"],
                            "absentCount": counts["absent"],
                            "leaveCount": counts["leave"],
                            "markedCount": sum(counts.values()),
                            "isLocked": (cid, sec) in locked_keys,
                        }
                    )

            cur.execute(
                """
                SELECT attendance_date, status
                FROM public.staff_attendance
                WHERE staff_id = %s
                  AND attendance_date >= %s::date
                  AND attendance_date <= %s::date
                """,
                (
                    sess["userId"],
                    f"{cur_year:04d}-{cur_month:02d}-01",
                    get_dates_in_month(cur_year, cur_month)[-1],
                ),
            )
            my_month_rows = {
                to_date_str(r["attendance_date"]): r["status"] for r in cur.fetchall()
            }

        my_att_today = my_month_rows.get(today, "not_marked")
        working_days = 0
        payable_days = 0.0
        for d in get_dates_in_month(cur_year, cur_month):
            if d > today:
                continue
            cal = check_calendar_day(conn, d, "staff")
            if cal["isWorkingDay"]:
                working_days += 1
            st_status = my_month_rows.get(d, "not_marked")
            if st_status != "not_marked":
                payable_days += compute_payable_contribution(st_status, policy)

        return jsonify(
            {
                "success": True,
                "today": today,
                "activeAcademicYear": serialize_academic_year(active_ay),
                "calendar": {"student": student_cal, "staff": staff_cal},
                "assignedClasses": assigned_classes,
                "myAttendanceToday": my_att_today,
                "myMonthlySummary": {
                    "workingDays": working_days,
                    "payableDays": round(payable_days, 2),
                },
            }
        )


# ==================== STUDENT ATTENDANCE ====================


@attendance_bp.route("/attendance/student", methods=["GET"])
@authenticate_session
def get_student_attendance() -> Any:
    sess = g.session
    today = today_kolkata()
    class_id = (request.args.get("classId") or "").strip()
    section_name = (request.args.get("sectionName") or "").strip()
    date_str = (request.args.get("date") or today).strip()
    ay_id = (request.args.get("academicYearId") or "").strip()

    if not class_id or not is_valid_date_str(date_str):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "classId and valid YYYY-MM-DD date are required.",
                }
            ),
            400,
        )

    with get_conn() as conn:
        if not ay_id:
            active_ay = get_active_academic_year(conn)
            ay_id = active_ay["id"] if active_ay else ""
        if not ay_id:
            return jsonify({"success": False, "error": "Academic year not found."}), 404

        if sess["role"] == "staff":
            if not is_teacher_assigned_on_date(
                conn, sess["userId"], class_id, section_name, date_str
            ):
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Forbidden: You are not assigned to this class/section for the selected date.",
                        }
                    ),
                    403,
                )

        cal = check_calendar_day(conn, date_str, "student")
        lock = get_attendance_lock(
            conn,
            scope="student",
            lock_date=date_str,
            academic_year_id=ay_id,
            class_id=class_id,
            section_name=section_name,
        )
        settings = get_school_settings(conn)
        policy = policy_from_settings(settings)

        is_future = date_str > today
        is_locked = bool(lock and lock["is_locked"])
        with conn.cursor() as cur:
            cur.execute("SELECT status FROM public.academic_years WHERE id = %s LIMIT 1", (ay_id,))
            ay_row = cur.fetchone()
            is_ay_closed = bool(ay_row and ay_row["status"] == "closed")

            sql = """
                SELECT
                    se.id AS enrollment_id,
                    se.student_id,
                    se.section_name,
                    se.roll_no,
                    st.full_name,
                    st.admission_no,
                    sa.status AS att_status,
                    sa.note AS att_note,
                    sa.marked_at
                FROM public.student_enrollments se
                JOIN public.students st ON st.id = se.student_id
                LEFT JOIN public.student_attendance sa
                    ON sa.enrollment_id = se.id AND sa.attendance_date = %s::date
                WHERE se.academic_year_id = %s
                  AND se.class_id = %s
                  AND se.status = 'active'
                  AND st.lifecycle_status = 'active'
            """
            params: list[Any] = [date_str, ay_id, class_id]
            if section_name:
                sql += " AND se.section_name = %s"
                params.append(section_name)
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()

            locked_by_name = (lock.get("locked_by_name") or "") if lock else ""
            if lock and lock.get("locked_by") and not locked_by_name:
                cur.execute(
                    "SELECT full_name FROM public.users WHERE id = %s LIMIT 1",
                    (lock["locked_by"],),
                )
                lu = cur.fetchone()
                locked_by_name = lu["full_name"] if lu else ""

        rows.sort(key=lambda r: (r.get("section_name") or "", roll_sort_key(r["roll_no"]), r["full_name"]))
        roster = [
            {
                "studentId": r["student_id"],
                "enrollmentId": r["enrollment_id"],
                "admissionNo": r.get("admission_no") or "",
                "studentName": r["full_name"],
                "fullName": r["full_name"],
                "sectionName": r.get("section_name") or "",
                "rollNo": r["roll_no"],
                "status": r.get("att_status") or "not_marked",
                "note": r.get("att_note") or "",
                "markedAt": to_iso(r.get("marked_at")),
            }
            for r in rows
        ]

        teacher_date_allowed = True
        if sess["role"] == "staff" and not policy["allowTeacherEditSameDay"] and date_str != today:
            teacher_date_allowed = False

        can_edit = (
            not is_future
            and bool(cal["isWorkingDay"])
            and not is_locked
            and not is_ay_closed
            and teacher_date_allowed
        )

        lock_payload = _serialize_lock(lock) if lock else {"isLocked": False}
        if locked_by_name and isinstance(lock_payload, dict):
            lock_payload["lockedByName"] = locked_by_name

        return jsonify(
            {
                "success": True,
                "date": date_str,
                "academicYearId": ay_id,
                "classId": class_id,
                "sectionName": section_name,
                "isFutureDate": is_future,
                "calendar": cal,
                "lock": lock_payload,
                "canEdit": can_edit,
                "roster": roster,
            }
        )


@attendance_bp.route("/attendance/student", methods=["POST"])
@authenticate_session
def save_student_attendance() -> Any:
    sess = g.session
    today = today_kolkata()
    body = request.get_json(silent=True) or {}
    ay_id = str(body.get("academicYearId") or "").strip()
    class_id = str(body.get("classId") or "").strip()
    section_name = str(body.get("sectionName") or "").strip()
    date_str = str(body.get("date") or "").strip()
    records = body.get("records") or []

    if not class_id or not is_valid_date_str(date_str) or not isinstance(records, list):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "classId, valid date, and records array are required.",
                }
            ),
            400,
        )
    if date_str > today:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Future date attendance cannot be marked.",
                }
            ),
            400,
        )

    with get_conn() as conn:
        if not ay_id:
            active_ay = get_active_academic_year(conn)
            ay_id = active_ay["id"] if active_ay else ""
        if not ay_id:
            return jsonify({"success": False, "error": "Academic year not found."}), 404

        if sess["role"] == "staff" and not is_teacher_assigned_on_date(
            conn, sess["userId"], class_id, section_name, date_str
        ):
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Forbidden: You are not assigned to this class/section.",
                    }
                ),
                403,
            )

        cal = check_calendar_day(conn, date_str, "student")
        if not cal["isWorkingDay"]:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": f"Attendance disabled on non-working day: {cal['reason']}",
                    }
                ),
                409,
            )

        settings = get_school_settings(conn)
        policy = policy_from_settings(settings)
        if sess["role"] == "staff" and not policy["allowTeacherEditSameDay"] and date_str != today:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Policy prevents Teachers from modifying past dates.",
                    }
                ),
                403,
            )

        lock = get_attendance_lock(
            conn,
            scope="student",
            lock_date=date_str,
            academic_year_id=ay_id,
            class_id=class_id,
            section_name=section_name,
        )
        if lock and lock["is_locked"]:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Attendance is locked for this class and date.",
                    }
                ),
                409,
            )

        present_cnt = 0
        absent_cnt = 0
        leave_cnt = 0
        not_marked_cnt = 0

        with conn.cursor() as cur:
            cur.execute("SELECT status FROM public.academic_years WHERE id = %s LIMIT 1", (ay_id,))
            ay_row = cur.fetchone()
            if ay_row and ay_row["status"] == "closed":
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Closed academic year records cannot be modified.",
                        }
                    ),
                    409,
                )

            cur.execute(
                """
                SELECT se.id, se.student_id, se.section_name
                FROM public.student_enrollments se
                WHERE se.academic_year_id = %s AND se.class_id = %s
                """,
                (ay_id, class_id),
            )
            enr_map = {r["id"]: r for r in cur.fetchall()}

            normalized_by_enr: dict[str, tuple[str, str, str, str]] = {}
            for rec in records:
                enr_id = str(rec.get("enrollmentId") or "").strip()
                student_id = str(rec.get("studentId") or "").strip()
                status = str(rec.get("status") or "not_marked").strip()
                note = str(rec.get("note") or "").strip()[:300]

                enr = enr_map.get(enr_id)
                if not enr or enr["student_id"] != student_id:
                    continue

                if status != "not_marked" and status not in ("present", "absent", "leave"):
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": f"Invalid student attendance status: {status}",
                            }
                        ),
                        400,
                    )

                normalized_by_enr[enr_id] = (
                    student_id,
                    enr.get("section_name") or "",
                    status,
                    note,
                )

            delete_enr_ids: list[str] = []
            upsert_ids: list[str] = []
            upsert_student_ids: list[str] = []
            upsert_enr_ids: list[str] = []
            upsert_sections: list[str] = []
            upsert_statuses: list[str] = []
            upsert_notes: list[str] = []

            for enr_id, (student_id, sec_name, status, note) in normalized_by_enr.items():
                if status == "not_marked":
                    delete_enr_ids.append(enr_id)
                    not_marked_cnt += 1
                    continue
                upsert_ids.append(generate_id("sat"))
                upsert_student_ids.append(student_id)
                upsert_enr_ids.append(enr_id)
                upsert_sections.append(sec_name)
                upsert_statuses.append(status)
                upsert_notes.append(note)
                if status == "present":
                    present_cnt += 1
                elif status == "absent":
                    absent_cnt += 1
                else:
                    leave_cnt += 1

            if delete_enr_ids:
                cur.execute(
                    """
                    DELETE FROM public.student_attendance
                    WHERE attendance_date = %s::date AND enrollment_id = ANY(%s)
                    """,
                    (date_str, delete_enr_ids),
                )

            if upsert_enr_ids:
                cur.execute(
                    """
                    INSERT INTO public.student_attendance (
                        id, student_id, enrollment_id, academic_year_id, class_id,
                        section_name, attendance_date, status, note, marked_by,
                        marked_at, updated_at
                    )
                    SELECT
                        u.id, u.student_id, u.enrollment_id, %s, %s,
                        u.section_name, %s::date, u.status, u.note, %s,
                        NOW(), NOW()
                    FROM unnest(
                        %s::text[], %s::text[], %s::text[], %s::text[], %s::text[], %s::text[]
                    ) AS u(id, student_id, enrollment_id, section_name, status, note)
                    ON CONFLICT (enrollment_id, attendance_date) DO UPDATE SET
                        status = EXCLUDED.status,
                        note = EXCLUDED.note,
                        marked_by = EXCLUDED.marked_by,
                        updated_at = NOW()
                    """,
                    (
                        ay_id,
                        class_id,
                        date_str,
                        sess["userId"],
                        upsert_ids,
                        upsert_student_ids,
                        upsert_enr_ids,
                        upsert_sections,
                        upsert_statuses,
                        upsert_notes,
                    ),
                )

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STUDENT_ATTENDANCE_SAVED",
            target_type="student_attendance",
            target_id=f"{class_id}:{date_str}",
            details=(
                f"Saved student attendance for {date_str}: "
                f"P={present_cnt}, A={absent_cnt}, L={leave_cnt}, NM={not_marked_cnt}."
            ),
            ip_address=get_client_ip(request),
        )
        return jsonify(
            {
                "success": True,
                "message": "Student attendance saved.",
                "summary": {
                    "presentCount": present_cnt,
                    "absentCount": absent_cnt,
                    "leaveCount": leave_cnt,
                    "notMarkedCount": not_marked_cnt,
                },
            }
        )


@attendance_bp.route("/attendance/student/history", methods=["GET"])
@authenticate_session
def student_attendance_history() -> Any:
    sess = g.session
    ay_id = (request.args.get("academicYearId") or "").strip()
    class_id = (request.args.get("classId") or "").strip()

    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT
                    sa.academic_year_id,
                    ay.name AS academic_year_name,
                    sa.class_id,
                    c.name AS class_name,
                    sa.section_name,
                    sa.attendance_date,
                    SUM(CASE WHEN sa.status = 'present' THEN 1 ELSE 0 END) AS present_count,
                    SUM(CASE WHEN sa.status = 'absent' THEN 1 ELSE 0 END) AS absent_count,
                    SUM(CASE WHEN sa.status = 'leave' THEN 1 ELSE 0 END) AS leave_count,
                    COUNT(*) AS marked_count
                FROM public.student_attendance sa
                JOIN public.academic_years ay ON ay.id = sa.academic_year_id
                JOIN public.classes c ON c.id = sa.class_id
                WHERE 1=1
            """
            params: list[Any] = []
            if ay_id and ay_id != "all":
                sql += " AND sa.academic_year_id = %s"
                params.append(ay_id)
            if class_id and class_id != "all":
                sql += " AND sa.class_id = %s"
                params.append(class_id)
            if sess["role"] == "staff":
                sql += """
                    AND EXISTS (
                        SELECT 1 FROM public.teacher_assignments ta
                        WHERE ta.teacher_id = %s
                          AND ta.class_id = sa.class_id
                          AND ta.is_active = TRUE
                          AND (ta.section_name = '' OR ta.section_name = sa.section_name)
                    )
                """
                params.append(sess["userId"])

            sql += """
                GROUP BY sa.academic_year_id, ay.name, sa.class_id, c.name, sa.section_name, sa.attendance_date
                ORDER BY sa.attendance_date DESC, c.name ASC
                LIMIT 120
            """
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()

            cur.execute(
                """
                SELECT scope, academic_year_id, class_id, section_name, lock_date, is_locked
                FROM public.attendance_locks
                WHERE scope = 'student' AND is_locked = TRUE
                """
            )
            lock_keys = {
                (
                    r.get("academic_year_id") or "",
                    r.get("class_id") or "",
                    r.get("section_name") or "",
                    to_date_str(r["lock_date"]),
                )
                for r in cur.fetchall()
            }

        history = [
            {
                "academicYearId": r["academic_year_id"],
                "academicYearName": r["academic_year_name"],
                "classId": r["class_id"],
                "className": r["class_name"],
                "sectionName": r.get("section_name") or "",
                "date": to_date_str(r["attendance_date"]),
                "presentCount": int(r["present_count"] or 0),
                "absentCount": int(r["absent_count"] or 0),
                "leaveCount": int(r["leave_count"] or 0),
                "markedCount": int(r["marked_count"] or 0),
                "isLocked": (
                    r["academic_year_id"],
                    r["class_id"],
                    r.get("section_name") or "",
                    to_date_str(r["attendance_date"]),
                )
                in lock_keys,
            }
            for r in rows
        ]
        return jsonify({"success": True, "history": history})


# ==================== ATTENDANCE LOCKS ====================


@attendance_bp.route("/attendance/locks", methods=["GET"])
@authenticate_session
@require_principal
def list_locks() -> Any:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT l.*, c.name AS class_name, u.full_name AS locked_by_name
                FROM public.attendance_locks l
                LEFT JOIN public.classes c ON c.id = l.class_id
                LEFT JOIN public.users u ON u.id = l.locked_by
                ORDER BY l.lock_date DESC, l.scope ASC
                LIMIT 120
                """
            )
            rows = cur.fetchall()
        return jsonify(
            {
                "success": True,
                "locks": [_serialize_lock(r) for r in rows],
            }
        )


@attendance_bp.route("/attendance/locks/lock", methods=["POST"])
@authenticate_session
@require_principal
def lock_attendance() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    scope = str(body.get("scope") or "").strip()
    date_str = str(body.get("date") or "").strip()
    ay_id = str(body.get("academicYearId") or "").strip() or None
    class_id = str(body.get("classId") or "").strip() or None
    section_name = str(body.get("sectionName") or "").strip()

    if scope not in ("student", "staff") or not is_valid_date_str(date_str):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Valid scope (student/staff) and YYYY-MM-DD date are required.",
                }
            ),
            400,
        )
    if scope == "student" and (not ay_id or not class_id):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "academicYearId and classId are required for student lock.",
                }
            ),
            400,
        )
    if scope == "staff":
        ay_id = None
        class_id = None
        section_name = ""

    with get_conn() as conn:
        existing = get_attendance_lock(
            conn,
            scope=scope,
            lock_date=date_str,
            academic_year_id=ay_id,
            class_id=class_id,
            section_name=section_name,
        )
        with conn.cursor() as cur:
            if existing:
                cur.execute(
                    """
                    UPDATE public.attendance_locks
                    SET is_locked = TRUE, locked_by = %s, locked_at = NOW()
                    WHERE id = %s
                    RETURNING *
                    """,
                    (sess["userId"], existing["id"]),
                )
            else:
                lock_id = generate_id("lck")
                cur.execute(
                    """
                    INSERT INTO public.attendance_locks (
                        id, scope, academic_year_id, class_id, section_name,
                        lock_date, is_locked, locked_by, locked_at
                    ) VALUES (
                        %s, %s, %s, %s, %s, %s::date, TRUE, %s, NOW()
                    )
                    RETURNING *
                    """,
                    (
                        lock_id,
                        scope,
                        ay_id,
                        class_id,
                        section_name,
                        date_str,
                        sess["userId"],
                    ),
                )
            row = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="ATTENDANCE_LOCKED",
            target_type="attendance_lock",
            target_id=row["id"],
            details=f"Locked {scope} attendance for {date_str}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "lock": _serialize_lock(row)})


@attendance_bp.route("/attendance/locks/unlock", methods=["POST"])
@authenticate_session
@require_principal
def unlock_attendance() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    scope = str(body.get("scope") or "").strip()
    date_str = str(body.get("date") or "").strip()
    reason = str(body.get("reason") or "").strip()
    ay_id = str(body.get("academicYearId") or "").strip() or None
    class_id = str(body.get("classId") or "").strip() or None
    section_name = str(body.get("sectionName") or "").strip()

    if len(reason) < 5:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "An explicit unlock reason (minimum 5 characters) is required.",
                }
            ),
            400,
        )
    if scope not in ("student", "staff") or not is_valid_date_str(date_str):
        return jsonify({"success": False, "error": "Invalid scope or date."}), 400
    if scope == "staff":
        ay_id = None
        class_id = None
        section_name = ""

    with get_conn() as conn:
        existing = get_attendance_lock(
            conn,
            scope=scope,
            lock_date=date_str,
            academic_year_id=ay_id,
            class_id=class_id,
            section_name=section_name,
        )
        if not existing:
            return jsonify({"success": False, "error": "Lock record not found."}), 404

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.attendance_locks
                SET is_locked = FALSE, unlocked_by = %s, unlocked_at = NOW(), unlock_reason = %s
                WHERE id = %s
                RETURNING *
                """,
                (sess["userId"], reason, existing["id"]),
            )
            row = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="ATTENDANCE_UNLOCKED",
            target_type="attendance_lock",
            target_id=row["id"],
            details=f"Unlocked {scope} attendance for {date_str}. Reason: {reason}",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "lock": _serialize_lock(row)})


# ==================== STAFF ATTENDANCE & TEACHER SELF SUMMARY ====================


@attendance_bp.route("/attendance/staff", methods=["GET"])
@authenticate_session
@require_principal
def get_staff_attendance() -> Any:
    today = today_kolkata()
    date_str = (request.args.get("date") or today).strip()
    if not is_valid_date_str(date_str):
        return jsonify({"success": False, "error": "Valid YYYY-MM-DD date is required."}), 400

    with get_conn() as conn:
        cal = check_calendar_day(conn, date_str, "staff")
        lock = get_attendance_lock(conn, scope="staff", lock_date=date_str)
        is_future = date_str > today
        is_locked = bool(lock and lock["is_locked"])

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    u.id AS staff_id,
                    u.uid,
                    u.full_name,
                    u.designation,
                    sa.status AS att_status,
                    sa.remarks
                FROM public.users u
                LEFT JOIN public.staff_attendance sa
                    ON sa.staff_id = u.id AND sa.attendance_date = %s::date
                WHERE u.role = 'staff' AND u.status = 'active'
                ORDER BY u.full_name ASC
                """,
                (date_str,),
            )
            rows = cur.fetchall()

        roster = [
            {
                "staffId": r["staff_id"],
                "uid": r["uid"],
                "fullName": r["full_name"],
                "designation": r.get("designation") or "Teacher",
                "status": r.get("att_status") or "not_marked",
                "remarks": r.get("remarks") or "",
            }
            for r in rows
        ]
        return jsonify(
            {
                "success": True,
                "date": date_str,
                "isFutureDate": is_future,
                "calendar": cal,
                "lock": _serialize_lock(lock) if lock else {"isLocked": False},
                "canEdit": not is_future and bool(cal["isWorkingDay"]) and not is_locked,
                "roster": roster,
            }
        )


@attendance_bp.route("/attendance/staff", methods=["POST"])
@authenticate_session
@require_principal
def save_staff_attendance() -> Any:
    sess = g.session
    today = today_kolkata()
    body = request.get_json(silent=True) or {}
    date_str = str(body.get("date") or "").strip()
    records = body.get("records") or []

    if not is_valid_date_str(date_str) or not isinstance(records, list):
        return (
            jsonify(
                {"success": False, "error": "Valid date and records array are required."}
            ),
            400,
        )
    if date_str > today:
        return (
            jsonify({"success": False, "error": "Future staff attendance cannot be marked."}),
            400,
        )

    valid_staff_statuses = {
        "present",
        "absent",
        "paid_leave",
        "unpaid_leave",
        "half_day_present",
        "half_day_paid_leave",
        "half_day_unpaid_leave",
    }

    with get_conn() as conn:
        cal = check_calendar_day(conn, date_str, "staff")
        if not cal["isWorkingDay"]:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": f"Staff attendance disabled on non-working day: {cal['reason']}",
                    }
                ),
                409,
            )

        lock = get_attendance_lock(conn, scope="staff", lock_date=date_str)
        if lock and lock["is_locked"]:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Staff attendance is locked for this date.",
                    }
                ),
                409,
            )

        saved_count = 0
        normalized_by_staff: dict[str, tuple[str, str]] = {}
        for rec in records:
            staff_id = str(rec.get("staffId") or "").strip()
            status = str(rec.get("status") or "not_marked").strip()
            remarks = str(rec.get("remarks") or "").strip()[:300]
            if not staff_id:
                continue
            if status != "not_marked" and status not in valid_staff_statuses:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f"Invalid staff attendance status: {status}",
                        }
                    ),
                    400,
                )
            normalized_by_staff[staff_id] = (status, remarks)

        delete_staff_ids: list[str] = []
        upsert_ids: list[str] = []
        upsert_staff_ids: list[str] = []
        upsert_statuses: list[str] = []
        upsert_remarks: list[str] = []

        for staff_id, (status, remarks) in normalized_by_staff.items():
            if status == "not_marked":
                delete_staff_ids.append(staff_id)
                continue
            upsert_ids.append(generate_id("stfa"))
            upsert_staff_ids.append(staff_id)
            upsert_statuses.append(status)
            upsert_remarks.append(remarks)
            saved_count += 1

        with conn.cursor() as cur:
            if delete_staff_ids:
                cur.execute(
                    """
                    DELETE FROM public.staff_attendance
                    WHERE attendance_date = %s::date AND staff_id = ANY(%s)
                    """,
                    (date_str, delete_staff_ids),
                )

            if upsert_staff_ids:
                cur.execute(
                    """
                    INSERT INTO public.staff_attendance (
                        id, staff_id, attendance_date, status, remarks, marked_by,
                        marked_at, updated_at
                    )
                    SELECT
                        u.id, u.staff_id, %s::date, u.status, u.remarks, %s,
                        NOW(), NOW()
                    FROM unnest(
                        %s::text[], %s::text[], %s::text[], %s::text[]
                    ) AS u(id, staff_id, status, remarks)
                    ON CONFLICT (staff_id, attendance_date) DO UPDATE SET
                        status = EXCLUDED.status,
                        remarks = EXCLUDED.remarks,
                        marked_by = EXCLUDED.marked_by,
                        updated_at = NOW()
                    """,
                    (
                        date_str,
                        sess["userId"],
                        upsert_ids,
                        upsert_staff_ids,
                        upsert_statuses,
                        upsert_remarks,
                    ),
                )

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STAFF_ATTENDANCE_SAVED",
            target_type="staff_attendance",
            target_id=date_str,
            details=f"Saved staff attendance for {date_str} ({saved_count} marked records).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": "Staff attendance saved."})


@attendance_bp.route("/teacher/my-attendance", methods=["GET"])
@authenticate_session
def teacher_my_attendance() -> Any:
    sess = g.session
    today = today_kolkata()
    cur_y, cur_m = map(int, today.split("-")[:2])
    try:
        year = int(request.args.get("year") or cur_y)
        month = int(request.args.get("month") or cur_m)
    except ValueError:
        return jsonify({"success": False, "error": "Invalid year or month."}), 400
    if month < 1 or month > 12:
        return jsonify({"success": False, "error": "Month must be 1..12."}), 400

    dates = get_dates_in_month(year, month)
    with get_conn() as conn:
        settings = get_school_settings(conn)
        policy = policy_from_settings(settings)

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT attendance_date, status, remarks
                FROM public.staff_attendance
                WHERE staff_id = %s
                  AND attendance_date >= %s::date
                  AND attendance_date <= %s::date
                """,
                (sess["userId"], dates[0], dates[-1]),
            )
            att_map = {
                to_date_str(r["attendance_date"]): r for r in cur.fetchall()
            }

        summary = {
            "workingDays": 0,
            "presentDays": 0,
            "absentDays": 0,
            "paidLeaveDays": 0,
            "unpaidLeaveDays": 0,
            "halfDayPresentDays": 0,
            "halfDayPaidLeaveDays": 0,
            "halfDayUnpaidLeaveDays": 0,
            "notMarkedDays": 0,
            "payableDays": 0.0,
        }
        days = []

        for d in dates:
            cal = check_calendar_day(conn, d, "staff")
            rec = att_map.get(d)
            if d > today:
                status = "future" if cal["isWorkingDay"] else "holiday"
                remarks = ""
            elif not cal["isWorkingDay"]:
                status = rec["status"] if rec else "holiday"
                remarks = (rec.get("remarks") or "") if rec else ""
            else:
                summary["workingDays"] += 1
                status = rec["status"] if rec else "not_marked"
                remarks = (rec.get("remarks") or "") if rec else ""

                if status == "present":
                    summary["presentDays"] += 1
                elif status == "absent":
                    summary["absentDays"] += 1
                elif status == "paid_leave":
                    summary["paidLeaveDays"] += 1
                elif status == "unpaid_leave":
                    summary["unpaidLeaveDays"] += 1
                elif status == "half_day_present":
                    summary["halfDayPresentDays"] += 1
                elif status == "half_day_paid_leave":
                    summary["halfDayPaidLeaveDays"] += 1
                elif status == "half_day_unpaid_leave":
                    summary["halfDayUnpaidLeaveDays"] += 1
                else:
                    summary["notMarkedDays"] += 1

            if rec and rec["status"] != "not_marked":
                summary["payableDays"] += compute_payable_contribution(rec["status"], policy)

            days.append(
                {
                    "date": d,
                    "isWorkingDay": bool(cal["isWorkingDay"]),
                    "calendarReason": cal["reason"],
                    "status": status,
                    "remarks": remarks,
                }
            )

        summary["payableDays"] = round(summary["payableDays"], 2)
        policy_note = (
            f"Payable-day weights: Paid Leave = {policy['paidLeaveWeight']}, "
            f"Unpaid Leave = {policy['unpaidLeaveWeight']}, "
            f"Half-Day Present = {policy['halfDayPresentWeight']}. "
            "Attendance policy weights only (not salary payroll)."
        )
        return jsonify(
            {
                "success": True,
                "year": year,
                "month": month,
                "summary": summary,
                "days": days,
                "policyNote": policy_note,
            }
        )
