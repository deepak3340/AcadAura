import datetime as dt
import re
from typing import Any

from flask import Blueprint, g, jsonify, request

from ..auth_middleware import authenticate_session, require_principal
from ..db import get_conn
from ..domain import get_active_academic_year, serialize_academic_year, write_audit_log
from ..utils import (
    generate_id,
    generate_staff_uid,
    get_client_ip,
    hash_password,
    is_valid_date_str,
    now_utc,
    roll_sort_key,
    sanitize_user,
    to_date_str,
    to_iso,
    today_kolkata,
    validate_password_strength,
)

management_bp = Blueprint("management", __name__)


def _require_recent_reauth(conn: Any, sess: dict[str, Any]) -> bool:
    if sess.get("authProvider") == "supabase":
        return True
    sess_key = sess.get("sessionHash") or sess.get("sessionId")
    with conn.cursor() as cur:
        cur.execute(
            "SELECT reauth_expires_at FROM public.user_sessions WHERE session_id = %s",
            (sess_key,),
        )
        row = cur.fetchone()
    if not row or not row.get("reauth_expires_at"):
        return False
    exp = row["reauth_expires_at"]
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=dt.timezone.utc)
    return exp > now_utc()


def _serialize_class(
    cls_row: dict[str, Any],
    sections: list[dict[str, Any]],
    student_count: int = 0,
) -> dict[str, Any]:
    return {
        "id": cls_row["id"],
        "name": cls_row["name"],
        "room": cls_row.get("room") or "",
        "displayOrder": cls_row.get("display_order") or 0,
        "status": cls_row["status"],
        "sections": [s["name"] for s in sections if s["status"] == "active"],
        "sectionRecords": [
            {
                "id": s["id"],
                "classId": s["class_id"],
                "name": s["name"],
                "status": s["status"],
            }
            for s in sections
        ],
        "studentCount": student_count,
        "createdAt": to_iso(cls_row.get("created_at")),
        "archivedAt": to_iso(cls_row.get("archived_at")),
    }


def _next_admission_no(conn: Any) -> str:
    with conn.cursor() as cur:
        cur.execute("SELECT admission_no FROM public.students WHERE admission_no IS NOT NULL")
        rows = cur.fetchall()
    max_num = 1000
    for r in rows:
        adm = str(r.get("admission_no") or "")
        m = re.search(r"(\d+)$", adm)
        if m:
            max_num = max(max_num, int(m.group(1)))
    year_str = today_kolkata()[:4]
    return f"ADM-{year_str}-{max_num + 1}"


# ==================== ACADEMIC YEARS ====================


@management_bp.route("/academic-years", methods=["GET"])
@authenticate_session
def list_academic_years() -> Any:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.academic_years ORDER BY start_date ASC")
            rows = cur.fetchall()
        years = [serialize_academic_year(r) for r in rows]
        active = next((y for y in years if y and y["status"] == "active"), None)
        return jsonify(
            {
                "success": True,
                "academicYears": years,
                "activeAcademicYear": active,
            }
        )


@management_bp.route("/academic-years", methods=["POST"])
@authenticate_session
@require_principal
def create_academic_year() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()
    start_date = str(body.get("startDate") or "").strip()
    end_date = str(body.get("endDate") or "").strip()
    notes = str(body.get("notes") or "").strip()

    if not name or not is_valid_date_str(start_date) or not is_valid_date_str(end_date):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Academic year name, valid startDate, and valid endDate are required.",
                }
            ),
            400,
        )
    if start_date >= end_date:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Start date must be earlier than end date.",
                }
            ),
            400,
        )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM public.academic_years WHERE LOWER(name) = %s LIMIT 1",
                (name.lower(),),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Academic year "{name}" already exists.',
                        }
                    ),
                    409,
                )
            ay_id = generate_id("ay")
            cur.execute(
                """
                INSERT INTO public.academic_years (
                    id, name, start_date, end_date, status, notes, created_at
                ) VALUES (%s, %s, %s::date, %s::date, 'upcoming', %s, NOW())
                RETURNING *
                """,
                (ay_id, name, start_date, end_date, notes),
            )
            created = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="ACADEMIC_YEAR_CREATED",
            target_type="academic_year",
            target_id=ay_id,
            details=f"Created academic year {name} ({start_date} to {end_date}).",
            ip_address=get_client_ip(request),
        )
        return (
            jsonify({"success": True, "academicYear": serialize_academic_year(created)}),
            201,
        )


