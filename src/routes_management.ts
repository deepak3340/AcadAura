import type { Request, Response, Router } from 'express';
import {
  authenticateSession,
  getClientIp,
  requirePrincipal,
  requireRecentReauth,
} from './auth.js';
import { buildRegisterWorkbook } from './excel.js';
import {
  checkCalendarDay,
  computePayableContribution,
  getActiveAcademicYear,
  getAttendanceLock,
  isTeacherAssignedOnDate,
  lockKey,
  policyFromSettings,
  serializeAcademicYear,
  serializeSchool,
  store,
  writeAuditLog,
  type ClassRecord,
} from './store.js';
import {
  enumerateDatesBetween,
  generateId,
  generateStaffUid,
  getDatesInMonth,
  hashPassword,
  isValidDateStr,
  rollCompare,
  toDateStr,
  toIso,
  todayKolkata,
  validatePasswordStrength,
} from './utils.js';

const STUDENT_CODES: Record<string, string> = {
  present: 'P',
  absent: 'A',
  leave: 'L',
  not_marked: 'NM',
};

const STAFF_CODES: Record<string, string> = {
  present: 'P',
  absent: 'A',
  paid_leave: 'PL',
  unpaid_leave: 'UL',
  half_day_present: 'HDP',
  half_day_paid_leave: 'HDPL',
  half_day_unpaid_leave: 'HDUL',
  not_marked: 'NM',
};

function serializeClass(cls: ClassRecord, studentCount = 0) {
  const secs = Array.from(store.sections.values())
    .filter((s) => s.classId === cls.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    id: cls.id,
    name: cls.name,
    room: cls.room || '',
    displayOrder: cls.displayOrder || 0,
    status: cls.status,
    sections: secs.filter((s) => s.status === 'active').map((s) => s.name),
    sectionRecords: secs.map((s) => ({
      id: s.id,
      classId: s.classId,
      name: s.name,
      status: s.status,
    })),
    studentCount,
    createdAt: toIso(cls.createdAt),
    archivedAt: toIso(cls.archivedAt),
  };
}

function nextAdmissionNo(): string {
  let maxNum = 1000;
  for (const st of store.students.values()) {
    const m = String(st.admissionNo || '').match(/(\d+)$/);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return `ADM-${todayKolkata().slice(0, 4)}-${maxNum + 1}`;
}

function safeFilename(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'AcadAura_Report.xlsx';
}

function buildStudentReport(query: Record<string, unknown>) {
  const today = todayKolkata();
  const [curY, curM] = today.split('-').map(Number);
  const ayId = String(query.academicYearId || '').trim();
  const mode = String(query.mode || 'monthly').trim();
  const classId = String(query.classId || '').trim();
  const sectionName = String(query.sectionName || 'all').trim();
  const dateStr = String(query.date || today).trim();
  const year = Number(query.year || curY);
  const month = Number(query.month || curM);

  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return { status: 400, payload: { success: false, error: 'Invalid year or month.' } };
  }
  if (!ayId || !classId) {
    return { status: 400, payload: { success: false, error: 'academicYearId and classId are required.' } };
  }
  if (!['daily', 'monthly', 'annual'].includes(mode)) {
    return { status: 400, payload: { success: false, error: 'mode must be daily, monthly, or annual.' } };
  }

  const ay = store.academicYears.get(ayId);
  if (!ay) return { status: 404, payload: { success: false, error: 'Academic year not found.' } };
  const cls = store.classes.get(classId);
  if (!cls) return { status: 404, payload: { success: false, error: 'Class not found.' } };

  let dates: string[] = [];
  if (mode === 'daily') {
    if (!isValidDateStr(dateStr)) {
      return { status: 400, payload: { success: false, error: 'Valid date is required.' } };
    }
    dates = [dateStr];
  } else if (mode === 'monthly') {
    if (month < 1 || month > 12) {
      return { status: 400, payload: { success: false, error: 'Month must be 1..12.' } };
    }
    dates = getDatesInMonth(year, month);
  } else {
    const start = toDateStr(ay.startDate);
    const end = today < toDateStr(ay.endDate) ? today : toDateStr(ay.endDate);
    dates = start <= end ? enumerateDatesBetween(start, end, 400) : [];
  }

  const enrollments = Array.from(store.enrollments.values())
    .filter((e) => {
      if (e.academicYearId !== ayId || e.classId !== classId) return false;
      if (sectionName && sectionName !== 'all' && e.sectionName !== sectionName) return false;
      const st = store.students.get(e.studentId);
      return Boolean(st && st.lifecycleStatus !== 'archived');
    })
    .map((e) => {
      const st = store.students.get(e.studentId)!;
      return {
        enrollmentId: e.id,
        studentId: e.studentId,
        rollNo: e.rollNo,
        sectionName: e.sectionName || '',
        studentName: st.fullName,
        admissionNo: st.admissionNo || '',
      };
    })
    .sort(
      (a, b) =>
        a.sectionName.localeCompare(b.sectionName) ||
        rollCompare(a.rollNo, b.rollNo) ||
        a.studentName.localeCompare(b.studentName),
    );

  const calByDate = new Map<string, ReturnType<typeof checkCalendarDay>>();
  let workingDaysCount = 0;
  for (const d of dates) {
    const cal = checkCalendarDay(d, 'student');
    calByDate.set(d, cal);
    if (d <= today && cal.isWorkingDay) workingDaysCount += 1;
  }

  const rows = enrollments.map((e) => {
    let presentDays = 0;
    let absentDays = 0;
    let leaveDays = 0;
    let notMarkedDays = 0;
    const dayCodes: Record<string, string> = {};
    let note = '';

    for (const d of dates) {
      const rec = store.studentAttendance.get(`${e.enrollmentId}:${d}`);
      const cal = calByDate.get(d)!;
      if (d > today) {
        dayCodes[d] = '-';
      } else if (!cal.isWorkingDay) {
        dayCodes[d] = 'H';
      } else {
        const stVal = rec?.status || 'not_marked';
        dayCodes[d] = STUDENT_CODES[stVal] || 'NM';
        if (stVal === 'present') presentDays += 1;
        else if (stVal === 'absent') absentDays += 1;
        else if (stVal === 'leave') leaveDays += 1;
        else notMarkedDays += 1;
      }
      if (mode === 'daily' && rec) note = rec.note || '';
    }

    const attendancePercentage = workingDaysCount ? Number(((presentDays / workingDaysCount) * 100).toFixed(1)) : 0;
    return {
      studentId: e.studentId,
      enrollmentId: e.enrollmentId,
      admissionNo: e.admissionNo,
      rollNo: e.rollNo,
      studentName: e.studentName,
      sectionName: e.sectionName,
      presentDays,
      absentDays,
      leaveDays,
      notMarkedDays,
      workingDays: workingDaysCount,
      attendancePercentage,
      dayCodes,
      note,
    };
  });

  return {
    status: 200,
    payload: {
      success: true,
      mode,
      academicYear: { id: ay.id, name: ay.name },
      classRecord: { id: cls.id, name: cls.name },
      sectionName,
      dates,
      year,
      month,
      date: dateStr,
      workingDaysCount,
      rows,
    },
  };
}

function buildStaffReport(query: Record<string, unknown>) {
  const today = todayKolkata();
  const [curY, curM] = today.split('-').map(Number);
  const mode = String(query.mode || 'monthly').trim();
  const staffId = String(query.staffId || 'all').trim();
  const dateStr = String(query.date || today).trim();
  const year = Number(query.year || curY);
  const month = Number(query.month || curM);

  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return { status: 400, payload: { success: false, error: 'Invalid year or month.' } };
  }
  if (!['daily', 'monthly'].includes(mode)) {
    return { status: 400, payload: { success: false, error: 'mode must be daily or monthly.' } };
  }

  let dates: string[] = [];
  if (mode === 'daily') {
    if (!isValidDateStr(dateStr)) {
      return { status: 400, payload: { success: false, error: 'Valid date is required.' } };
    }
    dates = [dateStr];
  } else {
    if (month < 1 || month > 12) {
      return { status: 400, payload: { success: false, error: 'Month must be 1..12.' } };
    }
    dates = getDatesInMonth(year, month);
  }

  const policy = policyFromSettings(store.schoolSettings);
  const staffList = Array.from(store.users.values())
    .filter((u) => u.role === 'staff' && (staffId !== 'all' ? u.id === staffId : u.status === 'active'))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));

  const calByDate = new Map<string, ReturnType<typeof checkCalendarDay>>();
  let workingDaysCount = 0;
  for (const d of dates) {
    const cal = checkCalendarDay(d, 'staff');
    calByDate.set(d, cal);
    if (d <= today && cal.isWorkingDay) workingDaysCount += 1;
  }

  const rows = staffList.map((st) => {
    const counts = {
      presentDays: 0,
      absentDays: 0,
      paidLeaveDays: 0,
      unpaidLeaveDays: 0,
      halfDayPresentDays: 0,
      halfDayPaidLeaveDays: 0,
      halfDayUnpaidLeaveDays: 0,
      notMarkedDays: 0,
    };
    let payableDays = 0;
    const dayCodes: Record<string, string> = {};
    let remarks = '';

    for (const d of dates) {
      const rec = store.staffAttendance.get(`${st.id}:${d}`);
      const cal = calByDate.get(d)!;
      if (d > today) {
        dayCodes[d] = '-';
      } else if (!cal.isWorkingDay) {
        dayCodes[d] = rec ? STAFF_CODES[rec.status] || 'H' : 'H';
      } else {
        const stVal = rec?.status || 'not_marked';
        dayCodes[d] = STAFF_CODES[stVal] || 'NM';
        if (stVal === 'present') counts.presentDays += 1;
        else if (stVal === 'absent') counts.absentDays += 1;
        else if (stVal === 'paid_leave') counts.paidLeaveDays += 1;
        else if (stVal === 'unpaid_leave') counts.unpaidLeaveDays += 1;
        else if (stVal === 'half_day_present') counts.halfDayPresentDays += 1;
        else if (stVal === 'half_day_paid_leave') counts.halfDayPaidLeaveDays += 1;
        else if (stVal === 'half_day_unpaid_leave') counts.halfDayUnpaidLeaveDays += 1;
        else counts.notMarkedDays += 1;
      }

      if (d <= today && cal.isWorkingDay && rec) {
        payableDays += computePayableContribution(rec.status, policy);
      }
      if (mode === 'daily' && rec) remarks = rec.remarks || '';
    }

    return {
      staffId: st.id,
      uid: st.uid,
      fullName: st.fullName,
      designation: st.designation || 'Teacher',
      workingDays: workingDaysCount,
      ...counts,
      payableDays: Number(payableDays.toFixed(2)),
      dayCodes,
      remarks,
    };
  });

  const policyDisclaimer =
    `Payable-day calculations reflect school attendance policy weights only ` +
    `(Paid Leave=${policy.paidLeaveWeight}, Unpaid Leave=${policy.unpaidLeaveWeight}, ` +
    `Half-Day Present=${policy.halfDayPresentWeight}). Not salary/payroll processing.`;

  return {
    status: 200,
    payload: {
      success: true,
      mode,
      dates,
      year,
      month,
      date: dateStr,
      workingDaysCount,
      policyDisclaimer,
      rows,
    },
  };
}

