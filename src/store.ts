import {
  compactIdentifier,
  dayOfWeekFromDateStr,
  generateId,
  hashPassword,
  mobileVariants,
  toDateStr,
  toIso,
  todayKolkata,
} from './utils.js';

export type UserRole = 'principal' | 'staff';
export type UserStatus = 'active' | 'inactive' | 'archived';
export type Gender = 'Male' | 'Female' | 'Other';
export type CalendarScope = 'all' | 'students_only' | 'staff_only';
export type StudentAttStatus = 'present' | 'absent' | 'leave';
export type StaffAttStatus =
  | 'present'
  | 'absent'
  | 'paid_leave'
  | 'unpaid_leave'
  | 'half_day_present'
  | 'half_day_paid_leave'
  | 'half_day_unpaid_leave';

export interface User {
  id: string;
  uid: string;
  mobile: string;
  email: string;
  fullName: string;
  role: UserRole;
  passwordHash: string;
  status: UserStatus;
  gender: Gender;
  designation: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  archivedBy: string | null;
}

export interface UserSession {
  sessionId: string;
  userId: string;
  role: UserRole;
  createdAt: number;
  lastActivityAt: number;
  expiresAt: number;
  reauthExpiresAt: number;
  ipAddress: string;
  userAgent: string;
  deviceType: string;
  browser: string;
}

export interface SchoolSettings {
  schoolName: string;
  schoolCode: string;
  tagline: string;
  address: string;
  phone: string;
  email: string;
  principalName: string;
  establishedYear: string;
  logoUrl: string;
  paidLeaveWeight: number;
  unpaidLeaveWeight: number;
  halfDayPresentWeight: number;
  halfDayPaidLeaveWeight: number;
  halfDayUnpaidLeaveWeight: number;
  allowTeacherEditSameDay: boolean;
  inactivityTimeoutMinutes: number;
  maxSessionLifetimeHours: number;
}

export interface AcademicYear {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: 'active' | 'upcoming' | 'closed';
  notes: string;
  createdAt: string;
  activatedAt?: string | null;
  closedAt?: string | null;
  closedBy?: string | null;
}

export interface ClassRecord {
  id: string;
  name: string;
  room: string;
  displayOrder: number;
  status: 'active' | 'inactive' | 'archived';
  createdAt: string;
  archivedAt: string | null;
  archivedBy: string | null;
}

export interface SectionRecord {
  id: string;
  classId: string;
  name: string;
  status: 'active' | 'inactive';
  createdAt: string;
}

export interface TeacherAssignment {
  id: string;
  teacherId: string;
  classId: string;
  sectionName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
  assignedBy: string | null;
  createdAt: string;
}

export interface Student {
  id: string;
  admissionNo: string;
  fullName: string;
  gender: Gender;
  guardianName: string;
  guardianMobile: string;
  admissionDate: string;
  admissionAcademicYearId: string;
  lifecycleStatus: 'active' | 'inactive' | 'transferred' | 'dropped' | 'archived';
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  archivedBy: string | null;
}

export interface StudentEnrollment {
  id: string;
  studentId: string;
  academicYearId: string;
  classId: string;
  sectionName: string;
  rollNo: string;
  status: 'active' | 'repeated' | 'transferred' | 'dropped' | 'completed';
  promotionDecision: 'admitted' | 'promoted' | 'repeated' | 'transferred' | 'dropped';
  previousEnrollmentId: string | null;
  remarks: string;
  enrolledAt: string;
  enrolledBy: string | null;
}

export interface StudentAttendance {
  id: string;
  studentId: string;
  enrollmentId: string;
  academicYearId: string;
  classId: string;
  sectionName: string;
  attendanceDate: string;
  status: StudentAttStatus;
  note: string;
  markedBy: string;
  markedAt: string;
  updatedAt: string;
}

export interface StaffAttendance {
  id: string;
  staffId: string;
  attendanceDate: string;
  status: StaffAttStatus;
  remarks: string;
  markedBy: string;
  markedAt: string;
  updatedAt: string;
}

export interface AttendanceLock {
  id: string;
  scope: 'student' | 'staff';
  academicYearId: string | null;
  classId: string | null;
  sectionName: string;
  lockDate: string;
  isLocked: boolean;
  lockedBy: string | null;
  lockedAt: string | null;
  unlockedBy: string | null;
  unlockedAt: string | null;
  unlockReason: string;
}

export interface Holiday {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  scope: CalendarScope;
  type: 'national' | 'festival' | 'vacation' | 'school';
  description: string;
  isActive: boolean;
  createdAt: string;
}

