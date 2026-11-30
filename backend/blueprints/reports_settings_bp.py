import datetime as dt
import re
from typing import Any

from flask import Blueprint, Response, g, jsonify, request

from ..auth_middleware import authenticate_session, require_principal
from ..db import get_conn
from .management_bp import _require_recent_reauth
from ..domain import (
    check_calendar_day,
    compute_payable_contribution,
    get_school_settings,
    policy_from_settings,
    serialize_school,
    write_audit_log,
)
from ..excel_service import build_register_workbook
from ..utils import (
    enumerate_dates_between,
    generate_id,
    get_client_ip,
    get_dates_in_month,
    is_valid_date_str,
    roll_sort_key,
    to_date_str,
    to_iso,
    today_kolkata,
)

reports_settings_bp = Blueprint("reports_settings", __name__)

STUDENT_CODES = {
    "present": "P",
    "absent": "A",
    "leave": "L",
    "not_marked": "NM",
}

STAFF_CODES = {
    "present": "P",
    "absent": "A",
    "paid_leave": "PL",
    "unpaid_leave": "UL",
    "half_day_present": "HDP",
    "half_day_paid_leave": "HDPL",
    "half_day_unpaid_leave": "HDUL",
    "not_marked": "NM",
}


def _safe_filename(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("_") or "AcadAura_Report.xlsx"


def _build_student_report(conn: Any, args: dict[str, Any]) -> tuple[dict[str, Any], int]:
    today = today_kolkata()
    cur_y, cur_m = map(int, today.split("-")[:2])
    ay_id = str(args.get("academicYearId") or "").strip()
    mode = str(args.get("mode") or "monthly").strip()
    class_id = str(args.get("classId") or "").strip()
    section_name = str(args.get("sectionName") or "all").strip()
    date_str = str(args.get("date") or today).strip()

    try:
        year = int(args.get("year") or cur_y)
        month = int(args.get("month") or cur_m)
    except ValueError:
        return {"success": False, "error": "Invalid year or month."}, 400

    if not ay_id or not class_id:
        return (
            {"success": False, "error": "academicYearId and classId are required."},
            400,
        )
    if mode not in ("daily", "monthly", "annual"):
        return {"success": False, "error": "mode must be daily, monthly, or annual."}, 400

    with conn.cursor() as cur:
        cur.execute("SELECT * FROM public.academic_years WHERE id = %s LIMIT 1", (ay_id,))
        ay_row = cur.fetchone()
        if not ay_row:
            return {"success": False, "error": "Academic year not found."}, 404

        cur.execute("SELECT * FROM public.classes WHERE id = %s LIMIT 1", (class_id,))
        cls_row = cur.fetchone()
        if not cls_row:
            return {"success": False, "error": "Class not found."}, 404

        if mode == "daily":
            if not is_valid_date_str(date_str):
                return {"success": False, "error": "Valid date is required."}, 400
            dates = [date_str]
        elif mode == "monthly":
            if month < 1 or month > 12:
                return {"success": False, "error": "Month must be 1..12."}, 400
            dates = get_dates_in_month(year, month)
        else:
            ay_start = to_date_str(ay_row["start_date"])
            ay_end = min(today, to_date_str(ay_row["end_date"]))
            dates = (
                enumerate_dates_between(ay_start, ay_end, limit=400)
                if ay_start <= ay_end
                else []
            )

        enr_sql = """
            SELECT
                se.id AS enrollment_id,
                se.student_id,
                se.roll_no,
                se.section_name,
                st.full_name AS student_name,
                st.admission_no
            FROM public.student_enrollments se
            JOIN public.students st ON st.id = se.student_id
            WHERE se.academic_year_id = %s
              AND se.class_id = %s
              AND st.lifecycle_status <> 'archived'
        """
        enr_params: list[Any] = [ay_id, class_id]
        if section_name and section_name != "all":
            enr_sql += " AND se.section_name = %s"
            enr_params.append(section_name)
        cur.execute(enr_sql, tuple(enr_params))
        enrollments = cur.fetchall()
        enrollments.sort(
            key=lambda r: (
                r.get("section_name") or "",
                roll_sort_key(r["roll_no"]),
                r["student_name"],
            )
        )

        att_map: dict[tuple[str, str], dict[str, Any]] = {}
        if enrollments and dates:
            enr_ids = [e["enrollment_id"] for e in enrollments]
            cur.execute(
                """
                SELECT enrollment_id, attendance_date, status, note
                FROM public.student_attendance
                WHERE academic_year_id = %s
                  AND class_id = %s
                  AND attendance_date >= %s::date
                  AND attendance_date <= %s::date
                  AND enrollment_id = ANY(%s)
                """,
                (ay_id, class_id, dates[0], dates[-1], enr_ids),
            )
            for ar in cur.fetchall():
                att_map[(ar["enrollment_id"], to_date_str(ar["attendance_date"]))] = ar

    applicable_dates: list[str] = []
    cal_by_date: dict[str, dict[str, Any]] = {}
    for d in dates:
        cal = check_calendar_day(conn, d, "student")
        cal_by_date[d] = cal
        if d <= today and cal["isWorkingDay"]:
            applicable_dates.append(d)

    working_days_count = len(applicable_dates)
    rows = []
    for e in enrollments:
        p_cnt = 0
        a_cnt = 0
        l_cnt = 0
        nm_cnt = 0
        day_codes: dict[str, str] = {}
        daily_note = ""

        for d in dates:
            rec = att_map.get((e["enrollment_id"], d))
            cal = cal_by_date[d]
            if d > today:
                day_codes[d] = "-"
            elif not cal["isWorkingDay"]:
                day_codes[d] = "H"
            else:
                st_val = rec["status"] if rec else "not_marked"
                day_codes[d] = STUDENT_CODES.get(st_val, "NM")
                if st_val == "present":
                    p_cnt += 1
                elif st_val == "absent":
                    a_cnt += 1
                elif st_val == "leave":
                    l_cnt += 1
                else:
                    nm_cnt += 1
            if mode == "daily" and rec:
                daily_note = rec.get("note") or ""

        pct = round((p_cnt / working_days_count) * 100.0, 1) if working_days_count else 0.0
        rows.append(
            {
                "studentId": e["student_id"],
                "enrollmentId": e["enrollment_id"],
                "admissionNo": e.get("admission_no") or "",
                "rollNo": e["roll_no"],
                "studentName": e["student_name"],
                "sectionName": e.get("section_name") or "",
                "presentDays": p_cnt,
                "absentDays": a_cnt,
                "leaveDays": l_cnt,
                "notMarkedDays": nm_cnt,
                "workingDays": working_days_count,
                "attendancePercentage": pct,
                "dayCodes": day_codes,
                "note": daily_note,
            }
        )

    return {
        "success": True,
        "mode": mode,
        "academicYear": {"id": ay_row["id"], "name": ay_row["name"]},
        "classRecord": {"id": cls_row["id"], "name": cls_row["name"]},
        "sectionName": section_name,
        "dates": dates,
        "year": year,
        "month": month,
        "date": date_str,
        "workingDaysCount": working_days_count,
        "rows": rows,
    }, 200


def _build_staff_report(conn: Any, args: dict[str, Any]) -> tuple[dict[str, Any], int]:
    today = today_kolkata()
    cur_y, cur_m = map(int, today.split("-")[:2])
    mode = str(args.get("mode") or "monthly").strip()
    staff_id = str(args.get("staffId") or "all").strip()
    date_str = str(args.get("date") or today).strip()

    try:
        year = int(args.get("year") or cur_y)
        month = int(args.get("month") or cur_m)
    except ValueError:
        return {"success": False, "error": "Invalid year or month."}, 400

    if mode not in ("daily", "monthly"):
        return {"success": False, "error": "mode must be daily or monthly."}, 400

    if mode == "daily":
        if not is_valid_date_str(date_str):
            return {"success": False, "error": "Valid date is required."}, 400
        dates = [date_str]
    else:
        if month < 1 or month > 12:
            return {"success": False, "error": "Month must be 1..12."}, 400
        dates = get_dates_in_month(year, month)

    settings = get_school_settings(conn)
    policy = policy_from_settings(settings)

    with conn.cursor() as cur:
        if staff_id and staff_id != "all":
            cur.execute(
                """
                SELECT id, uid, full_name, designation
                FROM public.users
                WHERE role = 'staff' AND id = %s
                """,
                (staff_id,),
            )
        else:
            cur.execute(
                """
                SELECT id, uid, full_name, designation
                FROM public.users
                WHERE role = 'staff' AND status = 'active'
                ORDER BY full_name ASC
                """
            )
        staff_list = cur.fetchall()

        att_map: dict[tuple[str, str], dict[str, Any]] = {}
        if staff_list and dates:
            sids = [s["id"] for s in staff_list]
            cur.execute(
                """
                SELECT staff_id, attendance_date, status, remarks
                FROM public.staff_attendance
                WHERE staff_id = ANY(%s)
                  AND attendance_date >= %s::date
                  AND attendance_date <= %s::date
                """,
                (sids, dates[0], dates[-1]),
            )
            for r in cur.fetchall():
                att_map[(r["staff_id"], to_date_str(r["attendance_date"]))] = r

    cal_by_date: dict[str, dict[str, Any]] = {}
    working_days_count = 0
    for d in dates:
        cal = check_calendar_day(conn, d, "staff")
        cal_by_date[d] = cal
        if d <= today and cal["isWorkingDay"]:
            working_days_count += 1

    rows = []
    for st in staff_list:
        counts = {
            "presentDays": 0,
            "absentDays": 0,
            "paidLeaveDays": 0,
            "unpaidLeaveDays": 0,
            "halfDayPresentDays": 0,
            "halfDayPaidLeaveDays": 0,
            "halfDayUnpaidLeaveDays": 0,
            "notMarkedDays": 0,
        }
        payable_days = 0.0
        day_codes: dict[str, str] = {}
        daily_remarks = ""

        for d in dates:
            rec = att_map.get((st["id"], d))
            cal = cal_by_date[d]
            if d > today:
                day_codes[d] = "-"
            elif not cal["isWorkingDay"]:
                day_codes[d] = STAFF_CODES.get(rec["status"], "H") if rec else "H"
            else:
                st_val = rec["status"] if rec else "not_marked"
                day_codes[d] = STAFF_CODES.get(st_val, "NM")
                if st_val == "present":
                    counts["presentDays"] += 1
                elif st_val == "absent":
                    counts["absentDays"] += 1
                elif st_val == "paid_leave":
                    counts["paidLeaveDays"] += 1
                elif st_val == "unpaid_leave":
                    counts["unpaidLeaveDays"] += 1
                elif st_val == "half_day_present":
                    counts["halfDayPresentDays"] += 1
                elif st_val == "half_day_paid_leave":
                    counts["halfDayPaidLeaveDays"] += 1
                elif st_val == "half_day_unpaid_leave":
                    counts["halfDayUnpaidLeaveDays"] += 1
                else:
                    counts["notMarkedDays"] += 1

                        # Payable days should count only valid working days up to today.
            if (
                d <= today
                and cal["isWorkingDay"]
                and rec
                and rec["status"] != "not_marked"
            ):
                payable_days += compute_payable_contribution(
                    rec["status"], policy
                )
            if mode == "daily" and rec:
                daily_remarks = rec.get("remarks") or ""

        rows.append(
            {
                "staffId": st["id"],
                "uid": st["uid"],
                "fullName": st["full_name"],
                "designation": st.get("designation") or "Teacher",
                "workingDays": working_days_count,
                **counts,
                "payableDays": round(payable_days, 2),
                "dayCodes": day_codes,
                "remarks": daily_remarks,
            }
        )

    policy_disclaimer = (
        f"Payable-day calculations reflect school attendance policy weights only "
        f"(Paid Leave={policy['paidLeaveWeight']}, Unpaid Leave={policy['unpaidLeaveWeight']}, "
        f"Half-Day Present={policy['halfDayPresentWeight']}). Not salary/payroll processing."
    )
    return {
        "success": True,
        "mode": mode,
        "dates": dates,
        "year": year,
        "month": month,
        "date": date_str,
        "workingDaysCount": working_days_count,
        "policyDisclaimer": policy_disclaimer,
        "rows": rows,
    }, 200


@reports_settings_bp.route("/reports/student", methods=["GET"])
@authenticate_session
@require_principal
def student_report() -> Any:
    with get_conn() as conn:
        payload, code = _build_student_report(conn, request.args)
        return jsonify(payload), code


@reports_settings_bp.route("/reports/staff", methods=["GET"])
@authenticate_session
@require_principal
def staff_report() -> Any:
    with get_conn() as conn:
        payload, code = _build_staff_report(conn, request.args)
        return jsonify(payload), code


@reports_settings_bp.route("/reports/student/export-xlsx", methods=["GET"])
@authenticate_session
@require_principal
def export_student_xlsx() -> Any:
    sess = g.session
    with get_conn() as conn:
        report, code = _build_student_report(conn, request.args)
        if code != 200 or not report.get("success"):
            return jsonify(report), code

        settings = get_school_settings(conn)
        school = serialize_school(settings)
        mode = report["mode"]
        cls_name = report["classRecord"]["name"]
        ay_name = report["academicYear"]["name"]
        sec_label = (
            f"Section {report['sectionName']}"
            if report["sectionName"] != "all"
            else "All Sections"
        )
        month_name = dt.date(report["year"], report["month"], 1).strftime("%B %Y")
        period_label = (
            report["date"]
            if mode == "daily"
            else (month_name if mode == "monthly" else f"Annual ({ay_name})")
        )

        preamble = [
            [f"{school['name']} ({school['code']}) — Student Attendance Register"],
            [
                f"Academic Year: {ay_name}   |   Class: {cls_name} ({sec_label})   |   "
                f"Period: {period_label}   |   Working Days: {report['workingDaysCount']}"
            ],
            [f"Generated On: {today_kolkata()} (IST)   |   Exported By: {sess['userName']}"],
        ]

        if mode == "monthly":
            day_headers = [d[-2:] for d in report["dates"]]
            header = [
                "Roll No",
                "Admission No",
                "Student Name",
                "Section",
                *day_headers,
                "Present",
                "Absent",
                "Leave",
                "Not Marked",
                "Attendance %",
            ]
            left_align_cols = {2}
            compact_cols = set(range(4, 4 + len(day_headers))) | {
                4 + len(day_headers),
                5 + len(day_headers),
                6 + len(day_headers),
                7 + len(day_headers),
                8 + len(day_headers),
            }
            data_rows = [
                [
                    r["rollNo"],
                    r["admissionNo"],
                    r["studentName"],
                    r["sectionName"] or "-",
                    *[r["dayCodes"].get(d, "NM") for d in report["dates"]],
                    r["presentDays"],
                    r["absentDays"],
                    r["leaveDays"],
                    r["notMarkedDays"],
                    f"{r['attendancePercentage']}%",
                ]
                for r in report["rows"]
            ]
        elif mode == "daily":
            header = [
                "Roll No",
                "Admission No",
                "Student Name",
                "Section",
                "Status",
                "Remarks / Note",
            ]
            left_align_cols = {2, 5}
            compact_cols = set()
            target_date = report["dates"][0] if report["dates"] else report["date"]
            data_rows = [
                [
                    r["rollNo"],
                    r["admissionNo"],
                    r["studentName"],
                    r["sectionName"] or "-",
                    r["dayCodes"].get(target_date, "NM"),
                    r["note"] or "",
                ]
                for r in report["rows"]
            ]
        else:
            header = [
                "Roll No",
                "Admission No",
                "Student Name",
                "Section",
                "Working Days",
                "Present",
                "Absent",
                "Leave",
                "Not Marked",
                "Attendance %",
            ]
            left_align_cols = {2}
            compact_cols = {4, 5, 6, 7, 8, 9}
            data_rows = [
                [
                    r["rollNo"],
                    r["admissionNo"],
                    r["studentName"],
                    r["sectionName"] or "-",
                    r["workingDays"],
                    r["presentDays"],
                    r["absentDays"],
                    r["leaveDays"],
                    r["notMarkedDays"],
                    f"{r['attendancePercentage']}%",
                ]
                for r in report["rows"]
            ]

        xlsx_bytes = build_register_workbook(
            sheet_title="Student Attendance",
            preamble=preamble,
            header=header,
            data_rows=data_rows,
            legend=[
                "P = Present",
                "A = Absent",
                "L = Leave",
                "NM = Not Marked (Excluded from Absent)",
                "H = Holiday / Weekly Off",
            ],
            left_align_columns=left_align_cols,
            compact_columns=compact_cols,
        )

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="EXCEL_EXPORT_STUDENT",
            target_type="report",
            target_id=f"{report['classRecord']['id']}:{mode}",
            details=f"Exported student attendance XLSX ({mode}, {cls_name}, {len(data_rows)} rows).",
            ip_address=get_client_ip(request),
        )

        fname = _safe_filename(f"AcadAura_Student_{cls_name}_{mode}_{today_kolkata()}.xlsx")
        return Response(
            xlsx_bytes,
            mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": f'attachment; filename="{fname}"',
                "Cache-Control": "no-store",
            },
        )