export function registerDomainRoutes(api: Router): void {
  // ---------------- DASHBOARDS ----------------
  api.get('/dashboard/principal', authenticateSession, requirePrincipal, (_req: Request, res: Response) => {
    const today = todayKolkata();
    const activeAy = getActiveAcademicYear();
    const studentCal = checkCalendarDay(today, 'student');
    const staffCal = checkCalendarDay(today, 'staff');
    const classes = Array.from(store.classes.values())
      .filter((c) => c.status === 'active')
      .sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name));

    let totalStudents = 0;
    let presentToday = 0;
    let absentToday = 0;
    let leaveToday = 0;

    const classProgress = classes.map((cls) => {
      let clsTotal = 0;
      let pCnt = 0;
      let aCnt = 0;
      let lCnt = 0;

      if (activeAy) {
        for (const enr of store.enrollments.values()) {
          if (enr.academicYearId !== activeAy.id || enr.classId !== cls.id || enr.status !== 'active') continue;
          const stu = store.students.get(enr.studentId);
          if (!stu || stu.lifecycleStatus !== 'active') continue;
          clsTotal += 1;
          const att = store.studentAttendance.get(`${enr.id}:${today}`);
          if (att?.status === 'present') pCnt += 1;
          else if (att?.status === 'absent') aCnt += 1;
          else if (att?.status === 'leave') lCnt += 1;
        }
      }

      const markedCount = pCnt + aCnt + lCnt;
      totalStudents += clsTotal;
      presentToday += pCnt;
      absentToday += aCnt;
      leaveToday += lCnt;

      const isLocked = Array.from(store.attendanceLocks.values()).some(
        (l) =>
          l.scope === 'student' &&
          l.academicYearId === (activeAy?.id || null) &&
          l.classId === cls.id &&
          l.lockDate === today &&
          l.isLocked,
      );

      return {
        classId: cls.id,
        className: cls.name,
        totalStudents: clsTotal,
        presentCount: pCnt,
        absentCount: aCnt,
        leaveCount: lCnt,
        markedCount,
        notMarkedCount: Math.max(0, clsTotal - markedCount),
        isLocked,
      };
    });

    const activeStaff = Array.from(store.users.values()).filter((u) => u.role === 'staff' && u.status === 'active');
    const staffCounts = {
      present: 0,
      absent: 0,
      paid_leave: 0,
      unpaid_leave: 0,
      half_day_present: 0,
      half_day_paid_leave: 0,
      half_day_unpaid_leave: 0,
    };
    for (const st of activeStaff) {
      const rec = store.staffAttendance.get(`${st.id}:${today}`);
      if (rec && rec.status in staffCounts) {
        staffCounts[rec.status as keyof typeof staffCounts] += 1;
      }
    }
    const markedStaff = Object.values(staffCounts).reduce((a, b) => a + b, 0);

    res.json({
      success: true,
      today,
      activeAcademicYear: serializeAcademicYear(activeAy),
      calendar: { student: studentCal, staff: staffCal },
      students: {
        totalActive: totalStudents,
        presentToday,
        absentToday,
        leaveToday,
        notMarkedToday: Math.max(0, totalStudents - (presentToday + absentToday + leaveToday)),
      },
      staff: {
        totalActiveStaff: activeStaff.length,
        present: staffCounts.present,
        absent: staffCounts.absent,
        paidLeave: staffCounts.paid_leave,
        unpaidLeave: staffCounts.unpaid_leave,
        halfDayPresent: staffCounts.half_day_present,
        halfDayPaidLeave: staffCounts.half_day_paid_leave,
        halfDayUnpaidLeave: staffCounts.half_day_unpaid_leave,
        notMarked: Math.max(0, activeStaff.length - markedStaff),
      },
      classProgress,
      recentAuditLogs: store.auditLogs.slice(0, 10).map((l) => ({
        action: l.action,
        details: l.details,
        timestamp: toIso(l.timestamp),
        userName: l.userName,
        userRole: l.userRole,
      })),
      archivedCounts: {
        classes: Array.from(store.classes.values()).filter((c) => c.status === 'archived').length,
        staff: Array.from(store.users.values()).filter((u) => u.role === 'staff' && u.status === 'archived').length,
        students: Array.from(store.students.values()).filter((s) => s.lifecycleStatus === 'archived').length,
      },
    });
  });

  api.get('/dashboard/teacher', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const today = todayKolkata();
    const [curYear, curMonth] = today.split('-').map(Number);
    const activeAy = getActiveAcademicYear();
    const studentCal = checkCalendarDay(today, 'student');
    const staffCal = checkCalendarDay(today, 'staff');
    const policy = policyFromSettings(store.schoolSettings);

    const assignments = Array.from(store.teacherAssignments.values()).filter((ta) => {
      const cls = store.classes.get(ta.classId);
      return (
        ta.teacherId === sess.userId &&
        ta.isActive &&
        cls?.status === 'active' &&
        ta.effectiveFrom <= today &&
        (!ta.effectiveTo || ta.effectiveTo >= today)
      );
    });

    const assignedClasses = assignments.map((a) => {
      const cls = store.classes.get(a.classId)!;
      const sec = a.sectionName || '';
      let stuTotal = 0;
      let p = 0;
      let ab = 0;
      let l = 0;

      if (activeAy) {
        for (const enr of store.enrollments.values()) {
          if (enr.academicYearId !== activeAy.id || enr.classId !== cls.id || enr.status !== 'active') continue;
          if (sec && enr.sectionName !== sec) continue;
          const stu = store.students.get(enr.studentId);
          if (!stu || stu.lifecycleStatus !== 'active') continue;
          stuTotal += 1;
          const att = store.studentAttendance.get(`${enr.id}:${today}`);
          if (att?.status === 'present') p += 1;
          else if (att?.status === 'absent') ab += 1;
          else if (att?.status === 'leave') l += 1;
        }
      }

      const lock = activeAy
        ? getAttendanceLock({
            scope: 'student',
            lockDate: today,
            academicYearId: activeAy.id,
            classId: cls.id,
            sectionName: sec,
          })
        : null;

      return {
        assignmentId: a.id,
        classId: cls.id,
        className: cls.name,
        sectionName: sec,
        effectiveFrom: toDateStr(a.effectiveFrom),
        effectiveTo: a.effectiveTo ? toDateStr(a.effectiveTo) : null,
        totalStudents: stuTotal,
        presentCount: p,
        absentCount: ab,
        leaveCount: l,
        markedCount: p + ab + l,
        isLocked: Boolean(lock?.isLocked),
      };
    });

    let workingDays = 0;
    let payableDays = 0;
    for (const d of getDatesInMonth(curYear, curMonth)) {
      if (d > today) continue;
      if (checkCalendarDay(d, 'staff').isWorkingDay) workingDays += 1;
      const rec = store.staffAttendance.get(`${sess.userId}:${d}`);
      if (rec) payableDays += computePayableContribution(rec.status, policy);
    }

    res.json({
      success: true,
      today,
      activeAcademicYear: serializeAcademicYear(activeAy),
      calendar: { student: studentCal, staff: staffCal },
      assignedClasses,
      myAttendanceToday: store.staffAttendance.get(`${sess.userId}:${today}`)?.status || 'not_marked',
      myMonthlySummary: { workingDays, payableDays: Number(payableDays.toFixed(2)) },
    });
  });

  // ---------------- ACADEMIC YEARS ----------------
  api.get('/academic-years', authenticateSession, (_req: Request, res: Response) => {
    const years = Array.from(store.academicYears.values())
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map(serializeAcademicYear);
    res.json({
      success: true,
      academicYears: years,
      activeAcademicYear: serializeAcademicYear(getActiveAcademicYear()),
    });
  });

  api.post('/academic-years', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const name = String(body.name || '').trim();
    const startDate = String(body.startDate || '').trim();
    const endDate = String(body.endDate || '').trim();
    const notes = String(body.notes || '').trim();

    if (!name || !isValidDateStr(startDate) || !isValidDateStr(endDate)) {
      res.status(400).json({ success: false, error: 'Academic year name, valid startDate, and valid endDate are required.' });
      return;
    }
    if (startDate >= endDate) {
      res.status(400).json({ success: false, error: 'Start date must be earlier than end date.' });
      return;
    }
    for (const y of store.academicYears.values()) {
      if (y.name.toLowerCase() === name.toLowerCase()) {
        res.status(409).json({ success: false, error: `Academic year "${name}" already exists.` });
        return;
      }
    }

    const ayId = generateId('ay');
    const created = {
      id: ayId,
      name,
      startDate,
      endDate,
      status: 'upcoming' as const,
      notes,
      createdAt: new Date().toISOString(),
    };
    store.academicYears.set(ayId, created);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'ACADEMIC_YEAR_CREATED',
      targetType: 'academic_year',
      targetId: ayId,
      details: `Created academic year ${name} (${startDate} to ${endDate}).`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ success: true, academicYear: serializeAcademicYear(created) });
  });

  api.post('/academic-years/:id/activate', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const target = store.academicYears.get(String(req.params.id));
    if (!target) {
      res.status(404).json({ success: false, error: 'Academic year not found.' });
      return;
    }
    if (target.status === 'active') {
      res.json({ success: true, academicYear: serializeAcademicYear(target), message: `Academic year "${target.name}" is already active.` });
      return;
    }
    if (target.status === 'closed') {
      res.status(409).json({ success: false, error: 'Closed academic years cannot be re-activated.' });
      return;
    }
    const now = new Date().toISOString();
    for (const y of store.academicYears.values()) {
      if (y.status === 'active') {
        y.status = 'closed';
        y.closedAt = now;
        y.closedBy = sess.userId;
      }
    }
    target.status = 'active';
    target.activatedAt = now;
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'ACADEMIC_YEAR_ACTIVATED',
      targetType: 'academic_year',
      targetId: target.id,
      details: `Activated academic year ${target.name}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, academicYear: serializeAcademicYear(target), message: `Activated academic year "${target.name}".` });
  });

  api.post('/academic-years/:id/close', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const target = store.academicYears.get(String(req.params.id));
    if (!target) {
      res.status(404).json({ success: false, error: 'Academic year not found.' });
      return;
    }
    if (target.status !== 'closed') {
      target.status = 'closed';
      target.closedAt = new Date().toISOString();
      target.closedBy = sess.userId;
      writeAuditLog({
        userId: sess.userId,
        userName: sess.userName,
        userRole: sess.role,
        action: 'ACADEMIC_YEAR_CLOSED',
        targetType: 'academic_year',
        targetId: target.id,
        details: `Closed academic year ${target.name}.`,
        ipAddress: getClientIp(req),
      });
    }
    res.json({ success: true, academicYear: serializeAcademicYear(target), message: `Closed academic year "${target.name}".` });
  });

  // ---------------- PROMOTIONS ----------------
  api.get('/promotions/candidates', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sourceYearId = String(req.query.sourceYearId || '').trim();
    const targetYearId = String(req.query.targetYearId || '').trim();
    const classId = String(req.query.classId || '').trim();
    if (!sourceYearId || !targetYearId) {
      res.status(400).json({ success: false, error: 'sourceYearId and targetYearId are required.' });
      return;
    }

    const targetByStudent = new Map<string, (typeof store.enrollments extends Map<string, infer V> ? V : never)>();
    for (const enr of store.enrollments.values()) {
      if (enr.academicYearId === targetYearId) targetByStudent.set(enr.studentId, enr);
    }

    const candidates = Array.from(store.enrollments.values())
      .filter((se) => {
        if (se.academicYearId !== sourceYearId) return false;
        if (classId && classId !== 'all' && se.classId !== classId) return false;
        const stu = store.students.get(se.studentId);
        return Boolean(stu && stu.lifecycleStatus !== 'archived');
      })
      .map((se) => {
        const stu = store.students.get(se.studentId)!;
        const srcCls = store.classes.get(se.classId);
        const te = targetByStudent.get(se.studentId);
        const tgtCls = te ? store.classes.get(te.classId) : undefined;
        return {
          studentId: se.studentId,
          studentName: stu.fullName,
          admissionNo: stu.admissionNo || '',
          lifecycleStatus: stu.lifecycleStatus,
          sourceEnrollmentId: se.id,
          sourceClassId: se.classId,
          sourceClassName: srcCls?.name || '',
          sourceSectionName: se.sectionName || '',
          sourceRollNo: se.rollNo,
          sourceStatus: se.status,
          alreadyEnrolledInTarget: Boolean(te || se.status === 'transferred' || se.status === 'dropped'),
          targetEnrollment: te
            ? {
                classId: te.classId,
                className: tgtCls?.name || '',
                sectionName: te.sectionName || '',
                rollNo: te.rollNo,
                decision: te.promotionDecision,
              }
            : null,
        };
      })
      .sort((a, b) => a.sourceClassName.localeCompare(b.sourceClassName) || rollCompare(a.sourceRollNo, b.sourceRollNo));

    res.json({ success: true, candidates });
  });

  api.post('/promotions/execute', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const sourceYearId = String(body.sourceYearId || '').trim();
    const targetYearId = String(body.targetYearId || '').trim();
    const decisions = Array.isArray(body.decisions) ? body.decisions : [];
    const confirmed = Boolean(body.confirmed);

    if (!sourceYearId || !targetYearId || sourceYearId === targetYearId) {
      res.status(400).json({ success: false, error: 'Distinct sourceYearId and targetYearId are required.' });
      return;
    }
    if (decisions.length === 0) {
      res.status(400).json({ success: false, error: 'Select at least one student promotion decision.' });
      return;
    }
    if (!confirmed) {
      res.status(400).json({ success: false, error: 'Explicit Principal confirmation is required.' });
      return;
    }
    const srcAy = store.academicYears.get(sourceYearId);
    const tgtAy = store.academicYears.get(targetYearId);
    if (!srcAy || !tgtAy) {
      res.status(404).json({ success: false, error: 'Source or target academic year not found.' });
      return;
    }
    if (tgtAy.status === 'closed') {
      res.status(409).json({ success: false, error: 'Cannot promote into a closed academic year.' });
      return;
    }

    let promoted = 0;
    let repeated = 0;
    let transferred = 0;
    let dropped = 0;

    for (const rawItem of decisions) {
      const item = (rawItem || {}) as Record<string, unknown>;
      const studentId = String(item.studentId || '').trim();
      const decision = String(item.decision || '').trim();
      if (!['promoted', 'repeated', 'transferred', 'dropped'].includes(decision)) {
        res.status(400).json({ success: false, error: `Invalid promotion decision: ${decision}` });
        return;
      }

      const srcEnr = Array.from(store.enrollments.values()).find(
        (e) => e.studentId === studentId && e.academicYearId === sourceYearId,
      );
      if (!srcEnr) {
        res.status(404).json({ success: false, error: `Source enrollment not found for student ${studentId}.` });
        return;
      }
      const alreadyTarget = Array.from(store.enrollments.values()).find(
        (e) => e.studentId === studentId && e.academicYearId === targetYearId,
      );
      if (alreadyTarget) {
        res.status(409).json({ success: false, error: `Student ${studentId} is already enrolled in the target academic year.` });
        return;
      }

      const remarks = String(item.remarks || '').trim();
      if (decision === 'transferred' || decision === 'dropped') {
        srcEnr.status = decision;
        srcEnr.remarks = remarks;
        const stu = store.students.get(studentId);
        if (stu) {
          stu.lifecycleStatus = decision;
          stu.updatedAt = new Date().toISOString();
        }
        if (decision === 'transferred') transferred += 1;
        else dropped += 1;
        continue;
      }

      const targetClassId =
        decision === 'repeated' ? srcEnr.classId : String(item.targetClassId || '').trim();
      if (!store.classes.has(targetClassId)) {
        res.status(400).json({ success: false, error: 'Target class not found for promoted student.' });
        return;
      }
      const targetSectionName = String(
        decision === 'repeated' && item.targetSectionName === undefined
          ? srcEnr.sectionName
          : item.targetSectionName || '',
      )
        .trim()
        .toUpperCase();
      const targetRollNo = String(item.targetRollNo || srcEnr.rollNo).trim();
      if (!targetRollNo) {
        res.status(400).json({ success: false, error: 'Target roll number is required.' });
        return;
      }

      srcEnr.status = decision === 'repeated' ? 'repeated' : 'completed';
      const newId = generateId('enr');
      store.enrollments.set(newId, {
        id: newId,
        studentId,
        academicYearId: targetYearId,
        classId: targetClassId,
        sectionName: targetSectionName,
        rollNo: targetRollNo,
        status: 'active',
        promotionDecision: decision as 'promoted' | 'repeated',
        previousEnrollmentId: srcEnr.id,
        remarks,
        enrolledAt: new Date().toISOString(),
        enrolledBy: sess.userId,
      });

      if (decision === 'promoted') promoted += 1;
      else repeated += 1;
    }

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'PROMOTION_EXECUTED',
      targetType: 'academic_year',
      targetId: targetYearId,
      details: `Processed ${decisions.length} promotion decision(s): Promoted=${promoted}, Repeated=${repeated}, Transferred=${transferred}, Dropped=${dropped}.`,
      ipAddress: getClientIp(req),
    });

    res.json({
      success: true,
      summary: { promoted, repeated, transferred, dropped },
      message: `Committed ${decisions.length} promotion decision(s) cleanly. Historical class/attendance records preserved.`,
    });
  });

  // ---------------- CLASSES & SECTIONS ----------------
  api.get('/classes', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const includeInactive = req.query.includeInactive === 'true';
    const activeAy = getActiveAcademicYear();
    const today = todayKolkata();

    let list = Array.from(store.classes.values())
      .filter((c) => (includeInactive && sess.role === 'principal' ? c.status !== 'archived' : c.status === 'active'))
      .sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name));

    if (sess.role === 'staff') {
      const allowedIds = new Set(
        Array.from(store.teacherAssignments.values())
          .filter(
            (ta) =>
              ta.teacherId === sess.userId &&
              ta.isActive &&
              ta.effectiveFrom <= today &&
              (!ta.effectiveTo || ta.effectiveTo >= today),
          )
          .map((ta) => ta.classId),
      );
      list = list.filter((c) => allowedIds.has(c.id));
    }

    const serialized = list.map((cls) => {
      let stuCount = 0;
      if (activeAy) {
        for (const enr of store.enrollments.values()) {
          if (enr.academicYearId === activeAy.id && enr.classId === cls.id && enr.status === 'active') {
            const stu = store.students.get(enr.studentId);
            if (stu && stu.lifecycleStatus === 'active') stuCount += 1;
          }
        }
      }
      return serializeClass(cls, stuCount);
    });

    res.json({ success: true, classes: serialized });
  });

  api.post('/classes', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const name = String(body.name || '').trim();
    const room = String(body.room || '').trim();
    const displayOrder = Number(body.displayOrder || 0);
    const rawSections = Array.isArray(body.sections) ? body.sections : [];

    if (!name) {
      res.status(400).json({ success: false, error: 'Class name is required.' });
      return;
    }
    for (const c of store.classes.values()) {
      if (c.name.toLowerCase() === name.toLowerCase()) {
        res.status(409).json({ success: false, error: `Class "${name}" already exists.` });
        return;
      }
    }

    const clsId = generateId('cls');
    const now = new Date().toISOString();
    const cls: ClassRecord = {
      id: clsId,
      name,
      room,
      displayOrder: Number.isFinite(displayOrder) ? displayOrder : 0,
      status: 'active',
      createdAt: now,
      archivedAt: null,
      archivedBy: null,
    };
    store.classes.set(clsId, cls);

    const uniqueSecs: string[] = [];
    for (const s of rawSections) {
      const cleaned = String(s || '').trim().toUpperCase();
      if (cleaned && !uniqueSecs.includes(cleaned)) uniqueSecs.push(cleaned);
    }
    for (const secName of uniqueSecs) {
      const secId = generateId('sec');
      store.sections.set(secId, {
        id: secId,
        classId: clsId,
        name: secName,
        status: 'active',
        createdAt: now,
      });
    }

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'CLASS_CREATED',
      targetType: 'class',
      targetId: clsId,
      details: `Created class ${name} with sections: ${uniqueSecs.join(', ') || 'Single Batch'}.`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ success: true, classRecord: serializeClass(cls, 0) });
  });

  api.put('/classes/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const cls = store.classes.get(String(req.params.id));
    if (!cls) {
      res.status(404).json({ success: false, error: 'Class not found.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const name = String(body.name || cls.name).trim();
    const room = 'room' in body ? String(body.room || '').trim() : cls.room;
    const displayOrder =
      'displayOrder' in body && body.displayOrder !== null && body.displayOrder !== undefined
        ? Number(body.displayOrder)
        : cls.displayOrder;
    const status = body.status === 'active' || body.status === 'inactive' ? body.status : cls.status;

    for (const other of store.classes.values()) {
      if (other.id !== cls.id && other.name.toLowerCase() === name.toLowerCase()) {
        res.status(409).json({ success: false, error: `Another class named "${name}" already exists.` });
        return;
      }
    }

    cls.name = name;
    cls.room = room;
    cls.displayOrder = Number.isFinite(displayOrder) ? displayOrder : cls.displayOrder;
    cls.status = status;

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'CLASS_UPDATED',
      targetType: 'class',
      targetId: cls.id,
      details: `Updated class ${cls.name}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, classRecord: serializeClass(cls) });
  });

  api.post('/classes/:id/sections', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const cls = store.classes.get(String(req.params.id));
    if (!cls) {
      res.status(404).json({ success: false, error: 'Class not found.' });
      return;
    }
    const secName = String((req.body as Record<string, unknown>)?.name || '').trim().toUpperCase();
    if (!secName) {
      res.status(400).json({ success: false, error: 'Section name is required.' });
      return;
    }
    for (const s of store.sections.values()) {
      if (s.classId === cls.id && s.name.toUpperCase() === secName) {
        res.status(409).json({ success: false, error: `Section "${secName}" already exists in ${cls.name}.` });
        return;
      }
    }
    const secId = generateId('sec');
    const sec = {
      id: secId,
      classId: cls.id,
      name: secName,
      status: 'active' as const,
      createdAt: new Date().toISOString(),
    };
    store.sections.set(secId, sec);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'SECTION_CREATED',
      targetType: 'section',
      targetId: secId,
      details: `Added section ${secName} to ${cls.name}.`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ success: true, section: sec });
  });

  api.put('/sections/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const sec = store.sections.get(String(req.params.id));
    if (!sec) {
      res.status(404).json({ success: false, error: 'Section not found.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const oldName = sec.name;
    const nextName = String(body.name || oldName).trim().toUpperCase();
    const nextStatus = body.status === 'active' || body.status === 'inactive' ? body.status : sec.status;

    if (nextName !== oldName) {
      for (const other of store.sections.values()) {
        if (other.classId === sec.classId && other.id !== sec.id && other.name.toUpperCase() === nextName) {
          res.status(409).json({ success: false, error: `Section "${nextName}" already exists in this class.` });
          return;
        }
      }
      for (const e of store.enrollments.values()) {
        if (e.classId === sec.classId && e.sectionName === oldName) e.sectionName = nextName;
      }
      for (const a of store.studentAttendance.values()) {
        if (a.classId === sec.classId && a.sectionName === oldName) a.sectionName = nextName;
      }
      for (const ta of store.teacherAssignments.values()) {
        if (ta.classId === sec.classId && ta.sectionName === oldName) ta.sectionName = nextName;
      }
    }

    sec.name = nextName;
    sec.status = nextStatus;
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'SECTION_UPDATED',
      targetType: 'section',
      targetId: sec.id,
      details: `Updated section ${oldName} -> ${nextName} (${nextStatus}).`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, section: sec });
  });

  api.post('/classes/:id/archive', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const cls = store.classes.get(String(req.params.id));
    if (!cls) {
      res.status(404).json({ success: false, error: 'Class not found.' });
      return;
    }
    cls.status = 'archived';
    cls.archivedAt = new Date().toISOString();
    cls.archivedBy = sess.userId;
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'CLASS_ARCHIVED',
      targetType: 'class',
      targetId: cls.id,
      details: `Archived class ${cls.name}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Archived "${cls.name}".` });
  });

  api.post('/classes/:id/restore', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const cls = store.classes.get(String(req.params.id));
    if (!cls) {
      res.status(404).json({ success: false, error: 'Class not found.' });
      return;
    }
    cls.status = 'active';
    cls.archivedAt = null;
    cls.archivedBy = null;
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'CLASS_RESTORED',
      targetType: 'class',
      targetId: cls.id,
      details: `Restored class ${cls.name} to active status.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Restored "${cls.name}".` });
  });

  api.delete('/classes/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    if (!requireRecentReauth(sess)) {
      res.status(403).json({ success: false, error: 'Re-authentication required before permanent deletion.' });
      return;
    }
    const cls = store.classes.get(String(req.params.id));
    if (!cls) {
      res.status(404).json({ success: false, error: 'Class not found.' });
      return;
    }
    const confirmationInput = String((req.body as Record<string, unknown>)?.confirmationInput || '').trim();
    if (confirmationInput !== cls.name.trim()) {
      res.status(400).json({ success: false, error: `Confirmation failed: type "${cls.name}" exactly.` });
      return;
    }
    const enrCnt = Array.from(store.enrollments.values()).filter((e) => e.classId === cls.id).length;
    const attCnt = Array.from(store.studentAttendance.values()).filter((a) => a.classId === cls.id).length;
    if (enrCnt > 0 || attCnt > 0) {
      res.status(409).json({
        success: false,
        error: `Cannot permanently delete "${cls.name}": ${enrCnt} enrollment(s) and ${attCnt} attendance record(s) exist. Archive instead.`,
      });
      return;
    }
    for (const [k, v] of store.attendanceLocks.entries()) if (v.classId === cls.id) store.attendanceLocks.delete(k);
    for (const [k, v] of store.teacherAssignments.entries()) if (v.classId === cls.id) store.teacherAssignments.delete(k);
    for (const [k, v] of store.sections.entries()) if (v.classId === cls.id) store.sections.delete(k);
    store.classes.delete(cls.id);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'CLASS_DELETED',
      targetType: 'class',
      targetId: cls.id,
      details: `Permanently deleted class ${cls.name}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Permanently deleted "${cls.name}".` });
  });

  // ---------------- STAFF ----------------
  api.get('/staff', authenticateSession, requirePrincipal, (_req: Request, res: Response) => {
    const list = Array.from(store.users.values())
      .filter((u) => u.role === 'staff' && u.status !== 'archived')
      .sort((a, b) => a.fullName.localeCompare(b.fullName))
      .map((u) => ({
        id: u.id,
        uid: u.uid,
        mobile: u.mobile,
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        status: u.status,
        gender: u.gender,
        designation: u.designation,
        createdAt: toIso(u.createdAt),
        updatedAt: toIso(u.updatedAt),
      }));
    res.json({ success: true, staff: list });
  });

  api.post('/staff', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const fullName = String(body.fullName || '').trim();
    const mobile = String(body.mobile || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const designation = String(body.designation || 'Teacher').trim() || 'Teacher';
    const gender = body.gender === 'Female' || body.gender === 'Other' ? body.gender : 'Male';
    const password = body.password;

    if (!fullName || !/^\d{10}$/.test(mobile) || !email) {
      res.status(400).json({ success: false, error: 'Full name, 10-digit mobile number, and email are required.' });
      return;
    }
    const weak = validatePasswordStrength(password);
    if (weak) {
      res.status(400).json({ success: false, error: weak });
      return;
    }
    for (const u of store.users.values()) {
      if (u.mobile === mobile || u.email.toLowerCase() === email) {
        res.status(409).json({ success: false, error: 'Another user already uses this mobile number or email.' });
        return;
      }
    }

    const existingUids = new Set(Array.from(store.users.values()).map((u) => u.uid));
    const staffId = generateId('stf');
    const uid = generateStaffUid(existingUids);
    const now = new Date().toISOString();
    const user = {
      id: staffId,
      uid,
      mobile,
      email,
      fullName,
      role: 'staff' as const,
      passwordHash: hashPassword(String(password)),
      status: 'active' as const,
      gender: gender as 'Male' | 'Female' | 'Other',
      designation,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      archivedBy: null,
    };
    store.users.set(staffId, user);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STAFF_CREATED',
      targetType: 'user',
      targetId: staffId,
      details: `Created teacher account ${fullName} (UID: ${uid}).`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({
      success: true,
      staff: {
        id: user.id,
        uid: user.uid,
        mobile: user.mobile,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        status: user.status,
        gender: user.gender,
        designation: user.designation,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
    });
  });

  api.put('/staff/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const target = store.users.get(String(req.params.id));
    if (!target || target.role !== 'staff') {
      res.status(404).json({ success: false, error: 'Teacher not found.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const fullName = String(body.fullName || target.fullName).trim();
    const mobile = String(body.mobile || target.mobile).trim();
    const email = String(body.email || target.email).trim().toLowerCase();
    const designation = String(body.designation || target.designation || 'Teacher').trim() || 'Teacher';
    const gender = body.gender === 'Male' || body.gender === 'Female' || body.gender === 'Other' ? body.gender : target.gender;

    if (!/^\d{10}$/.test(mobile)) {
      res.status(400).json({ success: false, error: 'Mobile number must be exactly 10 digits.' });
      return;
    }
    for (const u of store.users.values()) {
      if (u.id !== target.id && (u.mobile === mobile || u.email.toLowerCase() === email)) {
        res.status(409).json({ success: false, error: 'Another account already uses this mobile number or email.' });
        return;
      }
    }

    target.fullName = fullName;
    target.mobile = mobile;
    target.email = email;
    target.designation = designation;
    target.gender = gender;
    target.updatedAt = new Date().toISOString();

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STAFF_UPDATED',
      targetType: 'user',
      targetId: target.id,
      details: `Updated teacher profile ${target.fullName} (${target.uid}).`,
      ipAddress: getClientIp(req),
    });
    res.json({
      success: true,
      staff: {
        id: target.id,
        uid: target.uid,
        mobile: target.mobile,
        email: target.email,
        fullName: target.fullName,
        role: target.role,
        status: target.status,
        gender: target.gender,
        designation: target.designation,
      },
    });
  });

  api.post('/staff/:id/toggle-status', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const target = store.users.get(String(req.params.id));
    if (!target || target.role !== 'staff') {
      res.status(404).json({ success: false, error: 'Teacher not found.' });
      return;
    }
    target.status = target.status === 'active' ? 'inactive' : 'active';
    target.updatedAt = new Date().toISOString();
    if (target.status !== 'active') {
      for (const [k, s] of store.sessions.entries()) if (s.userId === target.id) store.sessions.delete(k);
    }
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STAFF_STATUS_CHANGED',
      targetType: 'user',
      targetId: target.id,
      details: `Changed status for ${target.fullName} to ${target.status}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, staff: target });
  });

  api.post('/staff/:id/archive', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const target = store.users.get(String(req.params.id));
    if (!target || target.role !== 'staff') {
      res.status(404).json({ success: false, error: 'Teacher not found.' });
      return;
    }
    target.status = 'archived';
    target.archivedAt = new Date().toISOString();
    target.archivedBy = sess.userId;
    target.updatedAt = target.archivedAt;
    for (const [k, s] of store.sessions.entries()) if (s.userId === target.id) store.sessions.delete(k);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STAFF_ARCHIVED',
      targetType: 'user',
      targetId: target.id,
      details: `Archived teacher ${target.fullName} (${target.uid}).`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Archived "${target.fullName}".` });
  });

  api.post('/staff/:id/restore', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const target = store.users.get(String(req.params.id));
    if (!target || target.role !== 'staff') {
      res.status(404).json({ success: false, error: 'Teacher not found.' });
      return;
    }
    target.status = 'active';
    target.archivedAt = null;
    target.archivedBy = null;
    target.updatedAt = new Date().toISOString();
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STAFF_RESTORED',
      targetType: 'user',
      targetId: target.id,
      details: `Restored teacher ${target.fullName} (${target.uid}).`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Restored "${target.fullName}".` });
  });

  api.delete('/staff/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    if (!requireRecentReauth(sess)) {
      res.status(403).json({ success: false, error: 'Re-authentication required before permanent deletion.' });
      return;
    }
    const target = store.users.get(String(req.params.id));
    if (!target || target.role !== 'staff') {
      res.status(404).json({ success: false, error: 'Teacher not found.' });
      return;
    }
    const confirmationInput = String((req.body as Record<string, unknown>)?.confirmationInput || '').trim();
    if (confirmationInput !== target.fullName.trim()) {
      res.status(400).json({ success: false, error: `Confirmation failed: type "${target.fullName}" exactly.` });
      return;
    }
    const hasStaffAtt = Array.from(store.staffAttendance.values()).some((a) => a.staffId === target.id || a.markedBy === target.id);
    const hasStuAtt = Array.from(store.studentAttendance.values()).some((a) => a.markedBy === target.id);
    if (hasStaffAtt || hasStuAtt) {
      res.status(409).json({
        success: false,
        error: `Cannot permanently delete "${target.fullName}": attendance history exists for this teacher. Archive instead.`,
      });
      return;
    }
    for (const [k, v] of store.teacherAssignments.entries()) if (v.teacherId === target.id) store.teacherAssignments.delete(k);
    for (const [k, v] of store.sessions.entries()) if (v.userId === target.id) store.sessions.delete(k);
    store.users.delete(target.id);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STAFF_DELETED',
      targetType: 'user',
      targetId: target.id,
      details: `Permanently deleted teacher ${target.fullName} (${target.uid}).`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Permanently deleted "${target.fullName}".` });
  });

  // ---------------- ASSIGNMENTS ----------------
  api.get('/assignments', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const list = Array.from(store.teacherAssignments.values())
      .filter((ta) => (sess.role === 'staff' ? ta.teacherId === sess.userId : true))
      .map((ta) => {
        const u = store.users.get(ta.teacherId);
        const c = store.classes.get(ta.classId);
        return {
          id: ta.id,
          teacherId: ta.teacherId,
          teacherName: u?.fullName || '',
          teacherUid: u?.uid || '',
          classId: ta.classId,
          className: c?.name || '',
          sectionName: ta.sectionName || '',
          effectiveFrom: ta.effectiveFrom,
          effectiveTo: ta.effectiveTo,
          isActive: ta.isActive,
          createdAt: ta.createdAt,
        };
      });
    res.json({ success: true, assignments: list });
  });

  api.post('/assignments', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const teacherId = String(body.teacherId || '').trim();
    const classId = String(body.classId || '').trim();
    const sectionName = String(body.sectionName || '').trim().toUpperCase();
    const effectiveFrom = String(body.effectiveFrom || todayKolkata()).trim();
    const effectiveTo = body.effectiveTo ? String(body.effectiveTo).trim() : null;

    const teacher = store.users.get(teacherId);
    const cls = store.classes.get(classId);
    if (!teacher || teacher.role !== 'staff') {
      res.status(404).json({ success: false, error: 'Teacher not found.' });
      return;
    }
    if (!cls) {
      res.status(404).json({ success: false, error: 'Class not found.' });
      return;
    }
    if (!isValidDateStr(effectiveFrom) || (effectiveTo && !isValidDateStr(effectiveTo))) {
      res.status(400).json({ success: false, error: 'Valid effective dates are required.' });
      return;
    }
    if (effectiveTo && effectiveFrom > effectiveTo) {
      res.status(400).json({ success: false, error: 'Effective From must be before Effective To.' });
      return;
    }

    const id = generateId('asg');
    const rec = {
      id,
      teacherId,
      classId,
      sectionName,
      effectiveFrom,
      effectiveTo,
      isActive: true,
      assignedBy: sess.userId,
      createdAt: new Date().toISOString(),
    };
    store.teacherAssignments.set(id, rec);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'TEACHER_ASSIGNED',
      targetType: 'teacher_assignment',
      targetId: id,
      details: `Assigned ${teacher.fullName} to ${cls.name}${sectionName ? ` (${sectionName})` : ''}.`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ success: true, assignment: rec });
  });

  api.delete('/assignments/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const existing = store.teacherAssignments.get(String(req.params.id));
    if (!existing) {
      res.status(404).json({ success: false, error: 'Assignment not found.' });
      return;
    }
    store.teacherAssignments.delete(String(req.params.id));
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'TEACHER_ASSIGNMENT_REMOVED',
      targetType: 'teacher_assignment',
      targetId: String(req.params.id),
      details: `Removed teacher assignment ${String(req.params.id)}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: 'Assignment removed.' });
  });

  // ---------------- STUDENTS ----------------
  api.get('/students', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const activeAy = getActiveAcademicYear();
    const ayId = String(req.query.academicYearId || activeAy?.id || '').trim();
    const classId = String(req.query.classId || '').trim();
    const sectionName = String(req.query.sectionName || '').trim();
    const search = String(req.query.search || '').trim().toLowerCase();
    const today = todayKolkata();

    const enrByStudent = new Map<string, (typeof store.enrollments extends Map<string, infer V> ? V : never)>();
    for (const enr of store.enrollments.values()) {
      if (!ayId || enr.academicYearId === ayId) {
        if (!enrByStudent.has(enr.studentId)) enrByStudent.set(enr.studentId, enr);
      }
    }

    const students = Array.from(store.students.values())
      .filter((st) => st.lifecycleStatus !== 'archived')
      .map((st) => {
        const enr = enrByStudent.get(st.id);
        const cls = enr ? store.classes.get(enr.classId) : undefined;
        return {
          id: st.id,
          admissionNo: st.admissionNo,
          fullName: st.fullName,
          gender: st.gender,
          guardianName: st.guardianName,
          guardianMobile: st.guardianMobile,
          lifecycleStatus: st.lifecycleStatus,
          classId: enr?.classId || '',
          className: cls?.name || '',
          sectionName: enr?.sectionName || '',
          rollNo: enr?.rollNo || '',
          enrollmentId: enr?.id || '',
        };
      })
      .filter((s) => {
        if (classId && classId !== 'all' && s.classId !== classId) return false;
        if (sectionName && sectionName !== 'all' && s.sectionName !== sectionName) return false;
        if (sess.role === 'staff') {
          if (!s.classId || !isTeacherAssignedOnDate(sess.userId, s.classId, s.sectionName, today)) return false;
        }
        if (search) {
          const hay = `${s.fullName} ${s.admissionNo} ${s.rollNo} ${s.guardianName}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => a.className.localeCompare(b.className) || rollCompare(a.rollNo, b.rollNo) || a.fullName.localeCompare(b.fullName));

    res.json({ success: true, students });
  });

  api.get('/students/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const st = store.students.get(String(req.params.id));
    if (!st) {
      res.status(404).json({ success: false, error: 'Student not found.' });
      return;
    }
    const enrollments = Array.from(store.enrollments.values())
      .filter((e) => e.studentId === st.id)
      .map((e) => {
        const ay = store.academicYears.get(e.academicYearId);
        const cls = store.classes.get(e.classId);
        let p = 0;
        let a = 0;
        let l = 0;
        for (const att of store.studentAttendance.values()) {
          if (att.enrollmentId !== e.id) continue;
          if (att.status === 'present') p += 1;
          else if (att.status === 'absent') a += 1;
          else if (att.status === 'leave') l += 1;
        }
        return {
          id: e.id,
          academicYearId: e.academicYearId,
          academicYearName: ay?.name || '',
          classId: e.classId,
          className: cls?.name || '',
          sectionName: e.sectionName,
          rollNo: e.rollNo,
          status: e.status,
          promotionDecision: e.promotionDecision,
          attendanceSummary: { presentDays: p, absentDays: a, leaveDays: l },
        };
      });
    res.json({ success: true, student: st, enrollments });
  });

  api.post('/students', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const fullName = String(body.fullName || '').trim();
    const classId = String(body.classId || '').trim();
    const sectionName = String(body.sectionName || '').trim().toUpperCase();
    const rollNo = String(body.rollNo || '').trim();
    const ayId = String(body.academicYearId || getActiveAcademicYear()?.id || '').trim();
    const admissionNo = String(body.admissionNo || '').trim() || nextAdmissionNo();
    const gender = body.gender === 'Female' || body.gender === 'Other' ? body.gender : 'Male';
    const guardianName = String(body.guardianName || '').trim();
    const guardianMobile = String(body.guardianMobile || '').trim();

    if (!fullName || !classId || !rollNo || !ayId) {
      res.status(400).json({ success: false, error: 'Student name, class, roll number, and academic year are required.' });
      return;
    }

    const now = new Date().toISOString();
    const stuId = generateId('stu');
    const enrId = generateId('enr');
    const stu = {
      id: stuId,
      admissionNo,
      fullName,
      gender: gender as 'Male' | 'Female' | 'Other',
      guardianName,
      guardianMobile,
      admissionDate: todayKolkata(),
      admissionAcademicYearId: ayId,
      lifecycleStatus: 'active' as const,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      archivedBy: null,
    };
    store.students.set(stuId, stu);
    store.enrollments.set(enrId, {
      id: enrId,
      studentId: stuId,
      academicYearId: ayId,
      classId,
      sectionName,
      rollNo,
      status: 'active',
      promotionDecision: 'admitted',
      previousEnrollmentId: null,
      remarks: '',
      enrolledAt: now,
      enrolledBy: sess.userId,
    });

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STUDENT_CREATED',
      targetType: 'student',
      targetId: stuId,
      details: `Admitted student ${fullName} (${admissionNo}).`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ success: true, student: stu });
  });

  api.put('/students/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const st = store.students.get(String(req.params.id));
    if (!st) {
      res.status(404).json({ success: false, error: 'Student not found.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    st.fullName = String(body.fullName || st.fullName).trim();
    st.admissionNo = String(body.admissionNo || st.admissionNo).trim();
    st.gender = body.gender === 'Male' || body.gender === 'Female' || body.gender === 'Other' ? body.gender : st.gender;
    st.guardianName = 'guardianName' in body ? String(body.guardianName || '').trim() : st.guardianName;
    st.guardianMobile = 'guardianMobile' in body ? String(body.guardianMobile || '').trim() : st.guardianMobile;
    st.updatedAt = new Date().toISOString();

    const ayId = String(body.academicYearId || getActiveAcademicYear()?.id || '').trim();
    const enr = Array.from(store.enrollments.values()).find(
      (e) => e.studentId === st.id && (!ayId || e.academicYearId === ayId),
    );
    if (enr) {
      if (body.classId) enr.classId = String(body.classId).trim();
      if ('sectionName' in body) enr.sectionName = String(body.sectionName || '').trim().toUpperCase();
      if (body.rollNo) enr.rollNo = String(body.rollNo).trim();
    }

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STUDENT_UPDATED',
      targetType: 'student',
      targetId: st.id,
      details: `Updated student ${st.fullName}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, student: st });
  });

  api.post('/students/:id/status', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const st = store.students.get(String(req.params.id));
    if (!st) {
      res.status(404).json({ success: false, error: 'Student not found.' });
      return;
    }
    const next = String((req.body as Record<string, unknown>)?.status || '').trim();
    if (!['active', 'inactive'].includes(next)) {
      res.status(400).json({ success: false, error: 'Invalid status.' });
      return;
    }
    st.lifecycleStatus = next as 'active' | 'inactive';
    st.updatedAt = new Date().toISOString();
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STUDENT_STATUS_CHANGED',
      targetType: 'student',
      targetId: st.id,
      details: `Updated student ${st.fullName} to ${next}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, student: st });
  });

  api.post('/students/:id/archive', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const st = store.students.get(String(req.params.id));
    if (!st) {
      res.status(404).json({ success: false, error: 'Student not found.' });
      return;
    }
    st.lifecycleStatus = 'archived';
    st.archivedAt = new Date().toISOString();
    st.archivedBy = sess.userId;
    st.updatedAt = st.archivedAt;
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STUDENT_ARCHIVED',
      targetType: 'student',
      targetId: st.id,
      details: `Archived student ${st.fullName}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Archived "${st.fullName}".` });
  });

  api.post('/students/:id/restore', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const st = store.students.get(String(req.params.id));
    if (!st) {
      res.status(404).json({ success: false, error: 'Student not found.' });
      return;
    }
    st.lifecycleStatus = 'active';
    st.archivedAt = null;
    st.archivedBy = null;
    st.updatedAt = new Date().toISOString();
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STUDENT_RESTORED',
      targetType: 'student',
      targetId: st.id,
      details: `Restored student ${st.fullName}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Restored "${st.fullName}".` });
  });

  api.delete('/students/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    if (!requireRecentReauth(sess)) {
      res.status(403).json({ success: false, error: 'Re-authentication required before permanent deletion.' });
      return;
    }
    const st = store.students.get(String(req.params.id));
    if (!st) {
      res.status(404).json({ success: false, error: 'Student not found.' });
      return;
    }
    const confirmationInput = String((req.body as Record<string, unknown>)?.confirmationInput || '').trim();
    if (confirmationInput !== st.fullName.trim()) {
      res.status(400).json({ success: false, error: `Confirmation failed: type "${st.fullName}" exactly.` });
      return;
    }
    for (const [k, v] of store.studentAttendance.entries()) if (v.studentId === st.id) store.studentAttendance.delete(k);
    for (const [k, v] of store.enrollments.entries()) if (v.studentId === st.id) store.enrollments.delete(k);
    store.students.delete(st.id);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STUDENT_DELETED',
      targetType: 'student',
      targetId: st.id,
      details: `Permanently deleted student ${st.fullName}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: `Permanently deleted "${st.fullName}".` });
  });

  // ---------------- STUDENT ATTENDANCE ----------------
  api.get('/attendance/student', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const today = todayKolkata();
    const classId = String(req.query.classId || '').trim();
    const sectionName = String(req.query.sectionName || '').trim();
    const dateStr = String(req.query.date || today).trim();
    const ayId = String(req.query.academicYearId || getActiveAcademicYear()?.id || '').trim();

    if (!classId || !isValidDateStr(dateStr)) {
      res.status(400).json({ success: false, error: 'classId and valid YYYY-MM-DD date are required.' });
      return;
    }
    if (!ayId) {
      res.status(404).json({ success: false, error: 'Academic year not found.' });
      return;
    }
    if (sess.role === 'staff' && !isTeacherAssignedOnDate(sess.userId, classId, sectionName, dateStr)) {
      res.status(403).json({ success: false, error: 'Forbidden: You are not assigned to this class/section for the selected date.' });
      return;
    }

    const cal = checkCalendarDay(dateStr, 'student');
    const lock = getAttendanceLock({ scope: 'student', lockDate: dateStr, academicYearId: ayId, classId, sectionName });
    const policy = policyFromSettings(store.schoolSettings);
    const ay = store.academicYears.get(ayId);
    const isFuture = dateStr > today;
    const isLocked = Boolean(lock?.isLocked);
    const isAyClosed = ay?.status === 'closed';

    const roster = Array.from(store.enrollments.values())
      .filter((e) => {
        if (e.academicYearId !== ayId || e.classId !== classId || e.status !== 'active') return false;
        if (sectionName && e.sectionName !== sectionName) return false;
        const st = store.students.get(e.studentId);
        return Boolean(st && st.lifecycleStatus === 'active');
      })
      .map((e) => {
        const st = store.students.get(e.studentId)!;
        const att = store.studentAttendance.get(`${e.id}:${dateStr}`);
        return {
          studentId: e.studentId,
          enrollmentId: e.id,
          admissionNo: st.admissionNo || '',
          studentName: st.fullName,
          fullName: st.fullName,
          sectionName: e.sectionName || '',
          rollNo: e.rollNo,
          status: att?.status || 'not_marked',
          note: att?.note || '',
          markedAt: att?.markedAt || null,
        };
      })
      .sort((a, b) => a.sectionName.localeCompare(b.sectionName) || rollCompare(a.rollNo, b.rollNo) || a.fullName.localeCompare(b.fullName));

    const teacherAllowed = !(sess.role === 'staff' && !policy.allowTeacherEditSameDay && dateStr !== today);
    const canEdit = !isFuture && cal.isWorkingDay && !isLocked && !isAyClosed && teacherAllowed;
    const lockedByName = lock?.lockedBy ? store.users.get(lock.lockedBy)?.fullName || '' : '';

    res.json({
      success: true,
      date: dateStr,
      academicYearId: ayId,
      classId,
      sectionName,
      isFutureDate: isFuture,
      calendar: cal,
      lock: lock ? { ...lock, lockedByName } : { isLocked: false },
      canEdit,
      roster,
    });
  });

  api.post('/attendance/student', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const today = todayKolkata();
    const body = (req.body || {}) as Record<string, unknown>;
    const ayId = String(body.academicYearId || getActiveAcademicYear()?.id || '').trim();
    const classId = String(body.classId || '').trim();
    const sectionName = String(body.sectionName || '').trim();
    const dateStr = String(body.date || '').trim();
    const records = Array.isArray(body.records) ? body.records : null;

    if (!classId || !isValidDateStr(dateStr) || !records) {
      res.status(400).json({ success: false, error: 'classId, valid date, and records array are required.' });
      return;
    }
    if (dateStr > today) {
      res.status(400).json({ success: false, error: 'Future date attendance cannot be marked.' });
      return;
    }
    if (!ayId) {
      res.status(404).json({ success: false, error: 'Academic year not found.' });
      return;
    }
    if (sess.role === 'staff' && !isTeacherAssignedOnDate(sess.userId, classId, sectionName, dateStr)) {
      res.status(403).json({ success: false, error: 'Forbidden: You are not assigned to this class/section.' });
      return;
    }

    const cal = checkCalendarDay(dateStr, 'student');
    if (!cal.isWorkingDay) {
      res.status(409).json({ success: false, error: `Attendance disabled on non-working day: ${cal.reason}` });
      return;
    }
    const policy = policyFromSettings(store.schoolSettings);
    if (sess.role === 'staff' && !policy.allowTeacherEditSameDay && dateStr !== today) {
      res.status(403).json({ success: false, error: 'Policy prevents Teachers from modifying past dates.' });
      return;
    }
    const lock = getAttendanceLock({ scope: 'student', lockDate: dateStr, academicYearId: ayId, classId, sectionName });
    if (lock?.isLocked) {
      res.status(409).json({ success: false, error: 'Attendance is locked for this class and date.' });
      return;
    }
    if (store.academicYears.get(ayId)?.status === 'closed') {
      res.status(409).json({ success: false, error: 'Closed academic year records cannot be modified.' });
      return;
    }

    let presentCount = 0;
    let absentCount = 0;
    let leaveCount = 0;
    let notMarkedCount = 0;
    const now = new Date().toISOString();

    for (const rawRec of records) {
      const rec = (rawRec || {}) as Record<string, unknown>;
      const enrId = String(rec.enrollmentId || '').trim();
      const studentId = String(rec.studentId || '').trim();
      const status = String(rec.status || 'not_marked').trim();
      const note = String(rec.note || '').trim().slice(0, 300);

      const enr = store.enrollments.get(enrId);
      if (!enr || enr.academicYearId !== ayId || enr.classId !== classId || enr.studentId !== studentId) continue;

      const key = `${enrId}:${dateStr}`;
      if (status === 'not_marked') {
        store.studentAttendance.delete(key);
        notMarkedCount += 1;
        continue;
      }
      if (!['present', 'absent', 'leave'].includes(status)) {
        res.status(400).json({ success: false, error: `Invalid student attendance status: ${status}` });
        return;
      }
      const existing = store.studentAttendance.get(key);
      store.studentAttendance.set(key, {
        id: existing?.id || generateId('sat'),
        studentId,
        enrollmentId: enrId,
        academicYearId: ayId,
        classId,
        sectionName: enr.sectionName || '',
        attendanceDate: dateStr,
        status: status as 'present' | 'absent' | 'leave',
        note,
        markedBy: sess.userId,
        markedAt: existing?.markedAt || now,
        updatedAt: now,
      });
      if (status === 'present') presentCount += 1;
      else if (status === 'absent') absentCount += 1;
      else leaveCount += 1;
    }

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STUDENT_ATTENDANCE_SAVED',
      targetType: 'student_attendance',
      targetId: `${classId}:${dateStr}`,
      details: `Saved student attendance for ${dateStr}: P=${presentCount}, A=${absentCount}, L=${leaveCount}, NM=${notMarkedCount}.`,
      ipAddress: getClientIp(req),
    });

    res.json({
      success: true,
      message: 'Student attendance saved.',
      summary: { presentCount, absentCount, leaveCount, notMarkedCount },
    });
  });

  api.get('/attendance/student/history', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const ayId = String(req.query.academicYearId || '').trim();
    const classId = String(req.query.classId || '').trim();
    const groups = new Map<
      string,
      {
        academicYearId: string;
        academicYearName: string;
        classId: string;
        className: string;
        sectionName: string;
        date: string;
        presentCount: number;
        absentCount: number;
        leaveCount: number;
        markedCount: number;
      }
    >();

    for (const att of store.studentAttendance.values()) {
      if (ayId && ayId !== 'all' && att.academicYearId !== ayId) continue;
      if (classId && classId !== 'all' && att.classId !== classId) continue;
      if (sess.role === 'staff' && !isTeacherAssignedOnDate(sess.userId, att.classId, att.sectionName, att.attendanceDate)) continue;
      const gKey = `${att.academicYearId}:${att.classId}:${att.sectionName}:${att.attendanceDate}`;
      let g = groups.get(gKey);
      if (!g) {
        g = {
          academicYearId: att.academicYearId,
          academicYearName: store.academicYears.get(att.academicYearId)?.name || '',
          classId: att.classId,
          className: store.classes.get(att.classId)?.name || '',
          sectionName: att.sectionName || '',
          date: att.attendanceDate,
          presentCount: 0,
          absentCount: 0,
          leaveCount: 0,
          markedCount: 0,
        };
        groups.set(gKey, g);
      }
      g.markedCount += 1;
      if (att.status === 'present') g.presentCount += 1;
      else if (att.status === 'absent') g.absentCount += 1;
      else if (att.status === 'leave') g.leaveCount += 1;
    }

    const history = Array.from(groups.values())
      .map((g) => ({
        ...g,
        isLocked: Boolean(
          getAttendanceLock({
            scope: 'student',
            lockDate: g.date,
            academicYearId: g.academicYearId,
            classId: g.classId,
            sectionName: g.sectionName,
          })?.isLocked,
        ),
      }))
      .sort((a, b) => b.date.localeCompare(a.date) || a.className.localeCompare(b.className))
      .slice(0, 120);

    res.json({ success: true, history });
  });

  // ---------------- LOCKS ----------------
  api.get('/attendance/locks', authenticateSession, requirePrincipal, (_req: Request, res: Response) => {
    const locks = Array.from(store.attendanceLocks.values())
      .map((l) => ({
        ...l,
        className: l.classId ? store.classes.get(l.classId)?.name || '' : '',
        lockedByName: l.lockedBy ? store.users.get(l.lockedBy)?.fullName || '' : '',
      }))
      .sort((a, b) => b.lockDate.localeCompare(a.lockDate) || a.scope.localeCompare(b.scope))
      .slice(0, 120);
    res.json({ success: true, locks });
  });

  api.post('/attendance/locks/lock', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const scope = String(body.scope || '').trim();
    const dateStr = String(body.date || '').trim();
    let ayId = body.academicYearId ? String(body.academicYearId).trim() : null;
    let classId = body.classId ? String(body.classId).trim() : null;
    let sectionName = String(body.sectionName || '').trim();

    if (!['student', 'staff'].includes(scope) || !isValidDateStr(dateStr)) {
      res.status(400).json({ success: false, error: 'Valid scope (student/staff) and YYYY-MM-DD date are required.' });
      return;
    }
    if (scope === 'student' && (!ayId || !classId)) {
      res.status(400).json({ success: false, error: 'academicYearId and classId are required for student lock.' });
      return;
    }
    if (scope === 'staff') {
      ayId = null;
      classId = null;
      sectionName = '';
    }

    const key = lockKey({ scope: scope as 'student' | 'staff', lockDate: dateStr, academicYearId: ayId, classId, sectionName });
    const existing = store.attendanceLocks.get(key);
    const now = new Date().toISOString();
    const rec = existing
      ? Object.assign(existing, { isLocked: true, lockedBy: sess.userId, lockedAt: now })
      : {
          id: generateId('lck'),
          scope: scope as 'student' | 'staff',
          academicYearId: ayId,
          classId,
          sectionName,
          lockDate: dateStr,
          isLocked: true,
          lockedBy: sess.userId,
          lockedAt: now,
          unlockedBy: null,
          unlockedAt: null,
          unlockReason: '',
        };
    store.attendanceLocks.set(key, rec);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'ATTENDANCE_LOCKED',
      targetType: 'attendance_lock',
      targetId: rec.id,
      details: `Locked ${scope} attendance for ${dateStr}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, lock: rec });
  });

  api.post('/attendance/locks/unlock', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const scope = String(body.scope || '').trim();
    const dateStr = String(body.date || '').trim();
    const reason = String(body.reason || '').trim();
    let ayId = body.academicYearId ? String(body.academicYearId).trim() : null;
    let classId = body.classId ? String(body.classId).trim() : null;
    let sectionName = String(body.sectionName || '').trim();

    if (reason.length < 5) {
      res.status(400).json({ success: false, error: 'An explicit unlock reason (minimum 5 characters) is required.' });
      return;
    }
    if (!['student', 'staff'].includes(scope) || !isValidDateStr(dateStr)) {
      res.status(400).json({ success: false, error: 'Invalid scope or date.' });
      return;
    }
    if (scope === 'staff') {
      ayId = null;
      classId = null;
      sectionName = '';
    }

    const existing = getAttendanceLock({
      scope: scope as 'student' | 'staff',
      lockDate: dateStr,
      academicYearId: ayId,
      classId,
      sectionName,
    });
    if (!existing) {
      res.status(404).json({ success: false, error: 'Lock record not found.' });
      return;
    }
    existing.isLocked = false;
    existing.unlockedBy = sess.userId;
    existing.unlockedAt = new Date().toISOString();
    existing.unlockReason = reason;

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'ATTENDANCE_UNLOCKED',
      targetType: 'attendance_lock',
      targetId: existing.id,
      details: `Unlocked ${scope} attendance for ${dateStr}. Reason: ${reason}`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, lock: existing });
  });

  // ---------------- STAFF ATTENDANCE & TEACHER MY ATTENDANCE ----------------
  api.get('/attendance/staff', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const today = todayKolkata();
    const dateStr = String(req.query.date || today).trim();
    if (!isValidDateStr(dateStr)) {
      res.status(400).json({ success: false, error: 'Valid YYYY-MM-DD date is required.' });
      return;
    }
    const cal = checkCalendarDay(dateStr, 'staff');
    const lock = getAttendanceLock({ scope: 'staff', lockDate: dateStr });
    const isFuture = dateStr > today;
    const isLocked = Boolean(lock?.isLocked);

    const roster = Array.from(store.users.values())
      .filter((u) => u.role === 'staff' && u.status === 'active')
      .sort((a, b) => a.fullName.localeCompare(b.fullName))
      .map((u) => {
        const rec = store.staffAttendance.get(`${u.id}:${dateStr}`);
        return {
          staffId: u.id,
          uid: u.uid,
          fullName: u.fullName,
          designation: u.designation || 'Teacher',
          status: rec?.status || 'not_marked',
          remarks: rec?.remarks || '',
        };
      });

    res.json({
      success: true,
      date: dateStr,
      isFutureDate: isFuture,
      calendar: cal,
      lock: lock || { isLocked: false },
      canEdit: !isFuture && cal.isWorkingDay && !isLocked,
      roster,
    });
  });

  api.post('/attendance/staff', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const today = todayKolkata();
    const body = (req.body || {}) as Record<string, unknown>;
    const dateStr = String(body.date || '').trim();
    const records = Array.isArray(body.records) ? body.records : null;

    if (!isValidDateStr(dateStr) || !records) {
      res.status(400).json({ success: false, error: 'Valid date and records array are required.' });
      return;
    }
    if (dateStr > today) {
      res.status(400).json({ success: false, error: 'Future date attendance cannot be marked.' });
      return;
    }
    const cal = checkCalendarDay(dateStr, 'staff');
    if (!cal.isWorkingDay) {
      res.status(409).json({ success: false, error: `Staff attendance disabled on non-working day: ${cal.reason}` });
      return;
    }
    const lock = getAttendanceLock({ scope: 'staff', lockDate: dateStr });
    if (lock?.isLocked) {
      res.status(409).json({ success: false, error: 'Staff attendance is locked for this date.' });
      return;
    }

    let savedCount = 0;
    const now = new Date().toISOString();
    const validStatuses = new Set(Object.keys(STAFF_CODES));

    for (const rawRec of records) {
      const rec = (rawRec || {}) as Record<string, unknown>;
      const staffId = String(rec.staffId || '').trim();
      const status = String(rec.status || 'not_marked').trim();
      const remarks = String(rec.remarks || '').trim().slice(0, 300);
      if (!store.users.has(staffId) || !validStatuses.has(status)) continue;

      const key = `${staffId}:${dateStr}`;
      if (status === 'not_marked') {
        store.staffAttendance.delete(key);
        continue;
      }
      const existing = store.staffAttendance.get(key);
      store.staffAttendance.set(key, {
        id: existing?.id || generateId('stfa'),
        staffId,
        attendanceDate: dateStr,
        status: status as 'present' | 'absent' | 'paid_leave' | 'unpaid_leave' | 'half_day_present' | 'half_day_paid_leave' | 'half_day_unpaid_leave',
        remarks,
        markedBy: sess.userId,
        markedAt: existing?.markedAt || now,
        updatedAt: now,
      });
      savedCount += 1;
    }

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'STAFF_ATTENDANCE_SAVED',
      targetType: 'staff_attendance',
      targetId: dateStr,
      details: `Saved staff attendance for ${dateStr} (${savedCount} marked records).`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: 'Staff attendance saved.' });
  });

  api.get('/teacher/my-attendance', authenticateSession, (req: Request, res: Response) => {
    const sess = req.session!;
    const today = todayKolkata();
    const [curY, curM] = today.split('-').map(Number);
    const year = Number(req.query.year || curY);
    const month = Number(req.query.month || curM);
    if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
      res.status(400).json({ success: false, error: 'Valid year and month (1..12) are required.' });
      return;
    }

    const dates = getDatesInMonth(year, month);
    const policy = policyFromSettings(store.schoolSettings);
    const summary = {
      workingDays: 0,
      presentDays: 0,
      absentDays: 0,
      paidLeaveDays: 0,
      unpaidLeaveDays: 0,
      halfDayPresentDays: 0,
      halfDayPaidLeaveDays: 0,
      halfDayUnpaidLeaveDays: 0,
      notMarkedDays: 0,
      payableDays: 0,
    };

    const days = dates.map((d) => {
      const cal = checkCalendarDay(d, 'staff');
      const rec = store.staffAttendance.get(`${sess.userId}:${d}`);
      let status: string;
      let remarks = '';
      if (d > today) {
        status = cal.isWorkingDay ? 'future' : 'holiday';
      } else if (!cal.isWorkingDay) {
        status = rec ? rec.status : 'holiday';
        remarks = rec?.remarks || '';
      } else {
        summary.workingDays += 1;
        status = rec ? rec.status : 'not_marked';
        remarks = rec?.remarks || '';
        if (status === 'present') summary.presentDays += 1;
        else if (status === 'absent') summary.absentDays += 1;
        else if (status === 'paid_leave') summary.paidLeaveDays += 1;
        else if (status === 'unpaid_leave') summary.unpaidLeaveDays += 1;
        else if (status === 'half_day_present') summary.halfDayPresentDays += 1;
        else if (status === 'half_day_paid_leave') summary.halfDayPaidLeaveDays += 1;
        else if (status === 'half_day_unpaid_leave') summary.halfDayUnpaidLeaveDays += 1;
        else summary.notMarkedDays += 1;
      }
      if (d <= today && cal.isWorkingDay && rec) {
        summary.payableDays += computePayableContribution(rec.status, policy);
      }
      return { date: d, isWorkingDay: cal.isWorkingDay, calendarReason: cal.reason, status, remarks };
    });
    summary.payableDays = Number(summary.payableDays.toFixed(2));

    res.json({
      success: true,
      year,
      month,
      summary,
      days,
      policyNote:
        `Payable-day weights: Paid Leave = ${policy.paidLeaveWeight}, ` +
        `Unpaid Leave = ${policy.unpaidLeaveWeight}, ` +
        `Half-Day Present = ${policy.halfDayPresentWeight}. Attendance policy weights only (not salary payroll).`,
    });
  });

  // ---------------- REPORTS & EXCEL EXPORTS ----------------
  api.get('/reports/student', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const out = buildStudentReport(req.query as Record<string, unknown>);
    res.status(out.status).json(out.payload);
  });

  api.get('/reports/staff', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const out = buildStaffReport(req.query as Record<string, unknown>);
    res.status(out.status).json(out.payload);
  });

  api.get('/reports/student/export-xlsx', authenticateSession, requirePrincipal, async (req: Request, res: Response) => {
    const sess = req.session!;
    const out = buildStudentReport(req.query as Record<string, unknown>);
    if (out.status !== 200 || !out.payload.success) {
      res.status(out.status).json(out.payload);
      return;
    }
    const r = out.payload as {
      mode: string;
      year: number;
      month: number;
      date: string;
      dates: string[];
      workingDaysCount: number;
      academicYear: { name: string };
      classRecord: { id: string; name: string };
      sectionName: string;
      rows: Array<{
        rollNo: string;
        admissionNo: string;
        studentName: string;
        sectionName: string;
        presentDays: number;
        absentDays: number;
        leaveDays: number;
        notMarkedDays: number;
        workingDays: number;
        attendancePercentage: number;
        dayCodes: Record<string, string>;
        note: string;
      }>;
    };
    const school = serializeSchool(store.schoolSettings);
    const monthName = new Date(Date.UTC(r.year, r.month - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const periodLabel = r.mode === 'daily' ? r.date : r.mode === 'monthly' ? monthName : `Annual (${r.academicYear.name})`;
    const secLabel = r.sectionName !== 'all' ? `Section ${r.sectionName}` : 'All Sections';

    const preamble = [
      [`${school.name} (${school.code}) — Student Attendance Register`],
      [`Academic Year: ${r.academicYear.name}   |   Class: ${r.classRecord.name} (${secLabel})   |   Period: ${periodLabel}   |   Working Days: ${r.workingDaysCount}`],
      [`Generated On: ${todayKolkata()} (IST)   |   Exported By: ${sess.userName}`],
    ];

    let header: string[];
    let dataRows: Array<Array<string | number>>;
    let leftAlignColumns: Set<number>;
    let compactColumns: Set<number>;

    if (r.mode === 'monthly') {
      const dayHeaders = r.dates.map((d) => d.slice(-2));
      header = ['Roll No', 'Admission No', 'Student Name', 'Section', ...dayHeaders, 'Present', 'Absent', 'Leave', 'Not Marked', 'Attendance %'];
      leftAlignColumns = new Set([2]);
      compactColumns = new Set(Array.from({ length: dayHeaders.length + 5 }, (_, i) => i + 4));
      dataRows = r.rows.map((row) => [
        row.rollNo,
        row.admissionNo,
        row.studentName,
        row.sectionName || '-',
        ...r.dates.map((d) => row.dayCodes[d] || 'NM'),
        row.presentDays,
        row.absentDays,
        row.leaveDays,
        row.notMarkedDays,
        `${row.attendancePercentage}%`,
      ]);
    } else if (r.mode === 'daily') {
      const targetDate = r.dates[0] || r.date;
      header = ['Roll No', 'Admission No', 'Student Name', 'Section', 'Status', 'Remarks / Note'];
      leftAlignColumns = new Set([2, 5]);
      compactColumns = new Set();
      dataRows = r.rows.map((row) => [
        row.rollNo,
        row.admissionNo,
        row.studentName,
        row.sectionName || '-',
        row.dayCodes[targetDate] || 'NM',
        row.note || '',
      ]);
    } else {
      header = ['Roll No', 'Admission No', 'Student Name', 'Section', 'Working Days', 'Present', 'Absent', 'Leave', 'Not Marked', 'Attendance %'];
      leftAlignColumns = new Set([2]);
      compactColumns = new Set([4, 5, 6, 7, 8, 9]);
      dataRows = r.rows.map((row) => [
        row.rollNo,
        row.admissionNo,
        row.studentName,
        row.sectionName || '-',
        row.workingDays,
        row.presentDays,
        row.absentDays,
        row.leaveDays,
        row.notMarkedDays,
        `${row.attendancePercentage}%`,
      ]);
    }

    const xlsxBytes = await buildRegisterWorkbook({
      sheetTitle: 'Student Attendance',
      preamble,
      header,
      dataRows,
      legend: ['P = Present', 'A = Absent', 'L = Leave', 'NM = Not Marked (Excluded from Absent)', 'H = Holiday / Weekly Off'],
      leftAlignColumns,
      compactColumns,
    });

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'EXCEL_EXPORT_STUDENT',
      targetType: 'report',
      targetId: `${r.classRecord.id}:${r.mode}`,
      details: `Exported student attendance XLSX (${r.mode}, ${r.classRecord.name}, ${dataRows.length} rows).`,
      ipAddress: getClientIp(req),
    });

    const fname = safeFilename(`AcadAura_Student_${r.classRecord.name}_${r.mode}_${todayKolkata()}.xlsx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send(xlsxBytes);
  });

  api.get('/reports/staff/export-xlsx', authenticateSession, requirePrincipal, async (req: Request, res: Response) => {
    const sess = req.session!;
    const out = buildStaffReport(req.query as Record<string, unknown>);
    if (out.status !== 200 || !out.payload.success) {
      res.status(out.status).json(out.payload);
      return;
    }
    const r = out.payload as {
      mode: string;
      year: number;
      month: number;
      date: string;
      dates: string[];
      workingDaysCount: number;
      policyDisclaimer: string;
      rows: Array<{
        uid: string;
        fullName: string;
        designation: string;
        presentDays: number;
        absentDays: number;
        paidLeaveDays: number;
        unpaidLeaveDays: number;
        halfDayPresentDays: number;
        halfDayPaidLeaveDays: number;
        halfDayUnpaidLeaveDays: number;
        notMarkedDays: number;
        payableDays: number;
        dayCodes: Record<string, string>;
        remarks: string;
      }>;
    };
    const school = serializeSchool(store.schoolSettings);
    const monthName = new Date(Date.UTC(r.year, r.month - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const periodLabel = r.mode === 'daily' ? r.date : monthName;

    const preamble = [
      [`${school.name} (${school.code}) — Staff Attendance & Payable Days Register`],
      [`Period: ${periodLabel}   |   Staff Working Days: ${r.workingDaysCount}   |   Generated On: ${todayKolkata()} (IST)`],
      [r.policyDisclaimer],
    ];

    let header: string[];
    let dataRows: Array<Array<string | number>>;
    let leftAlignColumns: Set<number>;
    let compactColumns: Set<number>;

    if (r.mode === 'monthly') {
      const dayHeaders = r.dates.map((d) => d.slice(-2));
      header = [
        'Staff UID',
        'Teacher Name',
        'Designation',
        ...dayHeaders,
        'Present',
        'Absent',
        'Paid Leave',
        'Unpaid Leave',
        'Half-Day Present',
        'Half-Day Paid',
        'Half-Day Unpaid',
        'Not Marked',
        'Payable Days',
      ];
      leftAlignColumns = new Set([1, 2]);
      compactColumns = new Set(Array.from({ length: dayHeaders.length + 9 }, (_, i) => i + 3));
      dataRows = r.rows.map((row) => [
        row.uid,
        row.fullName,
        row.designation,
        ...r.dates.map((d) => row.dayCodes[d] || 'NM'),
        row.presentDays,
        row.absentDays,
        row.paidLeaveDays,
        row.unpaidLeaveDays,
        row.halfDayPresentDays,
        row.halfDayPaidLeaveDays,
        row.halfDayUnpaidLeaveDays,
        row.notMarkedDays,
        row.payableDays,
      ]);
    } else {
      const targetDate = r.dates[0] || r.date;
      header = ['Staff UID', 'Teacher Name', 'Designation', 'Status', 'Payable Days', 'Remarks'];
      leftAlignColumns = new Set([1, 2, 5]);
      compactColumns = new Set([4]);
      dataRows = r.rows.map((row) => [
        row.uid,
        row.fullName,
        row.designation,
        row.dayCodes[targetDate] || 'NM',
        row.payableDays,
        row.remarks || '',
      ]);
    }

    const xlsxBytes = await buildRegisterWorkbook({
      sheetTitle: 'Staff Attendance',
      preamble,
      header,
      dataRows,
      legend: [
        'P = Present',
        'A = Absent',
        'PL = Paid Leave',
        'UL = Unpaid Leave',
        'HDP = Half-Day Present',
        'HDPL = Half-Day Paid Leave',
        'HDUL = Half-Day Unpaid Leave',
        'NM = Not Marked',
        'H = Holiday / Off',
      ],
      leftAlignColumns,
      compactColumns,
    });

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'EXCEL_EXPORT_STAFF',
      targetType: 'report',
      targetId: `staff:${r.mode}`,
      details: `Exported staff attendance XLSX (${r.mode}, ${dataRows.length} rows).`,
      ipAddress: getClientIp(req),
    });

    const fname = safeFilename(`AcadAura_Staff_${r.mode}_${todayKolkata()}.xlsx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send(xlsxBytes);
  });

  // ---------------- SETTINGS, CALENDAR, AUDIT & ARCHIVED ----------------
  api.get('/settings', authenticateSession, requirePrincipal, (_req: Request, res: Response) => {
    res.json({
      success: true,
      school: serializeSchool(store.schoolSettings),
      policy: policyFromSettings(store.schoolSettings),
    });
  });

  api.put('/settings/school', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const name = String(body.name || store.schoolSettings.schoolName).trim();
    const code = String(body.code || store.schoolSettings.schoolCode).trim().toUpperCase();
    if (!name || !code) {
      res.status(400).json({ success: false, error: 'School name and code are required.' });
      return;
    }
    store.schoolSettings.schoolName = name;
    store.schoolSettings.schoolCode = code;
    if ('tagline' in body) store.schoolSettings.tagline = String(body.tagline || '').trim();
    if ('address' in body) store.schoolSettings.address = String(body.address || '').trim();
    if ('phone' in body) store.schoolSettings.phone = String(body.phone || '').trim();
    if ('email' in body) store.schoolSettings.email = String(body.email || '').trim();
    if ('principalName' in body) store.schoolSettings.principalName = String(body.principalName || '').trim();
    if ('establishedYear' in body) store.schoolSettings.establishedYear = String(body.establishedYear || '').trim();

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'SCHOOL_SETTINGS_UPDATED',
      targetType: 'school_settings',
      targetId: '1',
      details: `Updated school profile (${name}, ${code}).`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, school: serializeSchool(store.schoolSettings) });
  });

  api.put('/settings/policy', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const clampW = (val: unknown, fallback: number) => {
      const n = Number(val);
      if (!Number.isFinite(n)) return fallback;
      return Math.max(0, Math.min(1, Number(n.toFixed(2))));
    };
    const s = store.schoolSettings;
    s.paidLeaveWeight = clampW(body.paidLeaveWeight, s.paidLeaveWeight);
    s.unpaidLeaveWeight = clampW(body.unpaidLeaveWeight, s.unpaidLeaveWeight);
    s.halfDayPresentWeight = clampW(body.halfDayPresentWeight, s.halfDayPresentWeight);
    s.halfDayPaidLeaveWeight = clampW(body.halfDayPaidLeaveWeight, s.halfDayPaidLeaveWeight);
    s.halfDayUnpaidLeaveWeight = clampW(body.halfDayUnpaidLeaveWeight, s.halfDayUnpaidLeaveWeight);
    if ('allowTeacherEditSameDay' in body) s.allowTeacherEditSameDay = Boolean(body.allowTeacherEditSameDay);
    const inact = Number(body.inactivityTimeoutMinutes);
    if (Number.isFinite(inact)) s.inactivityTimeoutMinutes = Math.max(5, Math.min(120, Math.round(inact)));
    const maxH = Number(body.maxSessionLifetimeHours);
    if (Number.isFinite(maxH)) s.maxSessionLifetimeHours = Math.max(1, Math.min(24, Math.round(maxH)));

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'POLICY_SETTINGS_UPDATED',
      targetType: 'school_settings',
      targetId: '1',
      details: `Updated attendance policy & timeout (${s.inactivityTimeoutMinutes} mins).`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, policy: policyFromSettings(s) });
  });

  api.get('/calendar/holidays', authenticateSession, (_req: Request, res: Response) => {
    const holidays = Array.from(store.holidays.values()).sort((a, b) => a.startDate.localeCompare(b.startDate));
    res.json({ success: true, holidays });
  });

  api.post('/calendar/holidays', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const body = (req.body || {}) as Record<string, unknown>;
    const name = String(body.name || '').trim();
    const startDate = String(body.startDate || '').trim();
    const endDate = String(body.endDate || startDate).trim();
    const scopeRaw = String(body.scope || 'all').trim();
    const typeRaw = String(body.type || 'school').trim();
    const description = String(body.description || '').trim();

    if (!name || !isValidDateStr(startDate) || !isValidDateStr(endDate)) {
      res.status(400).json({ success: false, error: 'Holiday name and valid dates are required.' });
      return;
    }
    if (startDate > endDate) {
      res.status(400).json({ success: false, error: 'Start date cannot be after end date.' });
      return;
    }
    const scope = (['all', 'students_only', 'staff_only'].includes(scopeRaw) ? scopeRaw : 'all') as
      | 'all'
      | 'students_only'
      | 'staff_only';
    const type = (['national', 'festival', 'vacation', 'school'].includes(typeRaw) ? typeRaw : 'school') as
      | 'national'
      | 'festival'
      | 'vacation'
      | 'school';

    const holId = generateId('hol');
    const hol = { id: holId, name, startDate, endDate, scope, type, description, isActive: true, createdAt: new Date().toISOString() };
    store.holidays.set(holId, hol);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'HOLIDAY_CREATED',
      targetType: 'holiday',
      targetId: holId,
      details: `Added holiday ${name} (${startDate} to ${endDate}, ${scope}).`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ success: true, holiday: hol });
  });

  api.delete('/calendar/holidays/:id', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const existing = store.holidays.get(String(req.params.id));
    if (!existing) {
      res.status(404).json({ success: false, error: 'Holiday not found.' });
      return;
    }
    store.holidays.delete(String(req.params.id));
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'HOLIDAY_DELETED',
      targetType: 'holiday',
      targetId: String(req.params.id),
      details: `Removed holiday ${existing.name}.`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, message: 'Holiday removed.' });
  });

  api.get('/calendar/weekly-offs', authenticateSession, (_req: Request, res: Response) => {
    const weeklyOffs = Array.from(store.weeklyOffs.values()).sort((a, b) => a.dayName.localeCompare(b.dayName));
    res.json({ success: true, weeklyOffs });
  });

  api.put('/calendar/weekly-offs', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    const items = Array.isArray((req.body as Record<string, unknown>)?.items)
      ? ((req.body as Record<string, unknown>).items as Array<Record<string, unknown>>)
      : [];
    const validDays = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
    const validScopes = new Set(['all', 'students_only', 'staff_only']);
    const seen = new Set<string>();
    const nextOffs: Array<{ id: string; dayName: string; scope: 'all' | 'students_only' | 'staff_only'; isActive: boolean }> = [];

    for (const item of items) {
      const dayName = String(item.dayName || '').trim();
      const scope = String(item.scope || 'all').trim();
      const isActive = item.isActive !== undefined ? Boolean(item.isActive) : true;
      if (!validDays.has(dayName) || !validScopes.has(scope)) {
        res.status(400).json({ success: false, error: 'Invalid weekly off entry.' });
        return;
      }
      const key = `${dayName}:${scope}`;
      if (seen.has(key)) continue;
      seen.add(key);
      nextOffs.push({
        id: generateId('wo'),
        dayName,
        scope: scope as 'all' | 'students_only' | 'staff_only',
        isActive,
      });
    }

    store.weeklyOffs.clear();
    for (const w of nextOffs) store.weeklyOffs.set(w.id, w);
    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'WEEKLY_OFFS_UPDATED',
      targetType: 'weekly_offs',
      targetId: 'calendar',
      details: `Updated weekly offs (${nextOffs.length} rules).`,
      ipAddress: getClientIp(req),
    });
    res.json({ success: true, weeklyOffs: nextOffs });
  });

  api.get('/audit-logs', authenticateSession, requirePrincipal, (_req: Request, res: Response) => {
    res.json({ success: true, logs: store.auditLogs.slice(0, 150) });
  });

  api.get('/archived', authenticateSession, requirePrincipal, (_req: Request, res: Response) => {
    const classes = Array.from(store.classes.values())
      .filter((c) => c.status === 'archived')
      .map((c) => serializeClass(c, 0));
    const staff = Array.from(store.users.values())
      .filter((u) => u.role === 'staff' && u.status === 'archived')
      .map((u) => ({
        id: u.id,
        uid: u.uid,
        fullName: u.fullName,
        email: u.email,
        mobile: u.mobile,
        archivedAt: toIso(u.archivedAt),
      }));
    const students = Array.from(store.students.values())
      .filter((st) => st.lifecycleStatus === 'archived')
      .map((st) => {
        const enr = Array.from(store.enrollments.values()).find((e) => e.studentId === st.id);
        const cls = enr ? store.classes.get(enr.classId) : undefined;
        return {
          id: st.id,
          fullName: st.fullName,
          admissionNo: st.admissionNo || '',
          classId: enr?.classId || '',
          className: cls?.name || '',
          sectionName: enr?.sectionName || '',
          rollNo: enr?.rollNo || '',
          archivedAt: toIso(st.archivedAt),
        };
      });
    const classOptions = Array.from(store.classes.values()).map((c) => ({
      id: c.id,
      name: c.name,
      sections: Array.from(store.sections.values())
        .filter((s) => s.classId === c.id)
        .map((s) => s.name)
        .sort(),
    }));
    res.json({ success: true, classes, staff, students, classOptions });
  });

  api.delete('/archived/bulk', authenticateSession, requirePrincipal, (req: Request, res: Response) => {
    const sess = req.session!;
    if (!requireRecentReauth(sess)) {
      res.status(403).json({ success: false, error: 'Re-authentication required before permanent deletion.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const entityType = String(body.entityType || '').trim();
    if (!['students', 'staff', 'classes'].includes(entityType)) {
      res.status(400).json({ success: false, error: 'Invalid entityType.' });
      return;
    }

    const deletedIds: string[] = [];
    let skippedCount = 0;

    if (entityType === 'students') {
      const classId = String(body.classId || 'all');
      const sectionName = String(body.sectionName || 'all');
      for (const st of Array.from(store.students.values())) {
        if (st.lifecycleStatus !== 'archived') continue;
        const enr = Array.from(store.enrollments.values()).find((e) => e.studentId === st.id);
        const rCid = enr?.classId || '';
        const rSec = enr?.sectionName || '';
        if (classId === '__unenrolled__' && rCid) continue;
        if (classId !== '__unenrolled__' && classId !== 'all') {
          if (rCid !== classId) continue;
          if (sectionName === '__none__' && rSec) continue;
          if (sectionName !== '__none__' && sectionName !== 'all' && rSec !== sectionName) continue;
        }
        for (const [k, v] of store.studentAttendance.entries()) if (v.studentId === st.id) store.studentAttendance.delete(k);
        for (const [k, v] of store.enrollments.entries()) if (v.studentId === st.id) store.enrollments.delete(k);
        store.students.delete(st.id);
        deletedIds.push(st.id);
      }
    } else if (entityType === 'staff') {
      for (const u of Array.from(store.users.values())) {
        if (u.role !== 'staff' || u.status !== 'archived') continue;
        const blocked =
          Array.from(store.staffAttendance.values()).some((a) => a.staffId === u.id || a.markedBy === u.id) ||
          Array.from(store.studentAttendance.values()).some((a) => a.markedBy === u.id);
        if (blocked) {
          skippedCount += 1;
          continue;
        }
        for (const [k, v] of store.teacherAssignments.entries()) if (v.teacherId === u.id) store.teacherAssignments.delete(k);
        for (const [k, v] of store.sessions.entries()) if (v.userId === u.id) store.sessions.delete(k);
        store.users.delete(u.id);
        deletedIds.push(u.id);
      }
    } else {
      for (const c of Array.from(store.classes.values())) {
        if (c.status !== 'archived') continue;
        const blocked =
          Array.from(store.enrollments.values()).some((e) => e.classId === c.id) ||
          Array.from(store.studentAttendance.values()).some((a) => a.classId === c.id);
        if (blocked) {
          skippedCount += 1;
          continue;
        }
        for (const [k, v] of store.attendanceLocks.entries()) if (v.classId === c.id) store.attendanceLocks.delete(k);
        for (const [k, v] of store.teacherAssignments.entries()) if (v.classId === c.id) store.teacherAssignments.delete(k);
        for (const [k, v] of store.sections.entries()) if (v.classId === c.id) store.sections.delete(k);
        store.classes.delete(c.id);
        deletedIds.push(c.id);
      }
    }

    writeAuditLog({
      userId: sess.userId,
      userName: sess.userName,
      userRole: sess.role,
      action: 'ARCHIVED_BULK_DELETED',
      targetType: entityType,
      targetId: 'bulk',
      details: `Bulk deleted ${deletedIds.length} archived ${entityType} (${skippedCount} skipped).`,
      ipAddress: getClientIp(req),
    });
    res.json({
      success: true,
      deletedCount: deletedIds.length,
      skippedCount,
      deletedIds,
      message: `Permanently deleted ${deletedIds.length} archived ${entityType}.`,
    });
  });
}