@management_bp.route("/academic-years/<ay_id>/activate", methods=["POST"])
@authenticate_session
@require_principal
def activate_academic_year(ay_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.academic_years WHERE id = %s LIMIT 1", (ay_id,))
            target = cur.fetchone()
            if not target:
                return jsonify({"success": False, "error": "Academic year not found."}), 404
            if target["status"] == "active":
                return jsonify(
                    {
                        "success": True,
                        "academicYear": serialize_academic_year(target),
                        "message": f'Academic year "{target["name"]}" is already active.',
                    }
                )
            if target["status"] == "closed":
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Closed academic years cannot be re-activated.",
                        }
                    ),
                    409,
                )

            cur.execute(
                """
                UPDATE public.academic_years
                SET status = 'closed', closed_at = NOW(), closed_by = %s
                WHERE status = 'active'
                """,
                (sess["userId"],),
            )
            cur.execute(
                """
                UPDATE public.academic_years
                SET status = 'active', activated_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (ay_id,),
            )
            updated = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="ACADEMIC_YEAR_ACTIVATED",
            target_type="academic_year",
            target_id=ay_id,
            details=f"Activated academic year {updated['name']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify(
            {
                "success": True,
                "academicYear": serialize_academic_year(updated),
                "message": f'Activated academic year "{updated["name"]}".',
            }
        )


@management_bp.route("/academic-years/<ay_id>/close", methods=["POST"])
@authenticate_session
@require_principal
def close_academic_year(ay_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.academic_years WHERE id = %s LIMIT 1", (ay_id,))
            target = cur.fetchone()
            if not target:
                return jsonify({"success": False, "error": "Academic year not found."}), 404
            if target["status"] == "closed":
                return jsonify(
                    {
                        "success": True,
                        "academicYear": serialize_academic_year(target),
                    }
                )
            cur.execute(
                """
                UPDATE public.academic_years
                SET status = 'closed', closed_at = NOW(), closed_by = %s
                WHERE id = %s
                RETURNING *
                """,
                (sess["userId"], ay_id),
            )
            updated = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="ACADEMIC_YEAR_CLOSED",
            target_type="academic_year",
            target_id=ay_id,
            details=f"Closed academic year {updated['name']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify(
            {
                "success": True,
                "academicYear": serialize_academic_year(updated),
                "message": f'Closed academic year "{updated["name"]}".',
            }
        )


# ==================== PROMOTIONS ====================


@management_bp.route("/promotions/candidates", methods=["GET"])
@authenticate_session
@require_principal
def promotion_candidates() -> Any:
    source_year_id = (request.args.get("sourceYearId") or "").strip()
    target_year_id = (request.args.get("targetYearId") or "").strip()
    class_id = (request.args.get("classId") or "").strip()

    if not source_year_id or not target_year_id:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "sourceYearId and targetYearId are required.",
                }
            ),
            400,
        )

    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT
                    se.id AS source_enrollment_id,
                    se.student_id,
                    se.class_id AS source_class_id,
                    c.name AS source_class_name,
                    se.section_name AS source_section_name,
                    se.roll_no AS source_roll_no,
                    se.status AS source_status,
                    st.full_name AS student_name,
                    st.admission_no,
                    st.lifecycle_status,
                    te.id AS target_enrollment_id,
                    te.class_id AS target_class_id,
                    tc.name AS target_class_name,
                    te.section_name AS target_section_name,
                    te.roll_no AS target_roll_no,
                    te.promotion_decision AS target_decision
                FROM public.student_enrollments se
                JOIN public.students st ON st.id = se.student_id
                JOIN public.classes c ON c.id = se.class_id
                LEFT JOIN public.student_enrollments te
                    ON te.student_id = se.student_id AND te.academic_year_id = %s
                LEFT JOIN public.classes tc ON tc.id = te.class_id
                WHERE se.academic_year_id = %s
                  AND st.lifecycle_status <> 'archived'
            """
            params: list[Any] = [target_year_id, source_year_id]
            if class_id and class_id != "all":
                sql += " AND se.class_id = %s"
                params.append(class_id)
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()

        rows.sort(key=lambda r: (r["source_class_name"], roll_sort_key(r["source_roll_no"])))
        candidates = []
        for r in rows:
            target_enr = None
            if r["target_enrollment_id"]:
                target_enr = {
                    "classId": r["target_class_id"],
                    "className": r["target_class_name"],
                    "sectionName": r["target_section_name"] or "",
                    "rollNo": r["target_roll_no"],
                    "decision": r["target_decision"],
                }
            candidates.append(
                {
                    "studentId": r["student_id"],
                    "studentName": r["student_name"],
                    "admissionNo": r.get("admission_no") or "",
                    "lifecycleStatus": r["lifecycle_status"],
                    "sourceEnrollmentId": r["source_enrollment_id"],
                    "sourceClassId": r["source_class_id"],
                    "sourceClassName": r["source_class_name"],
                    "sourceSectionName": r["source_section_name"] or "",
                    "sourceRollNo": r["source_roll_no"],
                    "sourceStatus": r["source_status"],
                    "alreadyEnrolledInTarget": bool(
                        r["target_enrollment_id"] or r["source_status"] in ("transferred", "dropped")
                    ),
                    "targetEnrollment": target_enr,
                }
            )
        return jsonify({"success": True, "candidates": candidates})


@management_bp.route("/promotions/execute", methods=["POST"])
@authenticate_session
@require_principal
def execute_promotions() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    source_year_id = str(body.get("sourceYearId") or "").strip()
    target_year_id = str(body.get("targetYearId") or "").strip()
    decisions = body.get("decisions") or []
    confirmed = bool(body.get("confirmed"))

    if not source_year_id or not target_year_id or source_year_id == target_year_id:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Distinct sourceYearId and targetYearId are required.",
                }
            ),
            400,
        )
    if not isinstance(decisions, list) or len(decisions) == 0:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Select at least one student promotion decision.",
                }
            ),
            400,
        )
    if not confirmed:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Explicit Principal confirmation is required.",
                }
            ),
            400,
        )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, status FROM public.academic_years WHERE id = ANY(%s)",
                ([source_year_id, target_year_id],),
            )
            ay_map = {r["id"]: r for r in cur.fetchall()}
            src_ay = ay_map.get(source_year_id)
            tgt_ay = ay_map.get(target_year_id)
            if not src_ay or not tgt_ay:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Source or target academic year not found.",
                        }
                    ),
                    404,
                )
            if tgt_ay["status"] == "closed":
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Cannot promote into a closed academic year.",
                        }
                    ),
                    409,
                )

            cur.execute("SELECT id, name FROM public.classes")
            class_map = {r["id"]: r["name"] for r in cur.fetchall()}

            decision_student_ids = [
                str(item.get("studentId") or "").strip()
                for item in decisions
                if str(item.get("studentId") or "").strip()
            ]
            src_enr_map: dict[str, dict[str, Any]] = {}
            tgt_enr_ids: set[str] = set()
            if decision_student_ids:
                cur.execute(
                    """
                    SELECT * FROM public.student_enrollments
                    WHERE academic_year_id = %s AND student_id = ANY(%s)
                    """,
                    (source_year_id, decision_student_ids),
                )
                src_enr_map = {r["student_id"]: r for r in cur.fetchall()}

                cur.execute(
                    """
                    SELECT student_id FROM public.student_enrollments
                    WHERE academic_year_id = %s AND student_id = ANY(%s)
                    """,
                    (target_year_id, decision_student_ids),
                )
                tgt_enr_ids = {r["student_id"] for r in cur.fetchall()}

            validated_ops: list[dict[str, Any]] = []
            seen_target_students: set[str] = set()
            for item in decisions:
                student_id = str(item.get("studentId") or "").strip()
                decision = str(item.get("decision") or "").strip()
                if decision not in ("promoted", "repeated", "transferred", "dropped"):
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": f"Invalid promotion decision: {decision}",
                            }
                        ),
                        400,
                    )
                src_enr = src_enr_map.get(student_id)
                if not src_enr:
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": f"Source enrollment not found for student {student_id}.",
                            }
                        ),
                        404,
                    )
                if student_id in tgt_enr_ids or student_id in seen_target_students:
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": f"Student {student_id} is already enrolled in the target academic year.",
                            }
                        ),
                        409,
                    )
                seen_target_students.add(student_id)

                remarks = str(item.get("remarks") or "").strip()
                if decision in ("transferred", "dropped"):
                    validated_ops.append(
                        {
                            "student_id": student_id,
                            "decision": decision,
                            "src_enr": src_enr,
                            "remarks": remarks,
                        }
                    )
                    continue

                if decision == "repeated":
                    target_class_id = src_enr["class_id"]
                    target_sec = str(
                        item.get("targetSectionName")
                        if item.get("targetSectionName") is not None
                        else src_enr["section_name"]
                    ).strip().upper()
                else:
                    target_class_id = str(item.get("targetClassId") or "").strip()
                    if target_class_id not in class_map:
                        return (
                            jsonify(
                                {
                                    "success": False,
                                    "error": "Target class not found for promoted student.",
                                }
                            ),
                            400,
                        )
                    target_sec = str(item.get("targetSectionName") or "").strip().upper()

                target_roll = str(item.get("targetRollNo") or src_enr["roll_no"]).strip()
                if not target_roll:
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": "Target roll number is required.",
                            }
                        ),
                        400,
                    )
                validated_ops.append(
                    {
                        "student_id": student_id,
                        "decision": decision,
                        "src_enr": src_enr,
                        "remarks": remarks,
                        "target_class_id": target_class_id,
                        "target_sec": target_sec,
                        "target_roll": target_roll,
                    }
                )

            promoted_cnt = 0
            repeated_cnt = 0
            transferred_cnt = 0
            dropped_cnt = 0

            for op in validated_ops:
                student_id = op["student_id"]
                decision = op["decision"]
                src_enr = op["src_enr"]
                remarks = op["remarks"]

                if decision in ("transferred", "dropped"):
                    cur.execute(
                        """
                        UPDATE public.student_enrollments
                        SET status = %s, remarks = %s
                        WHERE id = %s
                        """,
                        (decision, remarks, src_enr["id"]),
                    )
                    cur.execute(
                        """
                        UPDATE public.students
                        SET lifecycle_status = %s, updated_at = NOW()
                        WHERE id = %s
                        """,
                        (decision, student_id),
                    )
                    if decision == "transferred":
                        transferred_cnt += 1
                    else:
                        dropped_cnt += 1
                    continue

                cur.execute(
                    """
                    UPDATE public.student_enrollments
                    SET status = %s
                    WHERE id = %s
                    """,
                    ("repeated" if decision == "repeated" else "completed", src_enr["id"]),
                )
                new_enr_id = generate_id("enr")
                cur.execute(
                    """
                    INSERT INTO public.student_enrollments (
                        id, student_id, academic_year_id, class_id, section_name, roll_no,
                        status, promotion_decision, previous_enrollment_id, remarks,
                        enrolled_at, enrolled_by
                    ) VALUES (
                        %s, %s, %s, %s, %s, %s,
                        'active', %s, %s, %s, NOW(), %s
                    )
                    """,
                    (
                        new_enr_id,
                        student_id,
                        target_year_id,
                        op["target_class_id"],
                        op["target_sec"],
                        op["target_roll"],
                        decision,
                        src_enr["id"],
                        remarks,
                        sess["userId"],
                    ),
                )
                if decision == "promoted":
                    promoted_cnt += 1
                else:
                    repeated_cnt += 1

        summary = {
            "promoted": promoted_cnt,
            "repeated": repeated_cnt,
            "transferred": transferred_cnt,
            "dropped": dropped_cnt,
        }
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="PROMOTION_EXECUTED",
            target_type="academic_year",
            target_id=target_year_id,
            details=(
                f"Processed {len(decisions)} promotion decision(s): "
                f"Promoted={promoted_cnt}, Repeated={repeated_cnt}, "
                f"Transferred={transferred_cnt}, Dropped={dropped_cnt}."
            ),
            ip_address=get_client_ip(request),
        )
        return jsonify(
            {
                "success": True,
                "summary": summary,
                "message": (
                    f"Committed {len(decisions)} promotion decision(s) cleanly. "
                    "Historical class/attendance records preserved."
                ),
            }
        )


