# AcadAura — Mobile & Tablet Responsiveness Fix Log (`Phase 6`)

**Date:** 2026-11-30  
**Scope:** Responsive CSS and Vanilla JS layout adjustments across `320px–1440px` without modifying brand colors, typography, or desktop structure.

---

## Summary of Fixes Applied

| File | Changes Made | Viewports Improved |
|---|---|---|
| `frontend/static/css/app.css` | - Applied `overflow-x: clip` on `body` and `.aa-main` (prevents page-level horizontal scroll while keeping sticky `.aa-topbar`).<br>- Added `.aa-search-input`, `.aa-section-add`, `.aa-col-select`, `.aa-col-remark`, and smooth touch scrolling (`-webkit-overflow-scrolling: touch`) on `.aa-table-wrap` and `.aa-tabs`.<br>- Added `@media (max-width: 767.98px)` rules for comfortable `40px–44px` tap targets (`#menu-btn`, `#profile-btn`, `.aa-nav button`), compact topbar, and full-width search inputs.<br>- Added `@media (max-width: 575.98px)` rules converting `.aa-seg` (Present / Absent / Leave / Clear) into a clean 2x2 grid (`min-height: 36px`), compacting `.aa-login-card` / `.aa-step-bar` / `.aa-otp-input`, and truncating `.aa-topbar #aa-ay .badge` cleanly. | `320px–991.98px` |
| `frontend/static/js/core.js` | Updated `AA.stat` cards from `col-6 col-lg-3` to `col-12 col-sm-6 col-lg-3` with `min-w-0` so small screens (`320px–575px`) stack neatly while tablets keep 2-column and desktop keeps 4-column layout. | `320px–575px` |
| `frontend/static/js/app.js` | Added `min-w-0 flex-grow-1` on topbar title container and `flex-wrap` on profile modal action strip. | `320px–767px` |
| `frontend/static/js/views/forgot-password.js` | Used responsive card padding (`p-3 p-sm-4`) and `flex-wrap gap-2` on OTP resend, switch-email/back-to-login, and password-hint rows. | `320px–575px` |
| `frontend/static/js/views/attendance-shared.js` | Added `.aa-col-remark` to inline roster note inputs so remarks remain usable inside scrollable attendance tables. | `320px–767px` |
| `frontend/static/js/views/common-dialogs.js` | Added `flex-wrap gap-2` on archived item rows and `col-12 col-sm-*` mobile stacking on archived student filter controls. | `320px–575px` |
| `frontend/static/js/views/principal-dashboard.js` | Switched custom donut/quick-action cards to `col-12 col-sm-6 col-lg-3` and added `flex-wrap gap-2` on class progress, audit trail, and archive cards. | `320px–767px` |
| `frontend/static/js/views/staff-dashboard.js` | Switched status card to `col-12 col-sm-6 col-lg-3` and added `flex-wrap gap-2` on assigned classes header. | `320px–767px` |
| `frontend/static/js/views/principal-attendance.js` | Changed attendance filter columns to `col-12 col-sm-6 col-lg-3`, wrapped staff date bar, and added `.aa-col-select` / `.aa-col-remark` on staff attendance table controls. | `320px–767px` |
| `frontend/static/js/views/staff-attendance.js` | Changed attendance mark filters to `col-12 col-sm-6 col-lg-3` and stacked history dropdown filters cleanly (`col-12 col-sm-auto`). | `320px–767px` |
| `frontend/static/js/views/principal-classes.js` | Added `flex-wrap gap-2` on class cards, replaced inline max-width with `.aa-section-add`, and switched modal date/order pairs to `col-12 col-sm-6`. | `320px–575px` |
| `frontend/static/js/views/principal-people.js` | Updated student filter columns (`col-12 col-sm-6 col-lg-3`), student profile detail rows (`col-12 col-sm-6`), and promotion table selects (`.aa-col-select`). | `320px–767px` |
| `frontend/static/js/views/principal-reports.js` | Switched report filters to `col-12 col-sm-6 col-lg` and standardized result tables on `.aa-table-wrap`. | `320px–767px` |
| `frontend/static/js/views/principal-settings.js` | Removed fixed `min-width:260px` on `#audit-q` (replaced with `.aa-search-input`) and added `flex-wrap gap-2` across holidays, weekly offs, and password reset rows. | `320px–767px` |
| `frontend/static/js/views/staff-account.js` | Updated monthly metric cards (`col-6 col-sm-4 col-md`), standardized `.aa-table-wrap`, and wrapped profile header / month-year filters / sessions card. | `320px–767px` |