@reports_settings_bp.route("/reports/staff/export-xlsx", methods=["GET"])
@authenticate_session
@require_principal
def export_staff_xlsx() -> Any:
    sess = g.session
    with get_conn() as conn:
        report, code = _build_staff_report(conn, request.args)
        if code != 200 or not report.get("success"):
            return jsonify(report), code

        settings = get_school_settings(conn)
        school = serialize_school(settings)
        mode = report["mode"]
        month_name = dt.date(report["year"], report["month"], 1).strftime("%B %Y")
        period_label = report["date"] if mode == "daily" else month_name

        preamble = [
            [f"{school['name']} ({school['code']}) — Staff Attendance & Payable Days Register"],
            [
                f"Period: {period_label}   |   Staff Working Days: {report['workingDaysCount']}   |   "
                f"Generated On: {today_kolkata()} (IST)"
            ],
            [report["policyDisclaimer"]],
        ]

        if mode == "monthly":
            day_headers = [d[-2:] for d in report["dates"]]
            header = [
                "Staff UID",
                "Teacher Name",
                "Designation",
                *day_headers,
                "Present",
                "Absent",
                "Paid Leave",
                "Unpaid Leave",
                "Half-Day Present",
                "Half-Day Paid",
                "Half-Day Unpaid",
                "Not Marked",
                "Payable Days",
            ]
            left_align_cols = {1, 2}
            tail_start = 3 + len(day_headers)
            compact_cols = set(range(3, tail_start + 9))
            data_rows = [
                [
                    r["uid"],
                    r["fullName"],
                    r["designation"],
                    *[r["dayCodes"].get(d, "NM") for d in report["dates"]],
                    r["presentDays"],
                    r["absentDays"],
                    r["paidLeaveDays"],
                    r["unpaidLeaveDays"],
                    r["halfDayPresentDays"],
                    r["halfDayPaidLeaveDays"],
                    r["halfDayUnpaidLeaveDays"],
                    r["notMarkedDays"],
                    r["payableDays"],
                ]
                for r in report["rows"]
            ]
        else:
            header = [
                "Staff UID",
                "Teacher Name",
                "Designation",
                "Status",
                "Payable Days",
                "Remarks",
            ]
            left_align_cols = {1, 2, 5}
            compact_cols = {4}
            target_date = report["dates"][0] if report["dates"] else report["date"]
            data_rows = [
                [
                    r["uid"],
                    r["fullName"],
                    r["designation"],
                    r["dayCodes"].get(target_date, "NM"),
                    r["payableDays"],
                    r["remarks"] or "",
                ]
                for r in report["rows"]
            ]

        xlsx_bytes = build_register_workbook(
            sheet_title="Staff Attendance",
            preamble=preamble,
            header=header,
            data_rows=data_rows,
            legend=[
                "P = Present",
                "A = Absent",
                "PL = Paid Leave",
                "UL = Unpaid Leave",
                "HDP = Half-Day Present",
                "HDPL = Half-Day Paid Leave",
                "HDUL = Half-Day Unpaid Leave",
                "NM = Not Marked",
                "H = Holiday / Off",
            ],
            left_align_columns=left_align_cols,
            compact_columns=compact_cols,
        )

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="EXCEL_EXPORT_STAFF",
            target_type="report",
            target_id=f"staff:{mode}",
            details=f"Exported staff attendance XLSX ({mode}, {len(data_rows)} rows).",
            ip_address=get_client_ip(request),
        )

        fname = _safe_filename(f"AcadAura_Staff_{mode}_{today_kolkata()}.xlsx")
        return Response(
            xlsx_bytes,
            mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": f'attachment; filename="{fname}"',
                "Cache-Control": "no-store",
            },
        )