# ==================== CLASSES & SECTIONS ====================


@management_bp.route("/classes", methods=["GET"])
@authenticate_session
def list_classes() -> Any:
    sess = g.session
    include_inactive = request.args.get("includeInactive") == "true"

    with get_conn() as conn:
        active_ay = get_active_academic_year(conn)
        active_ay_id = active_ay["id"] if active_ay else None

        with conn.cursor() as cur:
            if include_inactive and sess["role"] == "principal":
                cur.execute(
                    "SELECT * FROM public.classes WHERE status <> 'archived' ORDER BY display_order ASC, name ASC"
                )
            else:
                cur.execute(
                    "SELECT * FROM public.classes WHERE status = 'active' ORDER BY display_order ASC, name ASC"
                )
            class_rows = cur.fetchall()

            if sess["role"] == "staff":
                today = today_kolkata()
                cur.execute(
                    """
                    SELECT DISTINCT class_id FROM public.teacher_assignments
                    WHERE teacher_id = %s
                      AND is_active = TRUE
                      AND effective_from <= %s::date
                      AND (effective_to IS NULL OR effective_to >= %s::date)
                    """,
                    (sess["userId"], today, today),
                )
                allowed_ids = {r["class_id"] for r in cur.fetchall()}
                class_rows = [c for c in class_rows if c["id"] in allowed_ids]

            class_ids = [c["id"] for c in class_rows]
            sections_by_cls: dict[str, list[dict[str, Any]]] = {cid: [] for cid in class_ids}
            counts_by_cls: dict[str, int] = {cid: 0 for cid in class_ids}

            if class_ids:
                cur.execute(
                    "SELECT * FROM public.sections WHERE class_id = ANY(%s) ORDER BY name ASC",
                    (class_ids,),
                )
                for sec in cur.fetchall():
                    sections_by_cls.setdefault(sec["class_id"], []).append(sec)

                if active_ay_id:
                    cur.execute(
                        """
                        SELECT se.class_id, COUNT(*) AS cnt
                        FROM public.student_enrollments se
                        JOIN public.students st ON st.id = se.student_id
                        WHERE se.academic_year_id = %s
                          AND se.class_id = ANY(%s)
                          AND se.status = 'active'
                          AND st.lifecycle_status = 'active'
                        GROUP BY se.class_id
                        """,
                        (active_ay_id, class_ids),
                    )
                    for cnt_row in cur.fetchall():
                        counts_by_cls[cnt_row["class_id"]] = int(cnt_row["cnt"])

        serialized = [
            _serialize_class(
                c,
                sections_by_cls.get(c["id"], []),
                counts_by_cls.get(c["id"], 0),
            )
            for c in class_rows
        ]
        return jsonify({"success": True, "classes": serialized})


@management_bp.route("/classes", methods=["POST"])
@authenticate_session
@require_principal
def create_class() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()
    room = str(body.get("room") or "").strip()
    display_order = int(body.get("displayOrder") or 0)
    raw_sections = body.get("sections") or []

    if not name:
        return jsonify({"success": False, "error": "Class name is required."}), 400

    sections: list[str] = []
    for s in raw_sections:
        sec_clean = str(s or "").strip().upper()
        if sec_clean and sec_clean not in sections:
            sections.append(sec_clean)

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM public.classes WHERE LOWER(name) = %s LIMIT 1",
                (name.lower(),),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Class "{name}" already exists.',
                        }
                    ),
                    409,
                )

            cls_id = generate_id("cls")
            cur.execute(
                """
                INSERT INTO public.classes (
                    id, name, room, display_order, status, created_at
                ) VALUES (%s, %s, %s, %s, 'active', NOW())
                RETURNING *
                """,
                (cls_id, name, room, display_order),
            )
            cls_row = cur.fetchone()

            created_secs = []
            for sec_name in sections:
                sec_id = generate_id("sec")
                cur.execute(
                    """
                    INSERT INTO public.sections (id, class_id, name, status, created_at)
                    VALUES (%s, %s, %s, 'active', NOW())
                    RETURNING *
                    """,
                    (sec_id, cls_id, sec_name),
                )
                created_secs.append(cur.fetchone())

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="CLASS_CREATED",
            target_type="class",
            target_id=cls_id,
            details=f"Created class {name} with sections: {', '.join(sections) or 'Single Batch'}.",
            ip_address=get_client_ip(request),
        )
        return (
            jsonify(
                {
                    "success": True,
                    "classRecord": _serialize_class(cls_row, created_secs, 0),
                }
            ),
            201,
        )


@management_bp.route("/classes/<class_id>", methods=["PUT"])
@authenticate_session
@require_principal
def update_class(class_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.classes WHERE id = %s LIMIT 1", (class_id,))
            existing = cur.fetchone()
            if not existing:
                return jsonify({"success": False, "error": "Class not found."}), 404

            name = str(body.get("name") or existing["name"]).strip()
            room = str(body["room"] if "room" in body else (existing.get("room") or "")).strip()
            display_order = (
                int(body["displayOrder"])
                if "displayOrder" in body and body["displayOrder"] is not None
                else int(existing.get("display_order") or 0)
            )
            status = body.get("status")
            if status not in ("active", "inactive"):
                status = existing["status"]

            cur.execute(
                "SELECT id FROM public.classes WHERE id <> %s AND LOWER(name) = %s LIMIT 1",
                (class_id, name.lower()),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Another class named "{name}" already exists.',
                        }
                    ),
                    409,
                )

            cur.execute(
                """
                UPDATE public.classes
                SET name = %s, room = %s, display_order = %s, status = %s
                WHERE id = %s
                RETURNING *
                """,
                (name, room, display_order, status, class_id),
            )
            updated = cur.fetchone()
            cur.execute(
                "SELECT * FROM public.sections WHERE class_id = %s ORDER BY name ASC",
                (class_id,),
            )
            secs = cur.fetchall()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="CLASS_UPDATED",
            target_type="class",
            target_id=class_id,
            details=f"Updated class {updated['name']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "classRecord": _serialize_class(updated, secs)})


@management_bp.route("/classes/<class_id>/sections", methods=["POST"])
@authenticate_session
@require_principal
def add_section(class_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    sec_name = str(body.get("name") or "").strip().upper()
    if not sec_name:
        return jsonify({"success": False, "error": "Section name is required."}), 400

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.classes WHERE id = %s LIMIT 1", (class_id,))
            cls_row = cur.fetchone()
            if not cls_row:
                return jsonify({"success": False, "error": "Class not found."}), 404

            cur.execute(
                "SELECT id FROM public.sections WHERE class_id = %s AND UPPER(name) = %s LIMIT 1",
                (class_id, sec_name),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Section "{sec_name}" already exists in {cls_row["name"]}.',
                        }
                    ),
                    409,
                )

            sec_id = generate_id("sec")
            cur.execute(
                """
                INSERT INTO public.sections (id, class_id, name, status, created_at)
                VALUES (%s, %s, %s, 'active', NOW())
                RETURNING *
                """,
                (sec_id, class_id, sec_name),
            )
            sec = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="SECTION_CREATED",
            target_type="section",
            target_id=sec_id,
            details=f"Added section {sec_name} to {cls_row['name']}.",
            ip_address=get_client_ip(request),
        )
        return (
            jsonify(
                {
                    "success": True,
                    "section": {
                        "id": sec["id"],
                        "classId": sec["class_id"],
                        "name": sec["name"],
                        "status": sec["status"],
                    },
                }
            ),
            201,
        )


