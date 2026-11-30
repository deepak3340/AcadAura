# AcadAura — Test Results

## Backend (`python -m unittest discover -s backend/tests`)

21 tests, all passing: security/session rules, attendance & lock rules, promotions, Excel export, plus new regression tests
for login by UID / mobile / email (including whitespace/NBSP/zero-width values, `+91` phone formats and the school-settings email)
rate-limit/spoofing, CSRF, request-size, audit-log masking and Excel-formula tests, and a query-budget test proving a month-long register costs 2 calendar queries instead of 56.

## UI smoke test (`tests/e2e`)

45 checks, 0 JavaScript errors: login with the Principal's **email**, create class/teacher/students, every Principal screen and tab
(dashboard, attendance incl. save, staff attendance, history, locks, people incl. promotion, classes & years, reports, settings,
profile modal), teacher login by email (different case) / mobile / UID, and every Teacher screen.

## Not covered by automation

Real Supabase latency, Excel download in a browser, printing, and visual/responsive checks — verify these manually.