# ==================== SETTINGS, CALENDAR, AUDIT & ARCHIVED ====================


@reports_settings_bp.route("/settings", methods=["GET"])
@authenticate_session
@require_principal
def get_settings() -> Any:
    with get_conn() as conn:
        settings = get_school_settings(conn)
        return jsonify(
            {
                "success": True,
                "school": serialize_school(settings),
                "policy": policy_from_settings(settings),
            }
        )


@reports_settings_bp.route("/settings/school", methods=["PUT"])
@authenticate_session
@require_principal
def update_school() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    with get_conn() as conn:
        cur_set = get_school_settings(conn)
        name = str(body.get("name") or cur_set.get("school_name") or "").strip()
        code = str(body.get("code") or cur_set.get("school_code") or "").strip().upper()
        if not name or not code:
            return (
                jsonify(
                    {"success": False, "error": "School name and code are required."}
                ),
                400,
            )
        tagline = str(
            body["tagline"] if "tagline" in body else (cur_set.get("tagline") or "")
        ).strip()
        address = str(
            body["address"] if "address" in body else (cur_set.get("address") or "")
        ).strip()
        phone = str(
            body["phone"] if "phone" in body else (cur_set.get("phone") or "")
        ).strip()
        email = str(
            body["email"] if "email" in body else (cur_set.get("email") or "")
        ).strip()
        principal_name = str(
            body["principalName"]
            if "principalName" in body
            else (cur_set.get("principal_name") or "")
        ).strip()
        established_year = str(
            body["establishedYear"]
            if "establishedYear" in body
            else (cur_set.get("established_year") or "")
        ).strip()

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.school_settings
                SET school_name = %s, school_code = %s, tagline = %s, address = %s,
                    phone = %s, email = %s, principal_name = %s, established_year = %s,
                    updated_at = NOW()
                WHERE id = 1
                RETURNING *
                """,
                (
                    name,
                    code,
                    tagline,
                    address,
                    phone,
                    email,
                    principal_name,
                    established_year,
                ),
            )
            updated = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="SCHOOL_SETTINGS_UPDATED",
            target_type="school_settings",
            target_id="1",
            details=f"Updated school profile ({name}, {code}).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "school": serialize_school(updated)})


@reports_settings_bp.route("/settings/policy", methods=["PUT"])
@authenticate_session
@require_principal
def update_policy() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}

    def _clamp_weight(val: Any, default: float) -> float:
        try:
            num = float(val)
        except (TypeError, ValueError):
            num = default
        return max(0.0, min(1.0, round(num, 2)))

    with get_conn() as conn:
        cur_set = get_school_settings(conn)
        cur_pol = policy_from_settings(cur_set)

        paid_w = _clamp_weight(body.get("paidLeaveWeight"), cur_pol["paidLeaveWeight"])
        unpaid_w = _clamp_weight(body.get("unpaidLeaveWeight"), cur_pol["unpaidLeaveWeight"])
        hdp_w = _clamp_weight(
            body.get("halfDayPresentWeight"), cur_pol["halfDayPresentWeight"]
        )
        hdpl_w = _clamp_weight(
            body.get("halfDayPaidLeaveWeight"), cur_pol["halfDayPaidLeaveWeight"]
        )
        hdul_w = _clamp_weight(
            body.get("halfDayUnpaidLeaveWeight"), cur_pol["halfDayUnpaidLeaveWeight"]
        )
        allow_edit = (
            bool(body["allowTeacherEditSameDay"])
            if "allowTeacherEditSameDay" in body
            else cur_pol["allowTeacherEditSameDay"]
        )
        try:
            inactivity = max(
                5, min(120, int(body.get("inactivityTimeoutMinutes") or cur_pol["inactivityTimeoutMinutes"]))
            )
        except (TypeError, ValueError):
            inactivity = cur_pol["inactivityTimeoutMinutes"]
        try:
            max_hours = max(
                1, min(24, int(body.get("maxSessionLifetimeHours") or cur_pol["maxSessionLifetimeHours"]))
            )
        except (TypeError, ValueError):
            max_hours = cur_pol["maxSessionLifetimeHours"]

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.school_settings
                SET paid_leave_weight = %s,
                    unpaid_leave_weight = %s,
                    half_day_present_weight = %s,
                    half_day_paid_leave_weight = %s,
                    half_day_unpaid_leave_weight = %s,
                    allow_teacher_edit_same_day = %s,
                    inactivity_timeout_minutes = %s,
                    max_session_lifetime_hours = %s,
                    updated_at = NOW()
                WHERE id = 1
                RETURNING *
                """,
                (
                    paid_w,
                    unpaid_w,
                    hdp_w,
                    hdpl_w,
                    hdul_w,
                    allow_edit,
                    inactivity,
                    max_hours,
                ),
            )
            updated = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="POLICY_SETTINGS_UPDATED",
            target_type="school_settings",
            target_id="1",
            details=f"Updated attendance policy & timeout ({inactivity} mins).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "policy": policy_from_settings(updated)})