@management_bp.route("/sections/<sec_id>", methods=["PUT"])
@authenticate_session
@require_principal
def update_section(sec_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.sections WHERE id = %s LIMIT 1", (sec_id,))
            sec = cur.fetchone()
            if not sec:
                return jsonify({"success": False, "error": "Section not found."}), 404

            old_name = sec["name"]
            next_name = str(body.get("name") or old_name).strip().upper()
            next_status = body.get("status")
            if next_status not in ("active", "inactive"):
                next_status = sec["status"]

            if next_name != old_name:
                cur.execute(
                    """
                    SELECT id FROM public.sections
                    WHERE class_id = %s AND id <> %s AND UPPER(name) = %s
                    LIMIT 1
                    """,
                    (sec["class_id"], sec_id, next_name),
                )
                if cur.fetchone():
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": f'Section "{next_name}" already exists in this class.',
                            }
                        ),
                        409,
                    )
                cur.execute(
                    "UPDATE public.student_enrollments SET section_name = %s WHERE class_id = %s AND section_name = %s",
                    (next_name, sec["class_id"], old_name),
                )
                cur.execute(
                    "UPDATE public.student_attendance SET section_name = %s WHERE class_id = %s AND section_name = %s",
                    (next_name, sec["class_id"], old_name),
                )
                cur.execute(
                    "UPDATE public.teacher_assignments SET section_name = %s WHERE class_id = %s AND section_name = %s",
                    (next_name, sec["class_id"], old_name),
                )

            cur.execute(
                """
                UPDATE public.sections
                SET name = %s, status = %s
                WHERE id = %s
                RETURNING *
                """,
                (next_name, next_status, sec_id),
            )
            updated = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="SECTION_UPDATED",
            target_type="section",
            target_id=sec_id,
            details=f"Updated section {old_name} -> {next_name} ({next_status}).",
            ip_address=get_client_ip(request),
        )
        return jsonify(
            {
                "success": True,
                "section": {
                    "id": updated["id"],
                    "classId": updated["class_id"],
                    "name": updated["name"],
                    "status": updated["status"],
                },
            }
        )


@management_bp.route("/classes/<class_id>/archive", methods=["POST"])
@authenticate_session
@require_principal
def archive_class(class_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.classes WHERE id = %s LIMIT 1", (class_id,))
            cls_row = cur.fetchone()
            if not cls_row:
                return jsonify({"success": False, "error": "Class not found."}), 404
            cur.execute(
                """
                UPDATE public.classes
                SET status = 'archived', archived_at = NOW(), archived_by = %s
                WHERE id = %s
                """,
                (sess["userId"], class_id),
            )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="CLASS_ARCHIVED",
            target_type="class",
            target_id=class_id,
            details=f"Archived class {cls_row['name']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Archived "{cls_row["name"]}".'})


@management_bp.route("/classes/<class_id>/restore", methods=["POST"])
@authenticate_session
@require_principal
def restore_class(class_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.classes WHERE id = %s LIMIT 1", (class_id,))
            cls_row = cur.fetchone()
            if not cls_row:
                return jsonify({"success": False, "error": "Class not found."}), 404
            cur.execute(
                """
                UPDATE public.classes
                SET status = 'active', archived_at = NULL, archived_by = NULL
                WHERE id = %s
                """,
                (class_id,),
            )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="CLASS_RESTORED",
            target_type="class",
            target_id=class_id,
            details=f"Restored class {cls_row['name']} to active status.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Restored "{cls_row["name"]}".'})


@management_bp.route("/classes/<class_id>", methods=["DELETE"])
@authenticate_session
@require_principal
def delete_class(class_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    confirmation_input = str(body.get("confirmationInput") or "").strip()

    with get_conn() as conn:
        if not _require_recent_reauth(conn, sess):
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Re-authentication required before permanent deletion.",
                    }
                ),
                403,
            )

        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.classes WHERE id = %s LIMIT 1", (class_id,))
            cls_row = cur.fetchone()
            if not cls_row:
                return jsonify({"success": False, "error": "Class not found."}), 404

            if confirmation_input != cls_row["name"].strip():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Confirmation failed: type "{cls_row["name"]}" exactly.',
                        }
                    ),
                    400,
                )

            cur.execute(
                "SELECT COUNT(*) AS cnt FROM public.student_enrollments WHERE class_id = %s",
                (class_id,),
            )
            enr_cnt = int(cur.fetchone()["cnt"])
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM public.student_attendance WHERE class_id = %s",
                (class_id,),
            )
            att_cnt = int(cur.fetchone()["cnt"])
            if enr_cnt > 0 or att_cnt > 0:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": (
                                f'Cannot permanently delete "{cls_row["name"]}": '
                                f"{enr_cnt} enrollment(s) and {att_cnt} attendance record(s) exist. Archive instead."
                            ),
                        }
                    ),
                    409,
                )

            cur.execute("DELETE FROM public.attendance_locks WHERE class_id = %s", (class_id,))
            cur.execute("DELETE FROM public.teacher_assignments WHERE class_id = %s", (class_id,))
            cur.execute("DELETE FROM public.sections WHERE class_id = %s", (class_id,))
            cur.execute("DELETE FROM public.classes WHERE id = %s", (class_id,))

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="CLASS_DELETED",
            target_type="class",
            target_id=class_id,
            details=f"Permanently deleted class {cls_row['name']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Permanently deleted "{cls_row["name"]}".'})


# ==================== STAFF / TEACHERS ====================


@management_bp.route("/staff", methods=["GET"])
@authenticate_session
@require_principal
def list_staff() -> Any:
    include_archived = request.args.get("includeArchived") == "true"
    with get_conn() as conn:
        with conn.cursor() as cur:
            if include_archived:
                cur.execute(
                    "SELECT * FROM public.users WHERE role = 'staff' ORDER BY full_name ASC"
                )
            else:
                cur.execute(
                    "SELECT * FROM public.users WHERE role = 'staff' AND status <> 'archived' ORDER BY full_name ASC"
                )
            rows = cur.fetchall()
        return jsonify({"success": True, "staff": [sanitize_user(r) for r in rows]})


@management_bp.route("/staff", methods=["POST"])
@authenticate_session
@require_principal
def create_staff() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    full_name = str(body.get("fullName") or "").strip()
    mobile = str(body.get("mobile") or "").strip()
    email = str(body.get("email") or "").strip().lower()
    designation = str(body.get("designation") or "Teacher").strip() or "Teacher"
    gender = body.get("gender") if body.get("gender") in ("Male", "Female", "Other") else "Male"
    password = body.get("password")

    if not full_name or not mobile or not email:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Full name, 10-digit mobile number, and email are required.",
                }
            ),
            400,
        )
    if not re.fullmatch(r"\d{10}", mobile):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Mobile number must be exactly 10 digits.",
                }
            ),
            400,
        )
    weak = validate_password_strength(password)
    if weak:
        return jsonify({"success": False, "error": weak}), 400

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM public.users WHERE mobile = %s OR LOWER(email) = %s LIMIT 1",
                (mobile, email),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Another user already exists with this mobile number or email.",
                        }
                    ),
                    409,
                )

            cur.execute("SELECT uid FROM public.users")
            existing_uids = {str(r["uid"]).upper() for r in cur.fetchall()}
            uid = str(body.get("uid") or "").strip().upper() or generate_staff_uid(existing_uids)
            if uid in existing_uids:
                return (
                    jsonify({"success": False, "error": f'UID "{uid}" is already in use.'}),
                    409,
                )

            staff_id = generate_id("stf")
            cur.execute(
                """
                INSERT INTO public.users (
                    id, uid, mobile, email, full_name, role, password_hash,
                    status, gender, designation, created_at, updated_at
                ) VALUES (
                    %s, %s, %s, %s, %s, 'staff', %s,
                    'active', %s, %s, NOW(), NOW()
                )
                RETURNING *
                """,
                (
                    staff_id,
                    uid,
                    mobile,
                    email,
                    full_name,
                    hash_password(password),
                    gender,
                    designation,
                ),
            )
            created = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STAFF_CREATED",
            target_type="user",
            target_id=staff_id,
            details=f"Created teacher account {full_name} (UID: {uid}).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "staff": sanitize_user(created)}), 201