export interface WeeklyOff {
  id: string;
  dayName: string;
  scope: CalendarScope;
  isActive: boolean;
}

export interface PasswordResetOtpRecord {
  id: string;
  userId: string;
  purpose: 'password_reset';
  otpHash: string;
  resetTokenHash: string | null;
  expiresAtMs: number;
  resetTokenExpiresAtMs: number | null;
  attemptCount: number;
  maxAttempts: number;
  lastSentAtMs: number;
  usedAtMs: number | null;
  invalidatedAtMs: number | null;
  requestIp: string;
  createdAtMs: number;
}

export interface AuditLog {
  id: string;
  timestamp: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: string;
  ipAddress: string | null;
}

export class InMemoryStore {
  users = new Map<string, User>();
  sessions = new Map<string, UserSession>();
  passwordResetOtps = new Map<string, PasswordResetOtpRecord>();
  academicYears = new Map<string, AcademicYear>();
  classes = new Map<string, ClassRecord>();
  sections = new Map<string, SectionRecord>();
  teacherAssignments = new Map<string, TeacherAssignment>();
  students = new Map<string, Student>();
  enrollments = new Map<string, StudentEnrollment>();
  studentAttendance = new Map<string, StudentAttendance>(); // key: `${enrollmentId}:${date}`
  staffAttendance = new Map<string, StaffAttendance>(); // key: `${staffId}:${date}`
  attendanceLocks = new Map<string, AttendanceLock>();
  holidays = new Map<string, Holiday>();
  weeklyOffs = new Map<string, WeeklyOff>();
  auditLogs: AuditLog[] = [];

  schoolSettings: SchoolSettings = {
    schoolName: (process.env.SCHOOL_NAME || 'AcadAura Demo Academy').trim(),
    schoolCode: (process.env.SCHOOL_CODE || 'ACADAURA').trim(),
    tagline: 'Structured Attendance Workspace for Schools',
    address: 'Sector 14, Academic Enclave',
    phone: '+91 98000 00000',
    email: (process.env.SEED_PRINCIPAL_EMAIL || 'principal@acadaura.school').trim().toLowerCase(),
    principalName: (process.env.SEED_PRINCIPAL_NAME || 'Principal Administrator').trim(),
    establishedYear: '2024',
    logoUrl: '',
    paidLeaveWeight: 1.0,
    unpaidLeaveWeight: 0.0,
    halfDayPresentWeight: 0.5,
    halfDayPaidLeaveWeight: 1.0,
    halfDayUnpaidLeaveWeight: 0.5,
    allowTeacherEditSameDay: true,
    inactivityTimeoutMinutes: 15,
    maxSessionLifetimeHours: 8,
  };

  constructor() {
    this.seedInitialData();
  }

