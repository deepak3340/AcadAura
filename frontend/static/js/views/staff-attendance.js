(function () {
  'use strict';
  const AA = window.AA;
  const TABS = [
    { id: 'mark', label: 'Mark Student Attendance', icon: 'calendar-check' },
    { id: 'classes', label: 'Assigned Classes & Rosters', icon: 'layers' },
    { id: 'history', label: 'Attendance History', icon: 'clock-history' },
  ];

  AA.views.staff.attendance = {
    async render(ctx) {
      const p = ctx.params || {};
      const S = {
        tab: TABS.some((t) => t.id === p.tab) ? p.tab : 'mark',
        years: [], classes: [], options: [], ayId: '', historyAyId: '',
        date: p.date || AA.todayIST(), classId: p.classId || '', section: p.sectionName || '',
        roster: [], meta: null,
        rosterClass: 'all', rosterSearch: '', historyClass: 'all',
      };

      const [ayRes, dashRes, clsRes] = await Promise.all([
        AA.get('/api/academic-years', null, { ttl: 60000 }), AA.get('/api/dashboard/teacher'), AA.get('/api/classes', null, { ttl: 30000 }),
      ]);
      if (!ctx.alive()) return;
      if (ayRes.success) {
        S.years = ayRes.academicYears || [];
        const active = S.years.find((y) => y.status === 'active') || S.years[0];
        if (active) { S.ayId = active.id; S.historyAyId = active.id; }
      }
      if (clsRes.success) S.classes = clsRes.classes || [];
      if (dashRes.success) {
        S.options = dashRes.assignedClasses || [];
        if (!p.classId && S.options.length) { S.classId = S.options[0].classId; S.section = S.options[0].sectionName || ''; }
      }

      ctx.el.innerHTML = `<div id="tabs"></div><div id="tab-body"></div>`;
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

      const sectionsFor = (classId) => {
        const cls = S.classes.find((c) => c.id === classId);
        const all = (cls && cls.sections) || [];
        const mine = S.options.filter((a) => a.classId === classId);
        if (mine.some((a) => !a.sectionName)) return all;
        return mine.map((a) => a.sectionName).filter(Boolean);
      };

      /* ------------------------------------------------------- MARK tab */
      function drawMark() {
        const hasAll = S.options.some((a) => a.classId === S.classId && !a.sectionName);
        body.innerHTML = `
          <div class="aa-card mb-3"><div class="row g-3">
            <div class="col-12 col-sm-6 col-lg-3"><label class="form-label">Academic Year</label><select class="form-select form-select-sm" id="f-ay">${S.years.map((y) => `<option value="${y.id}"${y.id === S.ayId ? ' selected' : ''}>${AA.esc(y.name)} (${y.status})</option>`).join('')}</select></div>
            <div class="col-12 col-sm-6 col-lg-3"><label class="form-label">Assigned Class</label><select class="form-select form-select-sm" id="f-class"><option value="">Select Assigned Class</option>${AA.options(S.classes, S.classId)}</select></div>
            <div class="col-12 col-sm-6 col-lg-3"><label class="form-label">Section</label><select class="form-select form-select-sm" id="f-sec">${hasAll ? `<option value=""${S.section === '' ? ' selected' : ''}>All Sections</option>` : ''}${sectionsFor(S.classId).map((s) => `<option value="${AA.esc(s)}"${s === S.section ? ' selected' : ''}>Section ${AA.esc(s)}</option>`).join('')}</select></div>
            <div class="col-12 col-sm-6 col-lg-3"><label class="form-label">Attendance Date</label><input class="form-control form-control-sm" type="date" id="f-date" max="${AA.todayIST()}" value="${AA.esc(S.date)}"></div>
          </div></div>
          <div id="mark-alerts"></div><div class="aa-card" id="mark-card">${AA.skeleton(4)}</div>`;
        body.querySelector('#f-ay').onchange = (e) => { S.ayId = e.target.value; loadRoster(); };
        body.querySelector('#f-class').onchange = (e) => {
          S.classId = e.target.value;
          const match = S.options.find((a) => a.classId === S.classId);
          S.section = (match && match.sectionName) || '';
          drawMark();
        };
        body.querySelector('#f-sec').onchange = (e) => { S.section = e.target.value; loadRoster(); };
        body.querySelector('#f-date').onchange = (e) => { S.date = e.target.value; loadRoster(); };
        loadRoster();
      }

      async function loadRoster() {
        const card = body.querySelector('#mark-card'); const alerts = body.querySelector('#mark-alerts');
        if (!card) return;
        if (!S.ayId || !S.classId || !S.date) { S.roster = []; S.meta = null; alerts.innerHTML = ''; card.innerHTML = AA.empty('journal-text', 'Select a class and date to load the roster.'); return; }
        card.innerHTML = AA.skeleton(4);
        const res = await AA.get('/api/attendance/student', { academicYearId: S.ayId, classId: S.classId, date: S.date, sectionName: S.section });
        if (!ctx.alive() || S.tab !== 'mark') return;
        S.meta = res; S.roster = res.success ? (res.roster || []) : [];
        const m = res; let a = '';
        if (!m.success) a += AA.alert('danger', m.error || 'Access restricted for this class or date.');
        else {
          if (m.isFutureDate) a += AA.alert('warning', 'Future attendance cannot be marked. Select today or an earlier working date.');
          if (!m.calendar?.isWorkingDay) a += AA.alert('warning', `${S.date} is marked as non-working for students (${m.calendar?.reason}). Marking is disabled.`, 'calendar-x');
          if (m.lock?.isLocked) a += AA.alert('warning', `Attendance for ${S.date} is locked by Principal (${m.lock.lockedByName || 'Admin'}). Contact the Principal if correction is needed.`, 'lock-fill');
          if (!m.isFutureDate && m.calendar?.isWorkingDay && !m.lock?.isLocked && !m.canEdit) a += AA.alert('warning', 'School policy restricts editing previously saved attendance for past dates. Contact the Principal for corrections.', 'lock-fill');
        }
        alerts.innerHTML = a;
        drawRoster();
      }

      function drawRoster() {
        const card = body.querySelector('#mark-card'); const canEdit = !!(S.meta && S.meta.canEdit);
        if (S.meta && !S.meta.success) {
          card.innerHTML = AA.errorRetry(S.meta.error || 'Failed to load student roster.');
          const rb = card.querySelector('[data-retry]');
          if (rb) rb.onclick = () => loadRoster();
          return;
        }
        card.innerHTML = `
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
            ${AA.att.countsHtml(S.roster, true)}
            ${canEdit && S.roster.length ? `<div class="d-flex flex-wrap gap-2"><button class="btn btn-sm btn-outline-success" data-all="present">Mark All Present</button>
              <button class="btn btn-sm btn-outline-danger" data-all="absent">Mark All Absent</button>
              <button class="btn btn-sm btn-primary" id="save-att"><i class="bi bi-save me-1"></i>Save Attendance</button></div>` : ''}</div>
          ${S.roster.length === 0 ? AA.empty('people', 'No enrolled students found for the selected class, section, and academic year.') :
            `<div id="roster-host">${AA.att.rosterTable(S.roster, { idKey: 'studentId', canEdit, showSection: true, showNote: true })}</div>`}`;
        if (!S.roster.length) return;
        const host = card.querySelector('#roster-host');
        const refreshCounts = () => { card.querySelector('[data-counts]').outerHTML = AA.att.countsHtml(S.roster, true); };
        AA.att.bindRoster(host, S.roster, 'studentId', refreshCounts);
        card.querySelectorAll('[data-all]').forEach((b) => { b.onclick = () => AA.att.markAll(host, S.roster, b.dataset.all, refreshCounts); });
        const save = card.querySelector('#save-att');
        if (save) save.onclick = async () => {
          save.disabled = true; save.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving...';
          const res = await AA.post('/api/attendance/student', {
            academicYearId: S.ayId, classId: S.classId, sectionName: S.section, date: S.date,
            records: S.roster.map((r) => ({ studentId: r.studentId, enrollmentId: r.enrollmentId, status: r.status, note: r.note || '' })),
          });
          if (res.success) {
            AA.toast(`Attendance saved: ${res.summary.presentCount} Present, ${res.summary.absentCount} Absent, ${res.summary.leaveCount} Leave, ${res.summary.notMarkedCount} Not Marked.`);
            loadRoster();
          } else { AA.toast(res.error || 'Failed to save attendance.', 'error'); save.disabled = false; save.innerHTML = '<i class="bi bi-save me-1"></i>Save Attendance'; }
        };
      }

      /* ---------------------------------------------------- CLASSES tab */
      function drawClasses() {
        body.innerHTML = `<div class="aa-card mb-3"><div class="row g-2">
          <div class="col-md-4"><select class="form-select form-select-sm" id="r-class"><option value="all">All Assigned Classes</option>${AA.options(S.classes, S.rosterClass)}</select></div>
          <div class="col-md-8"><div class="input-group input-group-sm"><span class="input-group-text bg-white"><i class="bi bi-search"></i></span>
            <input class="form-control" id="r-search" value="${AA.esc(S.rosterSearch)}" placeholder="Search assigned students by name, roll number, admission number..."></div></div></div></div>
          <div class="aa-card" id="r-list">${AA.skeleton(4)}</div>`;
        const load = async () => {
          const list = body.querySelector('#r-list'); list.innerHTML = AA.skeleton(4);
          const res = await AA.get('/api/students', { academicYearId: S.ayId, classId: S.rosterClass !== 'all' ? S.rosterClass : '', search: S.rosterSearch.trim() });
          if (!ctx.alive() || S.tab !== 'classes') return;
          const students = res.success ? res.students || [] : [];
          list.innerHTML = students.length === 0 ? AA.empty('people', 'No students found in your currently assigned classes.') :
            `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Roll No</th><th>Admission No</th><th>Student Name</th><th>Class &amp; Section</th><th>Guardian</th><th>Status</th></tr></thead><tbody>
            ${students.map((s) => `<tr><td class="mono">${AA.esc(s.rollNo || '-')}</td><td class="mono">${AA.esc(s.admissionNo || '-')}</td><td class="fw-semibold">${AA.esc(s.fullName)}</td>
              <td>${AA.esc(s.className)} ${s.sectionName ? 'Sec ' + AA.esc(s.sectionName) : ''}</td><td>${AA.esc(s.guardianName || '-')}${s.guardianMobile ? ` (${AA.esc(s.guardianMobile)})` : ''}</td>
              <td>${AA.badge(s.lifecycleStatus, AA.statusVariant(s.lifecycleStatus))}</td></tr>`).join('')}</tbody></table></div>`;
        };
        body.querySelector('#r-class').onchange = (e) => { S.rosterClass = e.target.value; load(); };
        body.querySelector('#r-search').oninput = AA.debounce((e) => { S.rosterSearch = e.target.value; load(); }, 300);
        load();
      }

      /* ---------------------------------------------------- HISTORY tab */
      function drawHistory() {
        body.innerHTML = `<div class="row g-2 mb-3">
          <div class="col-12 col-sm-6 col-md-auto"><select class="form-select form-select-sm" id="h-ay"><option value="all">All Academic Years</option>${S.years.map((y) => `<option value="${y.id}"${y.id === S.historyAyId ? ' selected' : ''}>${AA.esc(y.name)} (${y.status})</option>`).join('')}</select></div>
          <div class="col-12 col-sm-6 col-md-auto"><select class="form-select form-select-sm" id="h-class"><option value="all">All Assigned Classes</option>${AA.options(S.classes, S.historyClass)}</select></div></div>
          <div class="aa-card" id="h-list">${AA.skeleton(4)}</div>`;
        const load = async () => {
          const list = body.querySelector('#h-list'); list.innerHTML = AA.skeleton(4);
          const res = await AA.get('/api/attendance/student/history', { academicYearId: S.historyAyId === 'all' ? '' : S.historyAyId, classId: S.historyClass !== 'all' ? S.historyClass : '' });
          if (!ctx.alive() || S.tab !== 'history') return;
          const rows = res.success ? res.history || [] : [];
          list.innerHTML = rows.length === 0 ? AA.empty('clock-history', 'No saved attendance registers found for the selected filters.') : AA.att.historyTable(rows, { openLabel: 'Unlocked', actionLabel: 'Open Register', actionHeader: 'Register' });
          list.onclick = (e) => {
            const b = e.target.closest('[data-open]'); if (!b) return;
            const h = rows[+b.dataset.open];
            S.ayId = h.academicYearId; S.classId = h.classId; S.section = h.sectionName || ''; S.date = h.date; selectTab('mark', -1);
          };
        };
        body.querySelector('#h-ay').onchange = (e) => { S.historyAyId = e.target.value; load(); };
        body.querySelector('#h-class').onchange = (e) => { S.historyClass = e.target.value; load(); };
        load();
      }

      function draw() { (S.tab === 'mark' ? drawMark : S.tab === 'classes' ? drawClasses : drawHistory)(); }
      drawTabs(); draw();
    },
  };
})();
