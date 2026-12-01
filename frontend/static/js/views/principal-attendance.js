(function () {
  'use strict';
  const AA = window.AA;
  const TABS = [
    { id: 'student', label: 'Student Attendance', icon: 'calendar-check' },
    { id: 'staff', label: 'Staff Attendance', icon: 'people' },
    { id: 'history', label: 'Attendance History', icon: 'clock-history' },
    { id: 'locks', label: 'Attendance Locks', icon: 'lock' },
  ];
  const STAFF_OPTIONS = [
    ['present', 'Present'], ['absent', 'Absent'], ['paid_leave', 'Paid Leave'], ['unpaid_leave', 'Unpaid Leave'],
    ['half_day_present', 'Half-Day Present'], ['half_day_paid_leave', 'Half-Day Paid Leave'], ['half_day_unpaid_leave', 'Half-Day Unpaid Leave'], ['not_marked', 'Not Marked'],
  ];

  AA.views.principal.attendance = {
    async render(ctx) {
      const p = ctx.params || {};
      const S = {
        tab: TABS.some((t) => t.id === p.tab) ? p.tab : 'student',
        years: [], classes: [], ayId: '', historyAy: '',
        stuDate: p.date || AA.todayIST(), classId: p.classId || '', section: '', stuRoster: [], stuMeta: null,
        staffDate: AA.todayIST(), staffRoster: [], staffMeta: null,
      };
      const [ayRes, clsRes] = await Promise.all([AA.get('/api/academic-years', null, { ttl: 60000 }), AA.get('/api/classes', null, { ttl: 30000 })]);
      if (!ctx.alive()) return;
      if (ayRes.success) {
        S.years = ayRes.academicYears || [];
        const active = S.years.find((y) => y.status === 'active') || S.years[0];
        if (active) { S.ayId = active.id; S.historyAy = active.id; }
      }
      if (clsRes.success) {
        S.classes = clsRes.classes || [];
        if (!S.classId && S.classes[0]) { S.classId = S.classes[0].id; S.section = (S.classes[0].sections || [])[0] || ''; }
        else if (S.classId) { const c = S.classes.find((x) => x.id === S.classId); S.section = (c && c.sections && c.sections[0]) || ''; }
      }

      ctx.el.innerHTML = '<div id="tabs"></div><div id="tab-body"></div>';
      const tabsEl = ctx.el.querySelector('#tabs');
      const body = ctx.el.querySelector('#tab-body');
      const drawTabs = (syncScroll) => {
        AA.updateTabs(tabsEl, TABS, S.tab, 'data-tab', syncScroll);
      };
      const selectTab = (nextId, dir) => {
        if (!nextId || nextId === S.tab || !TABS.some((t) => t.id === nextId)) return;
        const prevIdx = TABS.findIndex((t) => t.id === S.tab);
        const nextIdx = TABS.findIndex((t) => t.id === nextId);
        S.tab = nextId;
        drawTabs(true);
        AA.animateTabPanel(body, dir || (nextIdx >= prevIdx ? 1 : -1));
        draw();
      };
      tabsEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-tab]'); if (!b) return;
        selectTab(b.dataset.tab);
      });
      AA.bindTabSwipe({ el: body, tabsEl, tabs: TABS, getActive: () => S.tab, onSelect: selectTab, ctx });
      const className = () => ((S.classes.find((c) => c.id === S.classId) || {}).name || '');

      const metaAlert = (meta, date, kind) => {
        if (!meta) return '';
        const bad = !meta.calendar?.isWorkingDay || meta.isFutureDate || meta.lock?.isLocked;
        if (!bad) return '';
        let msg = '';
        if (meta.isFutureDate) msg += kind === 'staff' ? '<strong>Future staff attendance cannot be marked.</strong> ' : '<strong>Future dates cannot be marked.</strong> ';
        if (!meta.isFutureDate && !meta.calendar?.isWorkingDay) msg += kind === 'staff'
          ? `<strong>Non-Working Day (Staff):</strong> ${AA.esc(meta.calendar?.reason)}. ` : `<strong>Non-Working Day:</strong> ${AA.esc(meta.calendar?.reason)}. Student attendance is disabled. `;
        if (meta.lock?.isLocked) msg += kind === 'staff' ? `<strong>Staff attendance is locked for ${AA.esc(date)}.</strong>` : '<strong>Locked Attendance:</strong> Marked attendance is locked against edits.';
        return `<div class="alert alert-warning d-flex flex-wrap justify-content-between align-items-center gap-2 py-2 small"><div><i class="bi bi-exclamation-triangle me-2"></i>${msg}</div>
          ${meta.lock?.isLocked ? '<button type="button" class="btn btn-sm btn-warning" data-unlock><i class="bi bi-unlock me-1"></i>Unlock with Reason</button>' : ''}</div>`;
      };

      /* ---------------------------------------------------------- STUDENT */
      function drawStudent() {
        const cls = S.classes.find((c) => c.id === S.classId); const secs = (cls && cls.sections) || [];
        body.innerHTML = `
          <div class="aa-card mb-3"><div class="row g-3">
            <div class="col-12 col-sm-6 col-lg-3"><label class="form-label">Academic Year</label><select class="form-select form-select-sm" id="f-ay">${S.years.map((y) => `<option value="${y.id}"${y.id === S.ayId ? ' selected' : ''}>${AA.esc(y.name)} (${y.status})</option>`).join('')}</select></div>
            <div class="col-12 col-sm-6 col-lg-3"><label class="form-label">Class</label><select class="form-select form-select-sm" id="f-class">${S.classes.length === 0 ? '<option value="">No active classes</option>' : AA.options(S.classes, S.classId)}</select></div>
            <div class="col-12 col-sm-6 col-lg-3"><label class="form-label">Section</label><select class="form-select form-select-sm" id="f-sec"${secs.length === 0 ? ' disabled' : ''}>${secs.length === 0 ? '<option value="">Single Batch</option>' : secs.map((s) => `<option value="${AA.esc(s)}"${s === S.section ? ' selected' : ''}>Section ${AA.esc(s)}</option>`).join('')}</select></div>
            <div class="col-12 col-sm-6 col-lg-3"><label class="form-label">Date</label><input class="form-control form-control-sm" type="date" id="f-date" max="${AA.todayIST()}" value="${AA.esc(S.stuDate)}"></div>
          </div></div>
          <div id="meta-alert"></div><div class="aa-card" id="stu-card">${AA.skeleton(4)}</div>`;
        body.querySelector('#f-ay').onchange = (e) => { S.ayId = e.target.value; loadStudent(); };
        body.querySelector('#f-class').onchange = (e) => {
          S.classId = e.target.value; const c = S.classes.find((x) => x.id === S.classId); S.section = (c && c.sections && c.sections[0]) || ''; drawStudent();
        };
        body.querySelector('#f-sec').onchange = (e) => { S.section = e.target.value; loadStudent(); };
        body.querySelector('#f-date').onchange = (e) => { S.stuDate = e.target.value; loadStudent(); };
        loadStudent();
      }

      async function loadStudent() {
        const card = body.querySelector('#stu-card'); if (!card) return;
        if (!S.ayId || !S.classId || !S.stuDate) { card.innerHTML = AA.empty('journal-text', 'Select a class and date.'); return; }
        card.innerHTML = AA.skeleton(4);
        const res = await AA.get('/api/attendance/student', { academicYearId: S.ayId, classId: S.classId, sectionName: S.section, date: S.stuDate });
        if (!ctx.alive() || S.tab !== 'student') return;
        if (!res.success) {
          AA.toast(res.error || 'Failed to load student attendance.', 'error');
          card.innerHTML = AA.errorRetry(res.error || 'Failed to load student attendance.');
          const rb = card.querySelector('[data-retry]');
          if (rb) rb.onclick = () => loadStudent();
          return;
        }
        S.stuRoster = res.roster || []; S.stuMeta = res;
        const alertBox = body.querySelector('#meta-alert'); alertBox.innerHTML = metaAlert(res, S.stuDate, 'student');
        const ub = alertBox.querySelector('[data-unlock]');
        if (ub) ub.onclick = async () => {
          const ok = await AA.att.unlock({ scope: 'student', academicYearId: S.ayId, classId: S.classId, sectionName: S.section, date: S.stuDate, label: `${className()} ${S.section ? 'Sec ' + S.section : ''} (${S.stuDate})` });
          if (ok) loadStudent();
        };
        const canEdit = !!res.canEdit;
        card.innerHTML = `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">${AA.att.countsHtml(S.stuRoster, false)}
          ${canEdit && S.stuRoster.length ? `<div class="d-flex flex-wrap gap-2"><button class="btn btn-sm btn-outline-success" data-all="present">Mark All Present</button><button class="btn btn-sm btn-outline-danger" data-all="absent">Mark All Absent</button>
            <button class="btn btn-sm btn-primary" id="save-stu"><i class="bi bi-save me-1"></i>Save Attendance</button><button class="btn btn-sm btn-outline-dark" id="lock-stu"><i class="bi bi-lock me-1"></i>Lock Day</button></div>` : ''}</div>
          ${S.stuRoster.length === 0 ? AA.empty('people', 'No enrolled active students found for this class/section and academic year.') :
            `<div id="roster-host">${AA.att.rosterTable(S.stuRoster, { idKey: 'enrollmentId', canEdit, showStatusBadge: true, clearLabel: 'Clear' })}</div>`}`;
        if (!S.stuRoster.length) return;
        const host = card.querySelector('#roster-host');
        const refresh = () => { card.querySelector('[data-counts]').outerHTML = AA.att.countsHtml(S.stuRoster, false); };
        AA.att.bindRoster(host, S.stuRoster, 'enrollmentId', refresh);
        card.querySelectorAll('[data-all]').forEach((b) => { b.onclick = () => AA.att.markAll(host, S.stuRoster, b.dataset.all, refresh); });
        const save = card.querySelector('#save-stu');
        if (save) save.onclick = async () => {
          save.disabled = true; save.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving...';
          const r = await AA.post('/api/attendance/student', { academicYearId: S.ayId, classId: S.classId, sectionName: S.section, date: S.stuDate,
            records: S.stuRoster.map((x) => ({ studentId: x.studentId, enrollmentId: x.enrollmentId, status: x.status, note: x.note })) });
          if (r.success) { AA.toast(r.message || 'Student attendance saved.'); loadStudent(); } else { AA.toast(r.error || 'Failed to save student attendance.', 'error'); save.disabled = false; save.innerHTML = '<i class="bi bi-save me-1"></i>Save Attendance'; }
        };
        const lock = card.querySelector('#lock-stu');
        if (lock) lock.onclick = async () => {
          lock.disabled = true;
          const r = await AA.post('/api/attendance/locks/lock', { scope: 'student', academicYearId: S.ayId, classId: S.classId, sectionName: S.section, date: S.stuDate });
          if (r.success) { AA.toast('Student attendance locked.'); loadStudent(); } else { lock.disabled = false; AA.toast(r.error || 'Failed to lock attendance.', 'error'); }
        };
      }

      /* ------------------------------------------------------------ STAFF */
      function drawStaff() {
        body.innerHTML = `<div class="aa-card mb-3 d-flex flex-wrap align-items-center justify-content-between gap-2">
            <div class="d-flex flex-wrap align-items-center gap-2"><label class="form-label mb-0">Staff Attendance Date:</label><input class="form-control form-control-sm w-auto" type="date" id="s-date" max="${AA.todayIST()}" value="${AA.esc(S.staffDate)}"></div>
            <div id="staff-actions" class="d-flex flex-wrap gap-2"></div></div>
          <div id="meta-alert"></div><div class="aa-card" id="staff-card">${AA.skeleton(4)}</div>`;
        body.querySelector('#s-date').onchange = (e) => { S.staffDate = e.target.value; loadStaff(); };
        loadStaff();
      }

      async function loadStaff() {
        const card = body.querySelector('#staff-card'); if (!card || !S.staffDate) return;
        card.innerHTML = AA.skeleton(4);
        const res = await AA.get('/api/attendance/staff', { date: S.staffDate });
        if (!ctx.alive() || S.tab !== 'staff') return;
        if (!res.success) {
          card.innerHTML = AA.errorRetry(res.error || 'Failed to load staff attendance.');
          const rb = card.querySelector('[data-retry]');
          if (rb) rb.onclick = () => loadStaff();
          return;
        }
        S.staffRoster = res.roster || []; S.staffMeta = res;
        const canEdit = !!res.canEdit;
        const alertBox = body.querySelector('#meta-alert'); alertBox.innerHTML = metaAlert(res, S.staffDate, 'staff');
        const ub = alertBox.querySelector('[data-unlock]');
        if (ub) ub.onclick = async () => { const ok = await AA.att.unlock({ scope: 'staff', date: S.staffDate, label: `Staff Attendance (${S.staffDate})` }); if (ok) loadStaff(); };
        const actions = body.querySelector('#staff-actions');
        actions.innerHTML = canEdit && S.staffRoster.length ? `<button class="btn btn-sm btn-outline-success" id="all-present">Mark All Present</button>
          <button class="btn btn-sm btn-primary" id="save-staff"><i class="bi bi-save me-1"></i>Save Staff Attendance</button><button class="btn btn-sm btn-outline-dark" id="lock-staff"><i class="bi bi-lock me-1"></i>Lock Day</button>` : '';
        card.innerHTML = S.staffRoster.length === 0 ? AA.empty('people', 'No active Teachers / Staff accounts found.', 'Add teachers in People → Teachers & Staff.') :
          `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>UID</th><th>Teacher Name</th><th>Attendance Status</th><th>Remarks</th></tr></thead><tbody>
          ${S.staffRoster.map((r) => `<tr data-row="${AA.esc(r.staffId)}"><td class="mono">${AA.esc(r.uid)}</td><td><div class="fw-semibold">${AA.esc(r.fullName)}</div><div class="small text-secondary">${AA.esc(r.designation || 'Teacher')}</div></td>
            <td><select class="form-select form-select-sm aa-col-select" data-status${canEdit ? '' : ' disabled'}>${STAFF_OPTIONS.map(([v, l]) => `<option value="${v}"${v === r.status ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
            <td><input class="form-control form-control-sm aa-col-remark" data-remarks value="${AA.esc(r.remarks || '')}" placeholder="Optional note..."${canEdit ? '' : ' disabled'}></td></tr>`).join('')}</tbody></table></div>`;
        card.onchange = (e) => {
          if (!e.target.matches('[data-status]')) return;
          const row = S.staffRoster.find((r) => r.staffId === e.target.closest('tr').dataset.row); if (row) row.status = e.target.value;
        };
        card.oninput = (e) => {
          if (!e.target.matches('[data-remarks]')) return;
          const row = S.staffRoster.find((r) => r.staffId === e.target.closest('tr').dataset.row); if (row) row.remarks = e.target.value;
        };
        const ap = actions.querySelector('#all-present');
        if (ap) ap.onclick = () => { S.staffRoster.forEach((r) => { r.status = 'present'; }); card.querySelectorAll('[data-status]').forEach((s) => { s.value = 'present'; }); };
        const sv = actions.querySelector('#save-staff');
        if (sv) sv.onclick = async () => {
          sv.disabled = true; sv.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving...';
          const r = await AA.post('/api/attendance/staff', { date: S.staffDate, records: S.staffRoster.map((x) => ({ staffId: x.staffId, status: x.status, remarks: x.remarks })) });
          if (r.success) { AA.toast(r.message || 'Staff attendance saved.'); loadStaff(); } else { AA.toast(r.error || 'Failed to save staff attendance.', 'error'); sv.disabled = false; sv.innerHTML = '<i class="bi bi-save me-1"></i>Save Staff Attendance'; }
        };
        const lk = actions.querySelector('#lock-staff');
        if (lk) lk.onclick = async () => {
          lk.disabled = true;
          const r = await AA.post('/api/attendance/locks/lock', { scope: 'staff', date: S.staffDate });
          if (r.success) { AA.toast('Staff attendance locked.'); loadStaff(); } else { lk.disabled = false; AA.toast(r.error || 'Failed to lock staff attendance.', 'error'); }
        };
      }

      /* ---------------------------------------------------------- HISTORY */
      function drawHistory() {
        body.innerHTML = `<div class="aa-card"><div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3"><h3 class="aa-card-title">Student Attendance History</h3>
          <select class="form-select form-select-sm w-auto" id="h-ay"><option value="all">All Academic Years</option>${S.years.map((y) => `<option value="${y.id}"${y.id === S.historyAy ? ' selected' : ''}>${AA.esc(y.name)}</option>`).join('')}</select></div>
          <div id="h-list">${AA.skeleton(4)}</div></div>`;
        const load = async () => {
          const list = body.querySelector('#h-list'); list.innerHTML = AA.skeleton(4);
          const res = await AA.get('/api/attendance/student/history', { academicYearId: S.historyAy || 'all', classId: S.classId || 'all' });
          if (!ctx.alive() || S.tab !== 'history') return;
          const rows = res.success ? res.history || [] : [];
          list.innerHTML = rows.length === 0 ? AA.empty('clock-history', 'No historical attendance records found.') : AA.att.historyTable(rows, { actionLabel: 'Open Day' });
          list.onclick = (e) => {
            const b = e.target.closest('[data-open]'); if (!b) return;
            const h = rows[+b.dataset.open];
            S.ayId = h.academicYearId; S.classId = h.classId; S.section = h.sectionName || ''; S.stuDate = h.date; selectTab('student', -1);
          };
        };
        body.querySelector('#h-ay').onchange = (e) => { S.historyAy = e.target.value; load(); };
        load();
      }

      /* ------------------------------------------------------------ LOCKS */
      function drawLocks() {
        body.innerHTML = `<div class="aa-card"><h3 class="aa-card-title">Attendance Lock &amp; Unlock Audit</h3><div class="aa-card-sub mb-3">Locked registers require an explicit Principal unlock reason before editing.</div><div id="l-list">${AA.skeleton(4)}</div></div>`;
        const load = async () => {
          const list = body.querySelector('#l-list');
          const res = await AA.get('/api/attendance/locks');
          if (!ctx.alive() || S.tab !== 'locks') return;
          const locks = res.success ? res.locks || [] : [];
          list.innerHTML = locks.length === 0 ? AA.empty('lock', 'No locked attendance dates recorded yet.') :
            `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Date</th><th>Scope</th><th>Class / Section</th><th>Status</th><th>Last Unlock Reason</th><th>Action</th></tr></thead><tbody>
            ${locks.map((l, i) => `<tr><td class="mono">${AA.esc(l.lockDate)}</td><td class="text-capitalize">${AA.esc(l.scope)}</td>
              <td>${l.scope === 'staff' ? 'All Teaching Staff' : AA.esc((l.className || l.classId) + ' ' + (l.sectionName ? 'Sec ' + l.sectionName : ''))}</td>
              <td>${l.isLocked ? AA.badge('Locked', 'primary') : AA.badge('Unlocked', 'success')}</td><td>${AA.esc(l.unlockReason || '-')}</td>
              <td>${l.isLocked ? `<button class="btn btn-sm btn-outline-warning" data-unlock="${i}">Unlock</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
          list.onclick = async (e) => {
            const b = e.target.closest('[data-unlock]'); if (!b) return;
            const l = locks[+b.dataset.unlock];
            const ok = await AA.att.unlock({ scope: l.scope, academicYearId: l.academicYearId, classId: l.classId, sectionName: l.sectionName, date: l.lockDate, label: `${l.scope} on ${l.lockDate}` });
            if (ok) load();
          };
        };
        load();
      }

      function draw() { ({ student: drawStudent, staff: drawStaff, history: drawHistory, locks: drawLocks })[S.tab](); }
      drawTabs(); draw();
    },
  };
})();