@reports_settings_bp.route("/calendar/holidays", methods=["GET"])
@authenticate_session
def list_holidays() -> Any:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.holidays ORDER BY start_date ASC")
            rows = cur.fetchall()
        holidays = [
            {
                "id": r["id"],
                "name": r["name"],
                "startDate": to_date_str(r["start_date"]),
                "endDate": to_date_str(r["end_date"]),
                "scope": r["scope"],
                "type": r["type"],
                "description": r.get("description") or "",
                "isActive": bool(r["is_active"]),
            }
            for r in rows
        ]
        return jsonify({"success": True, "holidays": holidays})


@reports_settings_bp.route("/calendar/holidays", methods=["POST"])
@authenticate_session
@require_principal
def create_holiday() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()
    start_date = str(body.get("startDate") or "").strip()
    end_date = str(body.get("endDate") or start_date).strip()
    scope = str(body.get("scope") or "all").strip()
    hol_type = str(body.get("type") or "school").strip()
    description = str(body.get("description") or "").strip()

    if not name or not is_valid_date_str(start_date) or not is_valid_date_str(end_date):
        return (
            jsonify(
                {"success": False, "error": "Holiday name and valid dates are required."}
            ),
            400,
        )
    if start_date > end_date:
        return (
            jsonify(
                {"success": False, "error": "Start date cannot be after end date."}
            ),
            400,
        )
    if scope not in ("all", "students_only", "staff_only"):
        scope = "all"
    if hol_type not in ("national", "festival", "vacation", "school"):
        hol_type = "school"

    with get_conn() as conn:
        hol_id = generate_id("hol")
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.holidays (
                    id, name, start_date, end_date, scope, type, description, is_active, created_at
                ) VALUES (
                    %s, %s, %s::date, %s::date, %s, %s, %s, TRUE, NOW()
                )
                RETURNING *
                """,
                (hol_id, name, start_date, end_date, scope, hol_type, description),
            )
            row = cur.fetchone()
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="HOLIDAY_CREATED",
            target_type="holiday",
            target_id=hol_id,
            details=f"Added holiday {name} ({start_date} to {end_date}, {scope}).",
            ip_address=get_client_ip(request),
        )
        return (
            jsonify(
                {
                    "success": True,
                    "holiday": {
                        "id": row["id"],
                        "name": row["name"],
                        "startDate": to_date_str(row["start_date"]),
                        "endDate": to_date_str(row["end_date"]),
                        "scope": row["scope"],
                        "type": row["type"],
                        "description": row.get("description") or "",
                        "isActive": bool(row["is_active"]),
                    },
                }
            ),
            201,
        )


@reports_settings_bp.route("/calendar/holidays/<hol_id>", methods=["DELETE"])
@authenticate_session
@require_principal
def delete_holiday(hol_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.holidays WHERE id = %s LIMIT 1", (hol_id,))
            existing = cur.fetchone()
            if not existing:
                return jsonify({"success": False, "error": "Holiday not found."}), 404
            cur.execute("DELETE FROM public.holidays WHERE id = %s", (hol_id,))
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="HOLIDAY_DELETED",
            target_type="holiday",
            target_id=hol_id,
            details=f"Removed holiday {existing['name']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": "Holiday removed."})


@reports_settings_bp.route("/calendar/weekly-offs", methods=["GET"])
@authenticate_session
def list_weekly_offs() -> Any:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.weekly_offs ORDER BY day_name ASC")
            rows = cur.fetchall()
        offs = [
            {
                "id": r["id"],
                "dayName": r["day_name"],
                "scope": r["scope"],
                "isActive": bool(r["is_active"]),
            }
            for r in rows
        ]
        return jsonify({"success": True, "weeklyOffs": offs})


@reports_settings_bp.route("/calendar/weekly-offs", methods=["PUT"])
@authenticate_session
@require_principal
def update_weekly_offs() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    items = body.get("items") or []
    valid_days = {
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
        "Sunday",
    }
    valid_scopes = {"all", "students_only", "staff_only"}

    cleaned: list[tuple[str, str, bool]] = []
    seen: set[tuple[str, str]] = set()
    for item in items:
        day_name = str(item.get("dayName") or "").strip()
        scope = str(item.get("scope") or "all").strip()
        is_active = bool(item.get("isActive", True))
        if day_name not in valid_days or scope not in valid_scopes:
            return jsonify({"success": False, "error": "Invalid weekly off entry."}), 400
        if (day_name, scope) in seen:
            continue
        seen.add((day_name, scope))
        cleaned.append((day_name, scope, is_active))

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM public.weekly_offs")
            out = []
            for day_name, scope, is_active in cleaned:
                wo_id = generate_id("wo")
                cur.execute(
                    """
                    INSERT INTO public.weekly_offs (id, day_name, scope, is_active)
                    VALUES (%s, %s, %s, %s)
                    RETURNING *
                    """,
                    (wo_id, day_name, scope, is_active),
                )
                row = cur.fetchone()
                out.append(
                    {
                        "id": row["id"],
                        "dayName": row["day_name"],
                        "scope": row["scope"],
                        "isActive": bool(row["is_active"]),
                    }
                )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="WEEKLY_OFFS_UPDATED",
            target_type="weekly_offs",
            target_id="calendar",
            details=f"Updated weekly offs ({len(out)} rules).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "weeklyOffs": out})


@reports_settings_bp.route("/audit-logs", methods=["GET"])
@authenticate_session
@require_principal
def list_audit_logs() -> Any:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM public.audit_logs ORDER BY timestamp DESC LIMIT 150"
            )
            rows = cur.fetchall()
        logs = [
            {
                "id": r["id"],
                "timestamp": to_iso(r["timestamp"]),
                "userId": r["user_id"],
                "userName": r["user_name"],
                "userRole": r["user_role"],
                "action": r["action"],
                "targetType": r.get("target_type"),
                "targetId": r.get("target_id"),
                "details": r["details"],
            }
            for r in rows
        ]
        return jsonify({"success": True, "logs": logs})


@reports_settings_bp.route("/archived", methods=["GET"])
@authenticate_session
@require_principal
def list_archived() -> Any:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM public.classes WHERE status = 'archived' ORDER BY archived_at DESC"
            )
            cls_rows = cur.fetchall()
            cur.execute(
                "SELECT * FROM public.users WHERE role = 'staff' AND status = 'archived' ORDER BY archived_at DESC"
            )
            stf_rows = cur.fetchall()
            cur.execute(
                """
                SELECT
                    st.*,
                    le.class_id,
                    le.class_name,
                    le.section_name,
                    le.roll_no
                FROM public.students st
                LEFT JOIN LATERAL (
                    SELECT
                        se.class_id,
                        c.name AS class_name,
                        se.section_name,
                        se.roll_no
                    FROM public.student_enrollments se
                    LEFT JOIN public.classes c ON c.id = se.class_id
                    LEFT JOIN public.academic_years ay ON ay.id = se.academic_year_id
                    WHERE se.student_id = st.id
                    ORDER BY ay.start_date DESC NULLS LAST, se.enrolled_at DESC NULLS LAST
                    LIMIT 1
                ) le ON TRUE
                WHERE st.lifecycle_status = 'archived'
                ORDER BY st.archived_at DESC NULLS LAST, st.full_name ASC
                """
            )
            stu_rows = cur.fetchall()

            cur.execute(
                "SELECT id, name, display_order FROM public.classes ORDER BY display_order ASC, name ASC"
            )
            all_classes = cur.fetchall()
            cur.execute(
                "SELECT class_id, name FROM public.sections ORDER BY name ASC"
            )
            sec_by_cls: dict[str, list[str]] = {}
            for s in cur.fetchall():
                sec_by_cls.setdefault(s["class_id"], [])
                if s["name"] not in sec_by_cls[s["class_id"]]:
                    sec_by_cls[s["class_id"]].append(s["name"])

        students_out = []
        for r in stu_rows:
            cid = r.get("class_id") or ""
            sec = r.get("section_name") or ""
            if cid and sec:
                sec_by_cls.setdefault(cid, [])
                if sec not in sec_by_cls[cid]:
                    sec_by_cls[cid].append(sec)
            students_out.append(
                {
                    "id": r["id"],
                    "fullName": r["full_name"],
                    "admissionNo": r.get("admission_no") or "",
                    "classId": cid,
                    "className": r.get("class_name") or "",
                    "sectionName": sec,
                    "rollNo": r.get("roll_no") or "",
                    "archivedAt": to_iso(r.get("archived_at")),
                }
            )

        class_options = [
            {
                "id": c["id"],
                "name": c["name"],
                "sections": sorted(sec_by_cls.get(c["id"], [])),
            }
            for c in all_classes
        ]

        return jsonify(
            {
                "success": True,
                "studentClassOptions": class_options,
                "archived": {
                    "classes": [
                        {
                            "id": r["id"],
                            "name": r["name"],
                            "room": r.get("room") or "",
                            "archivedAt": to_iso(r.get("archived_at")),
                        }
                        for r in cls_rows
                    ],
                    "staff": [
                        {
                            "id": r["id"],
                            "uid": r["uid"],
                            "fullName": r["full_name"],
                            "mobile": r["mobile"],
                            "archivedAt": to_iso(r.get("archived_at")),
                        }
                        for r in stf_rows
                    ],
                    "students": students_out,
                },
            }
        )


@reports_settings_bp.route("/archived/bulk", methods=["DELETE"])
@authenticate_session
@require_principal
def bulk_delete_archived() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    entity_type = str(body.get("type") or "").strip().lower()
    confirmation_input = str(body.get("confirmationInput") or "").strip()
    class_id = str(body.get("classId") or "").strip()
    section_name = str(body.get("sectionName") or "").strip()

    if entity_type not in ("students", "staff", "classes"):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "type must be one of students, staff, or classes.",
                }
            ),
            400,
        )

    if confirmation_input != "DELETE ALL":
        return (
            jsonify(
                {
                    "success": False,
                    "error": 'Confirmation failed: type "DELETE ALL" exactly.',
                }
            ),
            400,
        )

    with get_conn() as conn:
        if not _require_recent_reauth(conn, sess):
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Re-authentication required before bulk permanent deletion.",
                    }
                ),
                403,
            )

        deleted_ids: list[str] = []
        skipped_count = 0
        scope_label = entity_type

        with conn.cursor() as cur:
            if entity_type == "students":
                cur.execute(
                    """
                    SELECT
                        st.id,
                        le.class_id,
                        le.section_name
                    FROM public.students st
                    LEFT JOIN LATERAL (
                        SELECT se.class_id, se.section_name
                        FROM public.student_enrollments se
                        LEFT JOIN public.academic_years ay ON ay.id = se.academic_year_id
                        WHERE se.student_id = st.id
                        ORDER BY ay.start_date DESC NULLS LAST, se.enrolled_at DESC NULLS LAST
                        LIMIT 1
                    ) le ON TRUE
                    WHERE st.lifecycle_status = 'archived'
                    """
                )
                candidates = cur.fetchall()
                target_ids: list[str] = []
                for row in candidates:
                    r_cid = row.get("class_id") or ""
                    r_sec = row.get("section_name") or ""
                    if class_id == "__unenrolled__":
                        if r_cid:
                            continue
                    elif class_id and class_id != "all":
                        if r_cid != class_id:
                            continue
                        if section_name == "__none__":
                            if r_sec:
                                continue
                        elif section_name and section_name != "all":
                            if r_sec != section_name:
                                continue
                    target_ids.append(row["id"])

                if target_ids:
                    cur.execute(
                        "DELETE FROM public.student_attendance WHERE student_id = ANY(%s)",
                        (target_ids,),
                    )
                    cur.execute(
                        "DELETE FROM public.student_enrollments WHERE student_id = ANY(%s)",
                        (target_ids,),
                    )
                    cur.execute(
                        "DELETE FROM public.students WHERE id = ANY(%s) AND lifecycle_status = 'archived'",
                        (target_ids,),
                    )
                    deleted_ids = target_ids

                if class_id == "__unenrolled__":
                    scope_label = "archived students (unenrolled)"
                elif class_id and class_id != "all":
                    scope_label = (
                        f"archived students (class={class_id}, section={section_name or 'all'})"
                    )
                else:
                    scope_label = "all archived students"

            elif entity_type == "staff":
                cur.execute(
                    "SELECT id FROM public.users WHERE role = 'staff' AND status = 'archived'"
                )
                staff_ids = [r["id"] for r in cur.fetchall()]
                if staff_ids:
                    cur.execute(
                        """
                        SELECT DISTINCT staff_id AS uid FROM public.staff_attendance WHERE staff_id = ANY(%s)
                        UNION
                        SELECT DISTINCT marked_by AS uid FROM public.staff_attendance WHERE marked_by = ANY(%s)
                        UNION
                        SELECT DISTINCT marked_by AS uid FROM public.student_attendance WHERE marked_by = ANY(%s)
                        """,
                        (staff_ids, staff_ids, staff_ids),
                    )
                    blocked_ids = {r["uid"] for r in cur.fetchall() if r.get("uid")}
                    deletable_ids = [sid for sid in staff_ids if sid not in blocked_ids]
                    skipped_count = len(staff_ids) - len(deletable_ids)
                    if deletable_ids:
                        cur.execute(
                            "UPDATE public.attendance_locks SET locked_by = NULL WHERE locked_by = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "UPDATE public.attendance_locks SET unlocked_by = NULL WHERE unlocked_by = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "UPDATE public.teacher_assignments SET assigned_by = NULL WHERE assigned_by = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "UPDATE public.student_enrollments SET enrolled_by = NULL WHERE enrolled_by = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "UPDATE public.classes SET archived_by = NULL WHERE archived_by = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "UPDATE public.students SET archived_by = NULL WHERE archived_by = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "UPDATE public.users SET archived_by = NULL WHERE archived_by = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "DELETE FROM public.teacher_assignments WHERE teacher_id = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "DELETE FROM public.user_sessions WHERE user_id = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "DELETE FROM public.users WHERE id = ANY(%s) AND role = 'staff' AND status = 'archived'",
                            (deletable_ids,),
                        )
                        deleted_ids = deletable_ids
                scope_label = "archived teachers"

            else:  # classes
                cur.execute("SELECT id FROM public.classes WHERE status = 'archived'")
                cls_ids = [r["id"] for r in cur.fetchall()]
                if cls_ids:
                    cur.execute(
                        """
                        SELECT DISTINCT class_id AS cid FROM public.student_enrollments WHERE class_id = ANY(%s)
                        UNION
                        SELECT DISTINCT class_id AS cid FROM public.student_attendance WHERE class_id = ANY(%s)
                        """,
                        (cls_ids, cls_ids),
                    )
                    blocked_ids = {r["cid"] for r in cur.fetchall() if r.get("cid")}
                    deletable_ids = [cid for cid in cls_ids if cid not in blocked_ids]
                    skipped_count = len(cls_ids) - len(deletable_ids)
                    if deletable_ids:
                        cur.execute(
                            "DELETE FROM public.attendance_locks WHERE class_id = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "DELETE FROM public.teacher_assignments WHERE class_id = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "DELETE FROM public.sections WHERE class_id = ANY(%s)",
                            (deletable_ids,),
                        )
                        cur.execute(
                            "DELETE FROM public.classes WHERE id = ANY(%s) AND status = 'archived'",
                            (deletable_ids,),
                        )
                        deleted_ids = deletable_ids
                scope_label = "archived classes"

        deleted_count = len(deleted_ids)
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="ARCHIVED_BULK_DELETED",
            target_type=entity_type,
            target_id="bulk",
            details=(
                f"Bulk deleted {deleted_count} {scope_label}"
                + (f" ({skipped_count} kept due to linked attendance/enrollment history)." if skipped_count else ".")
            ),
            ip_address=get_client_ip(request),
        )

        msg = f"Permanently deleted {deleted_count} archived {entity_type}."
        if deleted_count == 0 and skipped_count > 0:
            msg = (
                f"No archived {entity_type} could be deleted because all {skipped_count} "
                f"have linked attendance or enrollment history."
            )
        elif skipped_count > 0:
            msg = (
                f"Deleted {deleted_count} archived {entity_type}; skipped {skipped_count} "
                f"with linked attendance or enrollment history."
            )

        return jsonify(
            {
                "success": True,
                "deletedCount": deleted_count,
                "skippedCount": skipped_count,
                "deletedIds": deleted_ids,
                "message": msg,
            }
        )