@management_bp.route("/staff/<staff_id>", methods=["PUT"])
@authenticate_session
@require_principal
def update_staff(staff_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (staff_id,))
            existing = cur.fetchone()
            if not existing or existing["role"] != "staff":
                return jsonify({"success": False, "error": "Teacher not found."}), 404

            full_name = str(body.get("fullName") or existing["full_name"]).strip()
            mobile = str(body.get("mobile") or existing["mobile"]).strip()
            email = str(body.get("email") or existing["email"]).strip().lower()
            designation = (
                str(body.get("designation") or existing.get("designation") or "Teacher").strip()
                or "Teacher"
            )
            gender = (
                body.get("gender")
                if body.get("gender") in ("Male", "Female", "Other")
                else (existing.get("gender") or "Male")
            )

            if not re.fullmatch(r"\d{10}", mobile):
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Mobile number must be exactly 10 digits.",
                        }
                    ),
                    400,
                )

            cur.execute(
                """
                SELECT id FROM public.users
                WHERE id <> %s AND (mobile = %s OR LOWER(email) = %s)
                LIMIT 1
                """,
                (staff_id, mobile, email),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Another account already uses this mobile number or email.",
                        }
                    ),
                    409,
                )

            cur.execute(
                """
                UPDATE public.users
                SET full_name = %s, mobile = %s, email = %s, designation = %s, gender = %s, updated_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (full_name, mobile, email, designation, gender, staff_id),
            )
            updated = cur.fetchone()

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STAFF_UPDATED",
            target_type="user",
            target_id=staff_id,
            details=f"Updated teacher profile {updated['full_name']} ({updated['uid']}).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "staff": sanitize_user(updated)})


@management_bp.route("/staff/<staff_id>/toggle-status", methods=["POST"])
@authenticate_session
@require_principal
def toggle_staff_status(staff_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (staff_id,))
            existing = cur.fetchone()
            if not existing or existing["role"] != "staff":
                return jsonify({"success": False, "error": "Teacher not found."}), 404
            next_status = "inactive" if existing["status"] == "active" else "active"
            cur.execute(
                """
                UPDATE public.users SET status = %s, updated_at = NOW() WHERE id = %s
                RETURNING *
                """,
                (next_status, staff_id),
            )
            updated = cur.fetchone()
            if next_status != "active":
                cur.execute("DELETE FROM public.user_sessions WHERE user_id = %s", (staff_id,))

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STAFF_STATUS_CHANGED",
            target_type="user",
            target_id=staff_id,
            details=f"Changed status for {updated['full_name']} to {next_status}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "staff": sanitize_user(updated)})


@management_bp.route("/staff/<staff_id>/archive", methods=["POST"])
@authenticate_session
@require_principal
def archive_staff(staff_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (staff_id,))
            target = cur.fetchone()
            if not target or target["role"] != "staff":
                return jsonify({"success": False, "error": "Teacher not found."}), 404
            cur.execute(
                """
                UPDATE public.users
                SET status = 'archived', archived_at = NOW(), archived_by = %s, updated_at = NOW()
                WHERE id = %s
                """,
                (sess["userId"], staff_id),
            )
            cur.execute("DELETE FROM public.user_sessions WHERE user_id = %s", (staff_id,))
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STAFF_ARCHIVED",
            target_type="user",
            target_id=staff_id,
            details=f"Archived teacher {target['full_name']} ({target['uid']}).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Archived "{target["full_name"]}".'})


@management_bp.route("/staff/<staff_id>/restore", methods=["POST"])
@authenticate_session
@require_principal
def restore_staff(staff_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (staff_id,))
            target = cur.fetchone()
            if not target or target["role"] != "staff":
                return jsonify({"success": False, "error": "Teacher not found."}), 404
            cur.execute(
                """
                UPDATE public.users
                SET status = 'active', archived_at = NULL, archived_by = NULL, updated_at = NOW()
                WHERE id = %s
                """,
                (staff_id,),
            )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STAFF_RESTORED",
            target_type="user",
            target_id=staff_id,
            details=f"Restored teacher {target['full_name']} ({target['uid']}).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Restored "{target["full_name"]}".'})


@management_bp.route("/staff/<staff_id>", methods=["DELETE"])
@authenticate_session
@require_principal
def delete_staff(staff_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    confirmation_input = str(body.get("confirmationInput") or "").strip()

    with get_conn() as conn:
        if not _require_recent_reauth(conn, sess):
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Re-authentication required before permanent deletion.",
                    }
                ),
                403,
            )

        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.users WHERE id = %s LIMIT 1", (staff_id,))
            target = cur.fetchone()
            if not target or target["role"] != "staff":
                return jsonify({"success": False, "error": "Teacher not found."}), 404

            if confirmation_input != target["full_name"].strip():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Confirmation failed: type "{target["full_name"]}" exactly.',
                        }
                    ),
                    400,
                )

            cur.execute(
                "SELECT COUNT(*) AS cnt FROM public.staff_attendance WHERE staff_id = %s",
                (staff_id,),
            )
            staff_att_cnt = int(cur.fetchone()["cnt"])
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM public.student_attendance WHERE marked_by = %s",
                (staff_id,),
            )
            marked_stu_cnt = int(cur.fetchone()["cnt"])
            if staff_att_cnt > 0 or marked_stu_cnt > 0:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": (
                                f'Cannot permanently delete "{target["full_name"]}": '
                                "attendance history exists for this teacher. Archive instead."
                            ),
                        }
                    ),
                    409,
                )

            cur.execute("DELETE FROM public.teacher_assignments WHERE teacher_id = %s", (staff_id,))
            cur.execute("DELETE FROM public.user_sessions WHERE user_id = %s", (staff_id,))
            cur.execute("DELETE FROM public.users WHERE id = %s", (staff_id,))

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STAFF_DELETED",
            target_type="user",
            target_id=staff_id,
            details=f"Permanently deleted teacher {target['full_name']} ({target['uid']}).",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Permanently deleted "{target["full_name"]}".'})


# ==================== TEACHER ASSIGNMENTS ====================


@management_bp.route("/assignments", methods=["GET"])
@authenticate_session
def list_assignments() -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            sql = """
                SELECT
                    ta.*,
                    u.full_name AS teacher_name,
                    u.uid AS teacher_uid,
                    c.name AS class_name
                FROM public.teacher_assignments ta
                JOIN public.users u ON u.id = ta.teacher_id
                JOIN public.classes c ON c.id = ta.class_id
            """
            params: list[Any] = []
            if sess["role"] == "staff":
                sql += " WHERE ta.teacher_id = %s"
                params.append(sess["userId"])
            sql += " ORDER BY ta.created_at DESC"
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()

        assignments = [
            {
                "id": r["id"],
                "teacherId": r["teacher_id"],
                "teacherName": r["teacher_name"],
                "teacherUid": r["teacher_uid"],
                "classId": r["class_id"],
                "className": r["class_name"],
                "sectionName": r["section_name"] or "",
                "effectiveFrom": to_date_str(r["effective_from"]),
                "effectiveTo": to_date_str(r["effective_to"]) if r.get("effective_to") else None,
                "isActive": bool(r["is_active"]),
                "createdAt": to_iso(r.get("created_at")),
            }
            for r in rows
        ]
        return jsonify({"success": True, "assignments": assignments})


@management_bp.route("/assignments", methods=["POST"])
@authenticate_session
@require_principal
def create_assignment() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    teacher_id = str(body.get("teacherId") or "").strip()
    class_id = str(body.get("classId") or "").strip()
    section_name = str(body.get("sectionName") or "").strip().upper()
    effective_from = str(body.get("effectiveFrom") or "").strip()
    raw_to = body.get("effectiveTo")
    effective_to = str(raw_to).strip() if raw_to else None

    if not teacher_id or not class_id or not is_valid_date_str(effective_from):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "teacherId, classId, and valid effectiveFrom date are required.",
                }
            ),
            400,
        )
    if effective_to is not None:
        if not is_valid_date_str(effective_to):
            return (
                jsonify({"success": False, "error": "Invalid effectiveTo date format."}),
                400,
            )
        if effective_from > effective_to:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "effectiveFrom cannot be after effectiveTo.",
                    }
                ),
                400,
            )

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, full_name, role, status FROM public.users WHERE id = %s LIMIT 1",
                (teacher_id,),
            )
            teacher = cur.fetchone()
            if not teacher or teacher["role"] != "staff" or teacher["status"] != "active":
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "Active Teacher account not found.",
                        }
                    ),
                    404,
                )

            cur.execute(
                "SELECT id, name, status FROM public.classes WHERE id = %s LIMIT 1",
                (class_id,),
            )
            cls_row = cur.fetchone()
            if not cls_row or cls_row["status"] == "archived":
                return jsonify({"success": False, "error": "Class not found."}), 404

            # Check overlapping active assignments for the same teacher/class/section scope
            cur.execute(
                """
                SELECT * FROM public.teacher_assignments
                WHERE teacher_id = %s
                  AND class_id = %s
                  AND is_active = TRUE
                  AND (section_name = %s OR section_name = '' OR %s = '')
                """,
                (teacher_id, class_id, section_name, section_name),
            )
            for ex in cur.fetchall():
                ex_from = to_date_str(ex["effective_from"])
                ex_to = to_date_str(ex["effective_to"]) if ex.get("effective_to") else "9999-12-31"
                new_to = effective_to or "9999-12-31"
                if effective_from <= ex_to and ex_from <= new_to:
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": "Overlapping active assignment already exists for this teacher and class/section.",
                            }
                        ),
                        409,
                    )

            asg_id = generate_id("asg")
            cur.execute(
                """
                INSERT INTO public.teacher_assignments (
                    id, teacher_id, class_id, section_name, effective_from, effective_to,
                    is_active, assigned_by, created_at
                ) VALUES (
                    %s, %s, %s, %s, %s::date, %s, TRUE, %s, NOW()
                )
                RETURNING *
                """,
                (
                    asg_id,
                    teacher_id,
                    class_id,
                    section_name,
                    effective_from,
                    effective_to,
                    sess["userId"],
                ),
            )
            created = cur.fetchone()

        sec_disp = f"Section {section_name}" if section_name else "All Sections"
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="TEACHER_ASSIGNED",
            target_type="teacher_assignment",
            target_id=asg_id,
            details=f"Assigned {teacher['full_name']} to {cls_row['name']} ({sec_disp}) from {effective_from}.",
            ip_address=get_client_ip(request),
        )
        return (
            jsonify(
                {
                    "success": True,
                    "assignment": {
                        "id": created["id"],
                        "teacherId": created["teacher_id"],
                        "classId": created["class_id"],
                        "sectionName": created["section_name"] or "",
                        "effectiveFrom": to_date_str(created["effective_from"]),
                        "effectiveTo": (
                            to_date_str(created["effective_to"])
                            if created.get("effective_to")
                            else None
                        ),
                        "isActive": bool(created["is_active"]),
                    },
                }
            ),
            201,
        )


@management_bp.route("/assignments/<asg_id>", methods=["DELETE"])
@authenticate_session
@require_principal
def delete_assignment(asg_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM public.teacher_assignments WHERE id = %s LIMIT 1",
                (asg_id,),
            )
            existing = cur.fetchone()
            if not existing:
                return jsonify({"success": False, "error": "Assignment not found."}), 404
            cur.execute(
                "DELETE FROM public.teacher_assignments WHERE id = %s",
                (asg_id,),
            )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="TEACHER_ASSIGNMENT_REMOVED",
            target_type="teacher_assignment",
            target_id=asg_id,
            details=f"Removed teacher assignment {asg_id}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": "Assignment removed."})


# ==================== STUDENTS & ENROLLMENTS ====================


@management_bp.route("/students", methods=["GET"])
@authenticate_session
def list_students() -> Any:
    sess = g.session
    ay_id = (request.args.get("academicYearId") or "").strip()
    class_id = (request.args.get("classId") or "").strip()
    section_name = (request.args.get("sectionName") or "").strip()
    search = (request.args.get("search") or "").strip().lower()
    include_archived = request.args.get("includeArchived") == "true"

    with get_conn() as conn:
        if not ay_id:
            active_ay = get_active_academic_year(conn)
            ay_id = active_ay["id"] if active_ay else ""

        with conn.cursor() as cur:
            where_clauses: list[str] = []
            params: list[Any] = [ay_id or None]

            if not include_archived:
                where_clauses.append("st.lifecycle_status <> 'archived'")

            if sess["role"] == "staff":
                today = today_kolkata()
                cur.execute(
                    """
                    SELECT class_id, section_name FROM public.teacher_assignments
                    WHERE teacher_id = %s
                      AND is_active = TRUE
                      AND effective_from <= %s::date
                      AND (effective_to IS NULL OR effective_to >= %s::date)
                    """,
                    (sess["userId"], today, today),
                )
                allowed_pairs = [(r["class_id"], r["section_name"] or "") for r in cur.fetchall()]
                if not allowed_pairs:
                    return jsonify({"success": True, "students": []})

                pair_clauses = []
                for cid, sec in allowed_pairs:
                    if sec == "":
                        pair_clauses.append("se.class_id = %s")
                        params.append(cid)
                    else:
                        pair_clauses.append("(se.class_id = %s AND COALESCE(se.section_name, '') = %s)")
                        params.extend([cid, sec])
                where_clauses.append("(" + " OR ".join(pair_clauses) + ")")

            if class_id and class_id != "all":
                where_clauses.append("se.class_id = %s")
                params.append(class_id)

            if section_name and section_name != "all":
                where_clauses.append("COALESCE(se.section_name, '') = %s")
                params.append(section_name)

            if search:
                escaped = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                like_pat = f"%{escaped}%"
                where_clauses.append(
                    """(
                        LOWER(st.full_name) LIKE %s ESCAPE '\\'
                        OR LOWER(COALESCE(se.roll_no, '')) LIKE %s ESCAPE '\\'
                        OR LOWER(COALESCE(st.admission_no, '')) LIKE %s ESCAPE '\\'
                        OR LOWER(COALESCE(st.guardian_name, '')) LIKE %s ESCAPE '\\'
                    )"""
                )
                params.extend([like_pat, like_pat, like_pat, like_pat])

            where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

            cur.execute(
                f"""
                SELECT
                    st.id,
                    st.admission_no,
                    st.full_name,
                    st.gender,
                    st.guardian_name,
                    st.guardian_mobile,
                    st.admission_date,
                    st.lifecycle_status,
                    st.archived_at,
                    se.id AS enrollment_id,
                    se.academic_year_id,
                    se.class_id,
                    se.section_name,
                    se.roll_no,
                    se.status AS enrollment_status,
                    c.name AS class_name
                FROM public.students st
                LEFT JOIN public.student_enrollments se
                    ON se.student_id = st.id AND se.academic_year_id = %s
                LEFT JOIN public.classes c ON c.id = se.class_id
                {where_sql}
                ORDER BY st.full_name ASC
                """,
                tuple(params),
            )
            rows = cur.fetchall()

        out = [
            {
                "id": r["id"],
                "admissionNo": r.get("admission_no") or "",
                "fullName": r["full_name"],
                "gender": r["gender"],
                "guardianName": r.get("guardian_name") or "",
                "guardianMobile": r.get("guardian_mobile") or "",
                "admissionDate": to_date_str(r["admission_date"]),
                "lifecycleStatus": r["lifecycle_status"],
                "enrollmentId": r.get("enrollment_id"),
                "academicYearId": r.get("academic_year_id"),
                "classId": r.get("class_id"),
                "className": r.get("class_name") or "",
                "sectionName": r.get("section_name") or "",
                "rollNo": r.get("roll_no") or "",
                "enrollmentStatus": r.get("enrollment_status") or "",
                "archivedAt": to_iso(r.get("archived_at")),
            }
            for r in rows
        ]

        out.sort(key=lambda s: (s["className"] or "zzz", s["sectionName"], roll_sort_key(s["rollNo"]), s["fullName"]))
        return jsonify({"success": True, "students": out})


@management_bp.route("/students/<student_id>", methods=["GET"])
@authenticate_session
def get_student_detail(student_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.students WHERE id = %s LIMIT 1", (student_id,))
            st = cur.fetchone()
            if not st:
                return jsonify({"success": False, "error": "Student not found."}), 404

            cur.execute(
                """
                SELECT
                    se.*,
                    ay.name AS academic_year_name,
                    c.name AS class_name
                FROM public.student_enrollments se
                JOIN public.academic_years ay ON ay.id = se.academic_year_id
                JOIN public.classes c ON c.id = se.class_id
                WHERE se.student_id = %s
                ORDER BY ay.start_date DESC
                """,
                (student_id,),
            )
            enrollments = cur.fetchall()

            if sess["role"] == "staff":
                today = today_kolkata()
                cur.execute(
                    """
                    SELECT class_id, section_name FROM public.teacher_assignments
                    WHERE teacher_id = %s
                      AND is_active = TRUE
                      AND effective_from <= %s::date
                      AND (effective_to IS NULL OR effective_to >= %s::date)
                    """,
                    (sess["userId"], today, today),
                )
                allowed_pairs = [(r["class_id"], r["section_name"] or "") for r in cur.fetchall()]
                has_access = any(
                    cid == e["class_id"] and (s == "" or s == (e.get("section_name") or ""))
                    for e in enrollments
                    for cid, s in allowed_pairs
                )
                if not has_access:
                    return jsonify({"success": False, "error": "Access denied."}), 403

            cur.execute(
                """
                SELECT enrollment_id, status, COUNT(*) AS cnt
                FROM public.student_attendance
                WHERE student_id = %s
                GROUP BY enrollment_id, status
                """,
                (student_id,),
            )
            att_counts: dict[str, dict[str, int]] = {}
            for ar in cur.fetchall():
                bucket = att_counts.setdefault(
                    ar["enrollment_id"],
                    {"presentDays": 0, "absentDays": 0, "leaveDays": 0},
                )
                if ar["status"] == "present":
                    bucket["presentDays"] = int(ar["cnt"])
                elif ar["status"] == "absent":
                    bucket["absentDays"] = int(ar["cnt"])
                elif ar["status"] == "leave":
                    bucket["leaveDays"] = int(ar["cnt"])

        enr_list = [
            {
                "id": e["id"],
                "academicYearId": e["academic_year_id"],
                "academicYearName": e["academic_year_name"],
                "classId": e["class_id"],
                "className": e["class_name"],
                "sectionName": e.get("section_name") or "",
                "rollNo": e["roll_no"],
                "status": e["status"],
                "promotionDecision": e["promotion_decision"],
                "attendanceSummary": att_counts.get(
                    e["id"], {"presentDays": 0, "absentDays": 0, "leaveDays": 0}
                ),
            }
            for e in enrollments
        ]
        return jsonify(
            {
                "success": True,
                "student": {
                    "id": st["id"],
                    "admissionNo": st.get("admission_no") or "",
                    "fullName": st["full_name"],
                    "gender": st["gender"],
                    "guardianName": st.get("guardian_name") or "",
                    "guardianMobile": st.get("guardian_mobile") or "",
                    "admissionDate": to_date_str(st["admission_date"]),
                    "lifecycleStatus": st["lifecycle_status"],
                },
                "enrollments": enr_list,
            }
        )


@management_bp.route("/students", methods=["POST"])
@authenticate_session
@require_principal
def create_student() -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    full_name = str(body.get("fullName") or "").strip()
    roll_no = str(body.get("rollNo") or "").strip()
    class_id = str(body.get("classId") or "").strip()
    section_name = str(body.get("sectionName") or "").strip().upper()
    gender = body.get("gender") if body.get("gender") in ("Male", "Female", "Other") else "Male"
    guardian_name = str(body.get("guardianName") or "").strip()
    guardian_mobile = str(body.get("guardianMobile") or "").strip()
    admission_no = str(body.get("admissionNo") or "").strip()
    ay_id = str(body.get("academicYearId") or "").strip()

    if not full_name or not roll_no or not class_id:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Student fullName, rollNo, and classId are required.",
                }
            ),
            400,
        )

    with get_conn() as conn:
        if not ay_id:
            active_ay = get_active_academic_year(conn)
            if not active_ay:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "No active academic year found. Create or activate one first.",
                        }
                    ),
                    400,
                )
            ay_id = active_ay["id"]

        if not admission_no:
            admission_no = _next_admission_no(conn)

        with conn.cursor() as cur:
            cur.execute("SELECT id, name FROM public.classes WHERE id = %s LIMIT 1", (class_id,))
            cls_row = cur.fetchone()
            if not cls_row:
                return jsonify({"success": False, "error": "Selected class not found."}), 404

            cur.execute(
                "SELECT id FROM public.students WHERE admission_no = %s LIMIT 1",
                (admission_no,),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Admission number "{admission_no}" already exists.',
                        }
                    ),
                    409,
                )

            cur.execute(
                """
                SELECT se.id FROM public.student_enrollments se
                JOIN public.students st ON st.id = se.student_id
                WHERE se.academic_year_id = %s
                  AND se.class_id = %s
                  AND se.section_name = %s
                  AND se.roll_no = %s
                  AND st.lifecycle_status <> 'archived'
                LIMIT 1
                """,
                (ay_id, class_id, section_name, roll_no),
            )
            if cur.fetchone():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Roll No "{roll_no}" is already assigned in this class/section.',
                        }
                    ),
                    409,
                )

            student_id = generate_id("stu")
            enr_id = generate_id("enr")
            adm_date = today_kolkata()
            cur.execute(
                """
                INSERT INTO public.students (
                    id, admission_no, full_name, gender, guardian_name, guardian_mobile,
                    admission_date, admission_academic_year_id, lifecycle_status,
                    created_at, updated_at
                ) VALUES (
                    %s, %s, %s, %s, %s, %s, %s::date, %s, 'active', NOW(), NOW()
                )
                """,
                (
                    student_id,
                    admission_no,
                    full_name,
                    gender,
                    guardian_name,
                    guardian_mobile,
                    adm_date,
                    ay_id,
                ),
            )
            cur.execute(
                """
                INSERT INTO public.student_enrollments (
                    id, student_id, academic_year_id, class_id, section_name, roll_no,
                    status, promotion_decision, enrolled_at, enrolled_by
                ) VALUES (
                    %s, %s, %s, %s, %s, %s, 'active', 'admitted', NOW(), %s
                )
                """,
                (
                    enr_id,
                    student_id,
                    ay_id,
                    class_id,
                    section_name,
                    roll_no,
                    sess["userId"],
                ),
            )

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STUDENT_ADMITTED",
            target_type="student",
            target_id=student_id,
            details=f"Admitted student {full_name} ({admission_no}) to {cls_row['name']} Roll {roll_no}.",
            ip_address=get_client_ip(request),
        )
        return (
            jsonify(
                {
                    "success": True,
                    "student": {
                        "id": student_id,
                        "admissionNo": admission_no,
                        "fullName": full_name,
                        "gender": gender,
                        "guardianName": guardian_name,
                        "guardianMobile": guardian_mobile,
                        "classId": class_id,
                        "sectionName": section_name,
                        "rollNo": roll_no,
                        "enrollmentId": enr_id,
                    },
                }
            ),
            201,
        )


@management_bp.route("/students/<student_id>", methods=["PUT"])
@authenticate_session
@require_principal
def update_student(student_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.students WHERE id = %s LIMIT 1", (student_id,))
            st = cur.fetchone()
            if not st:
                return jsonify({"success": False, "error": "Student not found."}), 404

            full_name = str(body.get("fullName") or st["full_name"]).strip()
            admission_no = str(body["admissionNo"] if "admissionNo" in body else (st.get("admission_no") or "")).strip() or st.get("admission_no")
            gender = body.get("gender") if body.get("gender") in ("Male", "Female", "Other") else st["gender"]
            guardian_name = str(body["guardianName"] if "guardianName" in body else (st.get("guardian_name") or "")).strip()
            guardian_mobile = str(body["guardianMobile"] if "guardianMobile" in body else (st.get("guardian_mobile") or "")).strip()

            if admission_no:
                cur.execute(
                    "SELECT id FROM public.students WHERE id <> %s AND admission_no = %s LIMIT 1",
                    (student_id, admission_no),
                )
                if cur.fetchone():
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": f'Admission number "{admission_no}" is already assigned.',
                            }
                        ),
                        409,
                    )

            cur.execute(
                """
                UPDATE public.students
                SET full_name = %s, admission_no = %s, gender = %s,
                    guardian_name = %s, guardian_mobile = %s, updated_at = NOW()
                WHERE id = %s
                """,
                (full_name, admission_no, gender, guardian_name, guardian_mobile, student_id),
            )

            ay_id = str(body.get("academicYearId") or "").strip()
            if not ay_id:
                active_ay = get_active_academic_year(conn)
                ay_id = active_ay["id"] if active_ay else ""

            if ay_id and body.get("classId") and body.get("rollNo"):
                class_id = str(body["classId"]).strip()
                section_name = str(body.get("sectionName") or "").strip().upper()
                roll_no = str(body["rollNo"]).strip()

                cur.execute(
                    """
                    SELECT se.id FROM public.student_enrollments se
                    JOIN public.students s2 ON s2.id = se.student_id
                    WHERE se.academic_year_id = %s
                      AND se.class_id = %s
                      AND se.section_name = %s
                      AND se.roll_no = %s
                      AND se.student_id <> %s
                      AND s2.lifecycle_status <> 'archived'
                    LIMIT 1
                    """,
                    (ay_id, class_id, section_name, roll_no, student_id),
                )
                if cur.fetchone():
                    return (
                        jsonify(
                            {
                                "success": False,
                                "error": f'Roll No "{roll_no}" is already taken in this class/section.',
                            }
                        ),
                        409,
                    )

                cur.execute(
                    """
                    SELECT id FROM public.student_enrollments
                    WHERE student_id = %s AND academic_year_id = %s
                    LIMIT 1
                    """,
                    (student_id, ay_id),
                )
                existing_enr = cur.fetchone()
                if existing_enr:
                    cur.execute(
                        """
                        UPDATE public.student_enrollments
                        SET class_id = %s, section_name = %s, roll_no = %s
                        WHERE id = %s
                        """,
                        (class_id, section_name, roll_no, existing_enr["id"]),
                    )
                else:
                    enr_id = generate_id("enr")
                    cur.execute(
                        """
                        INSERT INTO public.student_enrollments (
                            id, student_id, academic_year_id, class_id, section_name, roll_no,
                            status, promotion_decision, enrolled_at, enrolled_by
                        ) VALUES (
                            %s, %s, %s, %s, %s, %s, 'active', 'admitted', NOW(), %s
                        )
                        """,
                        (enr_id, student_id, ay_id, class_id, section_name, roll_no, sess["userId"]),
                    )

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STUDENT_UPDATED",
            target_type="student",
            target_id=student_id,
            details=f"Updated student profile {full_name}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": "Student updated."})


@management_bp.route("/students/<student_id>/status", methods=["POST"])
@authenticate_session
@require_principal
def update_student_status(student_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    next_status = str(body.get("status") or "").strip()
    if next_status not in ("active", "inactive", "transferred", "dropped"):
        return jsonify({"success": False, "error": "Invalid student lifecycle status."}), 400

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.students WHERE id = %s LIMIT 1", (student_id,))
            st = cur.fetchone()
            if not st:
                return jsonify({"success": False, "error": "Student not found."}), 404
            cur.execute(
                "UPDATE public.students SET lifecycle_status = %s, updated_at = NOW() WHERE id = %s",
                (next_status, student_id),
            )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STUDENT_STATUS_UPDATED",
            target_type="student",
            target_id=student_id,
            details=f"Changed {st['full_name']} status to {next_status}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "status": next_status})


@management_bp.route("/students/<student_id>/archive", methods=["POST"])
@authenticate_session
@require_principal
def archive_student(student_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.students WHERE id = %s LIMIT 1", (student_id,))
            st = cur.fetchone()
            if not st:
                return jsonify({"success": False, "error": "Student not found."}), 404
            cur.execute(
                """
                UPDATE public.students
                SET lifecycle_status = 'archived', archived_at = NOW(), archived_by = %s, updated_at = NOW()
                WHERE id = %s
                """,
                (sess["userId"], student_id),
            )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STUDENT_ARCHIVED",
            target_type="student",
            target_id=student_id,
            details=f"Archived student {st['full_name']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Archived "{st["full_name"]}".'})


@management_bp.route("/students/<student_id>/restore", methods=["POST"])
@authenticate_session
@require_principal
def restore_student(student_id: str) -> Any:
    sess = g.session
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.students WHERE id = %s LIMIT 1", (student_id,))
            st = cur.fetchone()
            if not st:
                return jsonify({"success": False, "error": "Student not found."}), 404
            cur.execute(
                """
                UPDATE public.students
                SET lifecycle_status = 'active', archived_at = NULL, archived_by = NULL, updated_at = NOW()
                WHERE id = %s
                """,
                (student_id,),
            )
        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STUDENT_RESTORED",
            target_type="student",
            target_id=student_id,
            details=f"Restored student {st['full_name']} to active status.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Restored "{st["full_name"]}".'})


@management_bp.route("/students/<student_id>", methods=["DELETE"])
@authenticate_session
@require_principal
def delete_student(student_id: str) -> Any:
    sess = g.session
    body = request.get_json(silent=True) or {}
    confirmation_input = str(body.get("confirmationInput") or "").strip()

    with get_conn() as conn:
        if not _require_recent_reauth(conn, sess):
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Re-authentication required before permanent deletion.",
                    }
                ),
                403,
            )

        with conn.cursor() as cur:
            cur.execute("SELECT * FROM public.students WHERE id = %s LIMIT 1", (student_id,))
            st = cur.fetchone()
            if not st:
                return jsonify({"success": False, "error": "Student not found."}), 404

            if confirmation_input != st["full_name"].strip():
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": f'Confirmation failed: type "{st["full_name"]}" exactly.',
                        }
                    ),
                    400,
                )

            cur.execute("DELETE FROM public.student_attendance WHERE student_id = %s", (student_id,))
            cur.execute("DELETE FROM public.student_enrollments WHERE student_id = %s", (student_id,))
            cur.execute("DELETE FROM public.students WHERE id = %s", (student_id,))

        write_audit_log(
            conn,
            user_id=sess["userId"],
            user_name=sess["userName"],
            user_role=sess["role"],
            action="STUDENT_DELETED",
            target_type="student",
            target_id=student_id,
            details=f"Permanently deleted student {st['full_name']}.",
            ip_address=get_client_ip(request),
        )
        return jsonify({"success": True, "message": f'Permanently deleted "{st["full_name"]}".'})
