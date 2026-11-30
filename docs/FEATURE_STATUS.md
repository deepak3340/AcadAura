> **Note:** this document was written for the previous React/TypeScript frontend. The frontend is now Vanilla JS + Bootstrap 5 (`frontend/static/js/views/*`); the same screens, flows, API and database apply.

# AcadAura — Feature Status

| Feature Area | Role Access | Implementation Files | Status |
| :--- | :--- | :--- | :--- |
| Sign-In (`UID` / Mobile / Email + `scrypt` Password) | Principal, Teacher | `backend/blueprints/auth_bp.py`, `src/components/login/LoginScreen.tsx` | Working & Tested |
| Session Timeout, Heartbeat, Multi-Device Revocation | Principal, Teacher | `backend/auth_middleware.py`, `backend/blueprints/auth_bp.py`, `src/context/AuthContext.tsx` | Working & Tested |
| Login Rate Limiting (5 failures / 15m -> HTTP 429) | Public Auth Endpoint | `backend/blueprints/auth_bp.py` | Working & Tested |
| Academic Year Create / Activate / Close (Single Active Index) | Principal | `backend/blueprints/management_bp.py`, `src/components/principal/PrincipalSettingsView.tsx` | Working & Tested |
| Manual Student Promotion / Repeat / Transfer / Drop | Principal | `backend/blueprints/management_bp.py`, `src/components/principal/PrincipalPeopleHub.tsx` | Working & Tested |
| Duplicate Enrollment Prevention & Confirmation Gate | Principal | `backend/blueprints/management_bp.py` | Working & Tested |
| Classes & Sections Management + Archive/Restore/Delete | Principal | `backend/blueprints/management_bp.py`, `src/components/principal/PrincipalClassesView.tsx` | Working & Tested |
| Teacher/Staff Accounts & Password Reset (Revokes Sessions) | Principal | `backend/blueprints/management_bp.py`, `backend/blueprints/auth_bp.py` | Working & Tested |
| Effective-Dated Teacher Assignments & Overlap Guard (`409`) | Principal | `backend/blueprints/management_bp.py` | Working & Tested |
| Student Attendance (`present`/`absent`/`leave`/`not_marked`) | Principal, Assigned Teacher | `backend/blueprints/attendance_bp.py`, `src/components/attendance/StudentAttendancePanel.tsx` | Working & Tested |
| Staff Attendance (7 Marked States + `not_marked`) | Principal | `backend/blueprints/attendance_bp.py`, `src/components/attendance/StaffAttendancePanel.tsx` | Working & Tested |
| Teacher Own Attendance & Monthly Payable Days Summary | Teacher | `backend/blueprints/attendance_bp.py`, `src/components/staff/StaffMyAttendanceView.tsx` | Working & Tested |
| Attendance Lock / Unlock with Mandatory >=5 Char Audit Reason | Principal | `backend/blueprints/attendance_bp.py` | Working & Tested |
| Holiday & Weekly Off Scopes (`all`, `students_only`, `staff_only`) | Principal | `backend/blueprints/reports_settings_bp.py`, `backend/domain.py` | Working & Tested |
| Student Reports (Daily/Monthly/Annual) & Excel `.xlsx` Export | Principal, Assigned Teacher | `backend/blueprints/reports_settings_bp.py`, `src/components/reports/ReportsCenter.tsx` | Working & Tested |
| Staff Monthly Reports & Excel `.xlsx` Export (`openpyxl`) | Principal | `backend/blueprints/reports_settings_bp.py` | Working & Tested |
| Audit Logs & Archives Recovery Center | Principal | `backend/blueprints/reports_settings_bp.py` | Working & Tested |
| Subjects, Timetables, Exams, Fees, Payroll, OTP Stubs | — | Excluded by Strict Scope | Intentionally Excluded |