  private seedInitialData(): void {
    const now = new Date().toISOString();
    const today = todayKolkata();

    // Default Weekly Off: Sunday
    this.weeklyOffs.set('wo_sun', {
      id: 'wo_sun',
      dayName: 'Sunday',
      scope: 'all',
      isActive: true,
    });

    // Academic Years
    this.academicYears.set('ay_2026_27', {
      id: 'ay_2026_27',
      name: '2026–27',
      startDate: '2026-04-01',
      endDate: '2027-03-31',
      status: 'active',
      notes: 'Default active academic session.',
      createdAt: now,
      activatedAt: now,
    });
    this.academicYears.set('ay_2027_28', {
      id: 'ay_2027_28',
      name: '2027–28',
      startDate: '2027-04-01',
      endDate: '2028-03-31',
      status: 'upcoming',
      notes: 'Upcoming academic session.',
      createdAt: now,
    });

    // Principal Account
    const pUid = (process.env.SEED_PRINCIPAL_UID || 'PRIN01').trim().toUpperCase();
    const pEmail = (process.env.SEED_PRINCIPAL_EMAIL || 'principal@acadaura.school').trim().toLowerCase();
    const pMobile = (process.env.SEED_PRINCIPAL_MOBILE || '9000000001').trim();
    const pName = (process.env.SEED_PRINCIPAL_NAME || 'Principal Administrator').trim();
    const pPw = (process.env.SEED_PRINCIPAL_PASSWORD || 'Principal@2026').trim();

    this.users.set('usr_prin_01', {
      id: 'usr_prin_01',
      uid: pUid,
      mobile: pMobile,
      email: pEmail,
      fullName: pName,
      role: 'principal',
      passwordHash: hashPassword(pPw),
      status: 'active',
      gender: 'Male',
      designation: 'Principal & School Administrator',
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      archivedBy: null,
    });

    // Sample Teachers
    const t1Pw = hashPassword('Teacher@123');
    this.users.set('stf_demo_01', {
      id: 'stf_demo_01',
      uid: '104201',
      mobile: '9876543210',
      email: 'ananya.sharma@acadaura.school',
      fullName: 'Ananya Sharma',
      role: 'staff',
      passwordHash: t1Pw,
      status: 'active',
      gender: 'Female',
      designation: 'Class Teacher',
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      archivedBy: null,
    });
    this.users.set('stf_demo_02', {
      id: 'stf_demo_02',
      uid: '104202',
      mobile: '9876543211',
      email: 'rohit.verma@acadaura.school',
      fullName: 'Rohit Verma',
      role: 'staff',
      passwordHash: t1Pw,
      status: 'active',
      gender: 'Male',
      designation: 'Senior Faculty',
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      archivedBy: null,
    });

    // Sample Classes & Sections
    this.classes.set('cls_5', {
      id: 'cls_5',
      name: 'Class 5',
      room: '101',
      displayOrder: 1,
      status: 'active',
      createdAt: now,
      archivedAt: null,
      archivedBy: null,
    });
    this.classes.set('cls_6', {
      id: 'cls_6',
      name: 'Class 6',
      room: '102',
      displayOrder: 2,
      status: 'active',
      createdAt: now,
      archivedAt: null,
      archivedBy: null,
    });

    this.sections.set('sec_5a', { id: 'sec_5a', classId: 'cls_5', name: 'A', status: 'active', createdAt: now });
    this.sections.set('sec_5b', { id: 'sec_5b', classId: 'cls_5', name: 'B', status: 'active', createdAt: now });
    this.sections.set('sec_6a', { id: 'sec_6a', classId: 'cls_6', name: 'A', status: 'active', createdAt: now });

    // Teacher Assignments
    this.teacherAssignments.set('asg_demo_01', {
      id: 'asg_demo_01',
      teacherId: 'stf_demo_01',
      classId: 'cls_5',
      sectionName: '',
      effectiveFrom: '2026-04-01',
      effectiveTo: null,
      isActive: true,
      assignedBy: 'usr_prin_01',
      createdAt: now,
    });
    this.teacherAssignments.set('asg_demo_02', {
      id: 'asg_demo_02',
      teacherId: 'stf_demo_02',
      classId: 'cls_6',
      sectionName: 'A',
      effectiveFrom: '2026-04-01',
      effectiveTo: null,
      isActive: true,
      assignedBy: 'usr_prin_01',
      createdAt: now,
    });

    // Sample Students & Enrollments
    const demoStudents: Array<{
      id: string;
      adm: string;
      name: string;
      gender: Gender;
      guardian: string;
      mobile: string;
      classId: string;
      sec: string;
      roll: string;
    }> = [
      { id: 'stu_01', adm: 'ADM-2026-1001', name: 'Aarav Gupta', gender: 'Male', guardian: 'Rajesh Gupta', mobile: '9811111101', classId: 'cls_5', sec: 'A', roll: '1' },
      { id: 'stu_02', adm: 'ADM-2026-1002', name: 'Diya Patel', gender: 'Female', guardian: 'Meera Patel', mobile: '9811111102', classId: 'cls_5', sec: 'A', roll: '2' },
      { id: 'stu_03', adm: 'ADM-2026-1003', name: 'Kabir Singh', gender: 'Male', guardian: 'Vikram Singh', mobile: '9811111103', classId: 'cls_5', sec: 'A', roll: '3' },
      { id: 'stu_04', adm: 'ADM-2026-1004', name: 'Ishita Nair', gender: 'Female', guardian: 'Suresh Nair', mobile: '9811111104', classId: 'cls_5', sec: 'B', roll: '1' },
      { id: 'stu_05', adm: 'ADM-2026-1005', name: 'Vihaan Joshi', gender: 'Male', guardian: 'Kiran Joshi', mobile: '9811111105', classId: 'cls_6', sec: 'A', roll: '1' },
      { id: 'stu_06', adm: 'ADM-2026-1006', name: 'Saanvi Kulkarni', gender: 'Female', guardian: 'Nitin Kulkarni', mobile: '9811111106', classId: 'cls_6', sec: 'A', roll: '2' },
    ];

    for (const s of demoStudents) {
      this.students.set(s.id, {
        id: s.id,
        admissionNo: s.adm,
        fullName: s.name,
        gender: s.gender,
        guardianName: s.guardian,
        guardianMobile: s.mobile,
        admissionDate: '2026-04-01',
        admissionAcademicYearId: 'ay_2026_27',
        lifecycleStatus: 'active',
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        archivedBy: null,
      });
      const enrId = `enr_${s.id}`;
      this.enrollments.set(enrId, {
        id: enrId,
        studentId: s.id,
        academicYearId: 'ay_2026_27',
        classId: s.classId,
        sectionName: s.sec,
        rollNo: s.roll,
        status: 'active',
        promotionDecision: 'admitted',
        previousEnrollmentId: null,
        remarks: '',
        enrolledAt: now,
        enrolledBy: 'usr_prin_01',
      });
    }

    // Seed initial audit log
    this.auditLogs.push({
      id: generateId('log'),
      timestamp: now,
      userId: 'usr_prin_01',
      userName: pName,
      userRole: 'principal',
      action: 'SYSTEM_INITIALIZED',
      targetType: 'school_settings',
      targetId: '1',
      details: `AcadAura workspace initialized for ${this.schoolSettings.schoolName} (${today}).`,
      ipAddress: '127.0.0.1',
    });
  }
}

