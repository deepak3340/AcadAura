# AcadAura — Manual Testing Guide

## Prerequisites

1. Configure `.env` with `DATABASE_URL` pointing to your Supabase PostgreSQL instance, `FLASK_SECRET_KEY`, `SEED_PRINCIPAL_UID`, and `SEED_PRINCIPAL_PASSWORD`.
2. Apply SQL migrations in Supabase SQL Editor (`supabase/migrations/001_acadaura_schema.sql` and `002_rls_policies.sql`).
3. Start the server (`python -m backend.app`, or `gunicorn -c gunicorn.conf.py backend.app:app`).

## End-to-End Verification Checklist

1. **Unconfigured Environment Check**: Without `DATABASE_URL`, opening `/` shows the non-secret Supabase setup banner on LoginScreen and `/api/health` returns `databaseConfigured: false`.
2. **Principal Sign-In**: Sign in with Principal UID (`SEED_PRINCIPAL_UID`) and verify the 6-module sidebar (Dashboard, Student Attendance, Staff Attendance, People & Promotions, Excel Reports, Settings).
3. **Academic Years & Classes**: Create `Class 5` (`A`, `B`) and `Class 6` (`A`), add a Teacher account, and create an effective-dated Teacher Assignment. Verify overlapping assignments return `409 Conflict`.
4. **Student Admissions & Attendance Rules**: Admit 3 students into `2026–27` `Class 5 Sec A`. Verify:
   - Future dates and Sunday weekly offs are blocked.
   - `students_only` holiday blocks Student Attendance while Staff Attendance remains open.
   - Leaving a student `not_marked` does not count them as `absent`.
   - Locking attendance blocks edits (`423 Locked`), and unlocking requires a >=5 character audit reason.
5. **Academic Year Promotion & Historical Accuracy**: Create `2027–28`, open People & Promotions, assign one student `promoted` to `Class 6`, one `repeated` in `Class 5`, and one `transferred`. Confirm the bulk summary modal, activate `2027–28`, and verify `2026–27` Class 5 daily/monthly reports still preserve all historical marks.
6. **Excel Export**: Download both Student and Staff `.xlsx` registers from Excel Reports and open in Microsoft Excel / LibreOffice Calc to verify columns, legends, and policy-weighted Payable Days.
