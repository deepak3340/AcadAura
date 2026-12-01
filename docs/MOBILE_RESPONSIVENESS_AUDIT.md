# AcadAura — Mobile & Tablet Responsiveness Audit (`Phase 6`)

**Date:** 2026-11-30  
**Target Viewports Audited:** `320px`, `360px`, `375px`, `390px`, `430px`, `576px`, `768px`, `1024px`, `1366px`, `1440px`

---

## 1. Audit Summary

The desktop layout (`1024px+`) and off-canvas tablet/mobile sidebar drawer (`<= 991.98px`) already preserve AcadAura's core visual identity (`#4f46e5`, `#f6f7fb`, `#0f172a`, Plus Jakarta Sans / JetBrains Mono). However, inspection across narrow mobile (`320px–430px`) and portrait tablet (`576px–768px`) viewports uncovered 10 concrete layout, overflow, and touch-target defects.

---

## 2. Breakpoint Issues Found

| # | Affected Area / File | Viewport Range | Issue Identified | Planned Fix |
|---|---|---|---|---|
| 1 | `.aa-seg` attendance control (`app.css`, `attendance-shared.js`) | `320px–575px` | 4-button horizontal `inline-flex` strip (`Present \| Absent \| Leave \| Clear`) stays single-row inside tables, forcing wide horizontal scroll and cramped ~30px tap height | Switch `.aa-seg` to a 2x2 CSS grid below `576px` with `36px+` tap height; add `aa-col-remark` minimum width on optional remark inputs |
| 2 | Dashboard & Summary Stat Cards (`core.js`, `principal-dashboard.js`, `staff-dashboard.js`) | `320px–575px` | `col-6` forces 2-column grid at `320px` (each card ~136px wide), clipping KPI values, donut chart, and quick-action labels | Use `col-12 col-sm-6 col-lg-3` (1-up at `<576px`, 2-up at `576px–991px`, 4-up at `992px+`) |
| 3 | Top Navigation Bar (`app.css`, `app.js`) | `320px–430px` | Topbar horizontal padding (`1.25rem`) and `gap: 1rem` crowd title, AY badge, and profile avatar on narrow phones | Tighten mobile topbar spacing (`padding: .55rem .75rem; gap: .5rem;`), ensure `40px` min tap target on menu/profile buttons, cap badge width |
| 4 | Login & Forgot Password Cards (`app.css`, `forgot-password.js`) | `320px–430px` | `padding: 2rem` + `p-4` wastes horizontal width on 320px screens; `.aa-step-bar` (`Email`, `Verify OTP`, `New Password`) truncates; `.aa-otp-input` `letter-spacing: .45rem` clips; resend/footer rows lack `flex-wrap` | Responsive mobile padding (`1.25rem`, `p-3 p-sm-4`), compact step labels/padding on `<480px`, scaled `.aa-otp-input` sizing, `flex-wrap gap-2` action rows |
| 5 | Attendance & Report Filter Grids (`principal-attendance.js`, `staff-attendance.js`, `principal-reports.js`, `principal-people.js`) | `320px–575px` | `col-6` squashes `<select>` and `<input type="date">` controls side-by-side at 320px | Use `col-12 col-sm-6 col-lg-3` (and `col-12 col-sm-6 col-lg` in Reports) |
| 6 | Audit Search Input (`principal-settings.js`) | `320px–430px` | Inline `style="min-width:260px"` on `#audit-q` overflows card header on 320px viewports | Replace inline `min-width:260px` with responsive `.aa-search-input` (`width: 100%; max-width: 300px;`) |
| 7 | Card Headers & Inline Action Rows (`principal-classes.js`, `principal-dashboard.js`, `staff-dashboard.js`, `staff-account.js`, `common-dialogs.js`, `app.js`) | `320px–575px` | Flex headers and list rows (`d-flex justify-content-between`) lack `flex-wrap gap-2`, causing text collision or button clipping | Add `flex-wrap gap-2` and `min-w-0` across headers, archived rows, sessions card, and modal button strips |
| 8 | Inline Table Controls (`principal-attendance.js`, `principal-people.js`) | `320px–767px` | Staff attendance status `<select>` / remarks `<input>` and promotion table selects collapse too narrow inside tables | Add `.aa-col-select` (`min-width: 150px`) and `.aa-col-remark` (`min-width: 170px`) inside scrollable `.aa-table-wrap` containers |
| 9 | Results & Summary Tables (`principal-reports.js`, `staff-account.js`) | `320px–1024px` | Used bare `.table-responsive` instead of `.aa-table-wrap`, and `.aa-tabs` lacks smooth touch momentum scrolling | Standardize on `.aa-table-wrap` (`-webkit-overflow-scrolling: touch`), add touch-friendly horizontal scroll styling to `.aa-tabs` |
| 10 | Document Horizontal Overflow Risk (`app.css`) | `320px–767px` | Wide child tables or shadows could trigger horizontal page scroll without clipping | Apply `overflow-x: clip` on `body` and `.aa-main` (preserves sticky `.aa-topbar`) |