export const store = new InMemoryStore();

export function sanitizeUser(row: User | null | undefined) {
  if (!row) return null;
  const out: Record<string, unknown> = {
    id: row.id,
    uid: row.uid,
    mobile: row.mobile,
    email: row.email,
    fullName: row.fullName,
    role: row.role,
    status: row.status,
    gender: row.gender || 'Male',
    designation:
      row.designation || (row.role === 'principal' ? 'Principal & School Administrator' : 'Teacher'),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
  if (row.archivedAt) out.archivedAt = toIso(row.archivedAt);
  if (row.archivedBy) out.archivedBy = row.archivedBy;
  return out;
}

export function writeAuditLog(params: {
  userId: string;
  userName: string;
  userRole: UserRole;
  action: string;
  details: string;
  targetType?: string | null;
  targetId?: string | null;
  ipAddress?: string | null;
}): void {
  store.auditLogs.unshift({
    id: generateId('log'),
    timestamp: new Date().toISOString(),
    userId: params.userId,
    userName: params.userName,
    userRole: params.userRole,
    action: params.action,
    targetType: params.targetType ?? null,
    targetId: params.targetId ?? null,
    details: params.details,
    ipAddress: params.ipAddress ?? null,
  });
  if (store.auditLogs.length > 500) {
    store.auditLogs.length = 500;
  }
}

export function checkCalendarDay(dateStr: string, target: 'student' | 'staff') {
  const scopes: CalendarScope[] = target === 'student' ? ['all', 'students_only'] : ['all', 'staff_only'];
  const dayName = dayOfWeekFromDateStr(dateStr);

  for (const off of store.weeklyOffs.values()) {
    if (off.isActive && off.dayName === dayName && scopes.includes(off.scope)) {
      return {
        isWorkingDay: false,
        reason: `Weekly Off (${dayName})`,
        kind: 'weekly_off',
      };
    }
  }

  const holidays = Array.from(store.holidays.values()).sort((a, b) =>
    a.startDate.localeCompare(b.startDate),
  );
  for (const hol of holidays) {
    if (hol.isActive && hol.startDate <= dateStr && dateStr <= hol.endDate && scopes.includes(hol.scope)) {
      return {
        isWorkingDay: false,
        reason: `Holiday: ${hol.name}`,
        kind: 'holiday',
      };
    }
  }

  return {
    isWorkingDay: true,
    reason: 'School Working Day',
    kind: 'working',
  };
}

export function getActiveAcademicYear(): AcademicYear | null {
  for (const ay of store.academicYears.values()) {
    if (ay.status === 'active') return ay;
  }
  return null;
}

export function isTeacherAssignedOnDate(
  teacherId: string,
  classId: string,
  sectionName: string,
  dateStr: string,
): boolean {
  const sec = sectionName || '';
  for (const ta of store.teacherAssignments.values()) {
    if (
      ta.teacherId === teacherId &&
      ta.classId === classId &&
      ta.isActive &&
      (ta.sectionName === '' || ta.sectionName === sec) &&
      ta.effectiveFrom <= dateStr &&
      (!ta.effectiveTo || ta.effectiveTo >= dateStr)
    ) {
      return true;
    }
  }
  return false;
}

export function lockKey(params: {
  scope: 'student' | 'staff';
  lockDate: string;
  academicYearId?: string | null;
  classId?: string | null;
  sectionName?: string;
}): string {
  if (params.scope === 'staff') {
    return `staff::::${params.lockDate}`;
  }
  return `student:${params.academicYearId || ''}:${params.classId || ''}:${params.sectionName || ''}:${params.lockDate}`;
}

export function getAttendanceLock(params: {
  scope: 'student' | 'staff';
  lockDate: string;
  academicYearId?: string | null;
  classId?: string | null;
  sectionName?: string;
}): AttendanceLock | null {
  return store.attendanceLocks.get(lockKey(params)) || null;
}

export function policyFromSettings(s: SchoolSettings) {
  return {
    paidLeaveWeight: s.paidLeaveWeight,
    unpaidLeaveWeight: s.unpaidLeaveWeight,
    halfDayPresentWeight: s.halfDayPresentWeight,
    halfDayPaidLeaveWeight: s.halfDayPaidLeaveWeight,
    halfDayUnpaidLeaveWeight: s.halfDayUnpaidLeaveWeight,
    allowTeacherEditSameDay: s.allowTeacherEditSameDay,
    inactivityTimeoutMinutes: s.inactivityTimeoutMinutes,
    maxSessionLifetimeHours: s.maxSessionLifetimeHours,
  };
}

export function computePayableContribution(
  status: string,
  policy: ReturnType<typeof policyFromSettings>,
): number {
  const map: Record<string, number> = {
    present: 1.0,
    absent: 0.0,
    paid_leave: policy.paidLeaveWeight,
    unpaid_leave: policy.unpaidLeaveWeight,
    half_day_present: policy.halfDayPresentWeight,
    half_day_paid_leave: policy.halfDayPaidLeaveWeight,
    half_day_unpaid_leave: policy.halfDayUnpaidLeaveWeight,
  };
  return Number(map[status] ?? 0.0);
}

export function serializeAcademicYear(row: AcademicYear | null | undefined) {
  if (!row) return null;
  const out: Record<string, unknown> = {
    id: row.id,
    name: row.name,
    startDate: toDateStr(row.startDate),
    endDate: toDateStr(row.endDate),
    status: row.status,
    notes: row.notes || '',
    createdAt: toIso(row.createdAt),
  };
  if (row.activatedAt) out.activatedAt = toIso(row.activatedAt);
  if (row.closedAt) out.closedAt = toIso(row.closedAt);
  if (row.closedBy) out.closedBy = row.closedBy;
  return out;
}

export function serializeSchool(s: SchoolSettings) {
  return {
    name: s.schoolName || 'AcadAura School',
    code: s.schoolCode || 'ACADAURA',
    tagline: s.tagline || '',
    address: s.address || '',
    phone: s.phone || '',
    email: s.email || '',
    principalName: s.principalName || '',
    establishedYear: s.establishedYear || '',
    logoUrl: s.logoUrl || '',
  };
}

export function findLoginUser(rawIdentifier: unknown): User | null {
  const ident = compactIdentifier(rawIdentifier);
  if (!ident) return null;
  const lowered = ident.toLowerCase();
  const variants = mobileVariants(ident);
  const variantSet = new Set(variants);

  // 1. Exact priority: UID > mobile > email
  for (const u of store.users.values()) {
    if (u.uid.toLowerCase() === lowered) return u;
  }
  if (variants.length > 0) {
    for (const u of store.users.values()) {
      if (variantSet.has(u.mobile)) return u;
    }
  }
  for (const u of store.users.values()) {
    if (u.email.toLowerCase() === lowered) return u;
  }

  // 2. Tolerant fallback (compacted identifiers)
  let bestRank: number | null = null;
  let bestUser: User | null = null;
  for (const u of store.users.values()) {
    let rank: number | null = null;
    if (compactIdentifier(u.uid).toLowerCase() === lowered) rank = 0;
    else if (variantSet.has(compactIdentifier(u.mobile))) rank = 1;
    else if (compactIdentifier(u.email).toLowerCase() === lowered) rank = 2;
    if (rank !== null && (bestRank === null || rank < bestRank)) {
      bestRank = rank;
      bestUser = u;
    }
  }
  if (bestUser) return bestUser;

  // 3. Single active principal fallback via school_settings.email
  if (ident.includes('@') && compactIdentifier(store.schoolSettings.email).toLowerCase() === lowered) {
    const principals = Array.from(store.users.values()).filter(
      (u) => u.role === 'principal' && u.status === 'active',
    );
    if (principals.length === 1) return principals[0];
  }

  return null;
}
