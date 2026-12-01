(function () {
  'use strict';
  const AA = window.AA;

  AA.views.principal.reports = {
    async render(ctx) {
      const today = AA.todayIST(); const [curY, curM] = today.split('-').map(Number);
      const S = {
        type: 'student', years: [], classes: [], staff: [],
        ayId: '', stuMode: 'monthly', classId: '', section: 'all', stuYear: curY, stuMonth: curM, stuDate: today,
        stuRows: [], stuDays: 0,
        staffMode: 'monthly', staffYear: curY, staffMonth: curM, staffDate: today, staffId: 'all',
        staffRows: [], staffDays: 0, disclaimer: '', loading: false,
      };
      const [ayRes, clsRes, stfRes] = await Promise.all([AA.get('/api/academic-years', null, { ttl: 60000 }), AA.get('/api/classes', null, { ttl: 30000 }), AA.get('/api/staff', null, { ttl: 30000 })]);
      if (!ctx.alive()) return;
      if (ayRes.success) { S.years = ayRes.academicYears || []; const a = S.years.find((y) => y.status === 'active') || S.years[0]; if (a) S.ayId = a.id; }
      if (clsRes.success) { S.classes = clsRes.classes || []; if (S.classes[0]) S.classId = S.classes[0].id; }
      if (stfRes.success) S.staff = stfRes.staff || [];

      ctx.el.innerHTML = `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-1"><div id="tabs" class="flex-grow-1"></div>
        <div class="mb-3"><button class="btn btn-success btn-sm" id="export-btn"><i class="bi bi-file-earmark-spreadsheet me-1"></i>Export Excel (.xlsx)</button></div></div>
        <div id="filters"></div><div id="results"></div>`;
      const $ = (s) => ctx.el.querySelector(s);

      const drawTabs = () => {
        $('#tabs').innerHTML = AA.tabs([{ id: 'student', label: 'Student Attendance Reports', icon: 'mortarboard' }, { id: 'staff', label: 'Staff Reports & Payable Days', icon: 'people' }], S.type);
      };
      $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (!b) return; S.type = b.dataset.tab; drawTabs(); drawFilters(); load(); });

      const monthOptions = (sel, short) => AA.MONTHS.map((m, i) => `<option value="${i + 1}"${i + 1 === sel ? ' selected' : ''}>${short ? m.slice(0, 3) : m}</option>`).join('');

      function drawFilters() {
        const box = $('#filters');
        if (S.type === 'student') {
          const cls = S.classes.find((c) => c.id === S.classId);
          box.innerHTML = `<div class="aa-card mb-3"><div class="row g-3 align-items-end">
            <div class="col-12 col-sm-6 col-lg"><label class="form-label">Academic Year</label><select class="form-select form-select-sm" data-k="ayId">${S.years.map((y) => `<option value="${y.id}"${y.id === S.ayId ? ' selected' : ''}>${AA.esc(y.name)} (${y.status})</option>`).join('')}</select></div>
            <div class="col-12 col-sm-6 col-lg"><label class="form-label">Report Period</label><select class="form-select form-select-sm" data-k="stuMode">${[['daily', 'Daily'], ['monthly', 'Monthly Register'], ['annual', 'Annual Academic Year']].map(([v, l]) => `<option value="${v}"${v === S.stuMode ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
            <div class="col-12 col-sm-6 col-lg"><label class="form-label">Class</label><select class="form-select form-select-sm" data-k="classId">${AA.options(S.classes, S.classId)}</select></div>
            <div class="col-12 col-sm-6 col-lg"><label class="form-label">Section</label><select class="form-select form-select-sm" data-k="section"><option value="all">All Sections</option>${((cls && cls.sections) || []).map((s) => `<option value="${AA.esc(s)}"${s === S.section ? ' selected' : ''}>Section ${AA.esc(s)}</option>`).join('')}</select></div>
            ${S.stuMode === 'daily' ? `<div class="col-12 col-sm-6 col-lg"><label class="form-label">Date</label><input class="form-control form-control-sm" type="date" data-k="stuDate" value="${AA.esc(S.stuDate)}"></div>` :
              S.stuMode === 'monthly' ? `<div class="col-12 col-sm-6 col-lg"><label class="form-label">Month</label><select class="form-select form-select-sm" data-k="stuMonth" data-num>${monthOptions(S.stuMonth, true)}</select></div>
                <div class="col-12 col-sm-6 col-lg"><label class="form-label">Year</label><input class="form-control form-control-sm" type="number" data-k="stuYear" data-num value="${S.stuYear}"></div>` :
              `<div class="col-12 col-lg small text-secondary">Full Session (<span id="ann-days">${S.stuDays}</span> working days)</div>`}
          </div></div>`;
        } else {
          box.innerHTML = `<div class="aa-card mb-3"><div class="row g-3 align-items-end">
            <div class="col-12 col-sm-6 col-lg"><label class="form-label">Report Period</label><select class="form-select form-select-sm" data-k="staffMode"><option value="monthly"${S.staffMode === 'monthly' ? ' selected' : ''}>Monthly Register</option><option value="daily"${S.staffMode === 'daily' ? ' selected' : ''}>Daily Summary</option></select></div>
            <div class="col-12 col-sm-6 col-lg"><label class="form-label">Staff Filter</label><select class="form-select form-select-sm" data-k="staffId"><option value="all">All Active Teachers</option>${S.staff.map((s) => `<option value="${s.id}"${s.id === S.staffId ? ' selected' : ''}>${AA.esc(s.fullName)} (${AA.esc(s.uid)})</option>`).join('')}</select></div>
            ${S.staffMode === 'daily' ? `<div class="col-12 col-sm-6 col-lg"><label class="form-label">Date</label><input class="form-control form-control-sm" type="date" data-k="staffDate" value="${AA.esc(S.staffDate)}"></div>` :
              `<div class="col-12 col-sm-6 col-lg"><label class="form-label">Month</label><select class="form-select form-select-sm" data-k="staffMonth" data-num>${monthOptions(S.staffMonth, false)}</select></div>
               <div class="col-12 col-sm-6 col-lg"><label class="form-label">Year</label><input class="form-control form-control-sm" type="number" data-k="staffYear" data-num value="${S.staffYear}"></div>`}
          </div></div>`;
        }
      }
      $('#filters').addEventListener('change', (e) => {
        const k = e.target.dataset.k; if (!k) return;
        S[k] = e.target.hasAttribute('data-num') ? Number(e.target.value) : e.target.value;
        if (k === 'classId') S.section = 'all';
        if (['stuMode', 'classId', 'staffMode'].includes(k)) drawFilters();
        load();
      });

      const studentParams = () => ({ academicYearId: S.ayId, mode: S.stuMode, classId: S.classId, sectionName: S.section, year: S.stuYear, month: S.stuMonth, date: S.stuDate });
      const staffParams = () => ({ mode: S.staffMode, year: S.staffYear, month: S.staffMonth, date: S.staffDate, staffId: S.staffId });

      let seq = 0;
      async function load() {
        const box = $('#results'); const my = ++seq;
        if (S.type === 'student' && (!S.ayId || !S.classId)) { box.innerHTML = `<div class="aa-card">${AA.empty('file-earmark-spreadsheet', 'Select an academic year and class.')}</div>`; S.stuRows = []; updateExport(); return; }
        box.innerHTML = `<div class="aa-card">${AA.spinner(S.type === 'student' ? 'Generating student report...' : 'Generating staff report...')}</div>`;
        const res = S.type === 'student' ? await AA.get('/api/reports/student', studentParams()) : await AA.get('/api/reports/staff', staffParams());
        if (!ctx.alive() || my !== seq) return;
        if (S.type === 'student') { S.stuRows = res.success ? res.rows || [] : []; S.stuDays = res.success ? res.workingDaysCount || 0 : 0; }
        else { S.staffRows = res.success ? res.rows || [] : []; S.staffDays = res.success ? res.workingDaysCount || 0 : 0; S.disclaimer = res.success ? res.policyDisclaimer || '' : ''; }
        const ann = $('#ann-days'); if (ann) ann.textContent = S.stuDays;
        drawResults(res); updateExport();
      }

      function drawResults(res) {
        const box = $('#results');
        if (res && !res.success && res.error) {
          box.innerHTML = AA.errorRetry(res.error);
          const rb = box.querySelector('[data-retry]');
          if (rb) rb.onclick = () => load();
          return;
        }
        if (S.type === 'student') {
          box.innerHTML = `<div class="aa-card p-0"><div class="p-3 border-bottom d-flex flex-wrap justify-content-between gap-2"><strong class="small">Student Attendance Summary (${S.stuRows.length} student(s))</strong>
            <span class="small text-secondary">Applicable School Working Days: <strong>${S.stuDays}</strong> &bull; Not Marked is reported separately from Absent</span></div>
            ${S.stuRows.length === 0 ? AA.empty('journal-x', 'No enrollment records found for this filter.') :
              `<div class="aa-table-wrap border-0 rounded-0"><table class="table table-hover aa-table"><thead><tr><th>Roll</th><th>Student Name</th><th>Section</th><th>Present</th><th>Absent</th><th>Leave</th><th>Not Marked</th><th>Attendance %</th></tr></thead><tbody>
              ${S.stuRows.map((r) => `<tr><td class="mono">${AA.esc(r.rollNo)}</td><td class="fw-semibold">${AA.esc(r.studentName)}</td><td>${AA.esc(r.sectionName || '-')}</td>
                <td class="text-success fw-semibold">${r.presentDays}</td><td class="text-danger fw-semibold">${r.absentDays}</td><td class="text-warning-emphasis fw-semibold">${r.leaveDays}</td>
                <td class="text-secondary">${r.notMarkedDays}</td><td><strong>${r.attendancePercentage}%</strong></td></tr>`).join('')}</tbody></table></div>`}</div>`;
        } else {
          box.innerHTML = `${S.disclaimer ? `<div class="alert alert-info py-2 small"><strong>Policy Note:</strong> ${AA.esc(S.disclaimer)}</div>` : ''}
            <div class="aa-card p-0"><div class="p-3 border-bottom d-flex flex-wrap justify-content-between gap-2"><strong class="small">Staff Attendance &amp; Payable Days (${S.staffRows.length})</strong>
            <span class="small text-secondary">Staff Working Days: <strong>${S.staffDays}</strong></span></div>
            ${S.staffRows.length === 0 ? AA.empty('people', 'No active staff records found.') :
              `<div class="aa-table-wrap border-0 rounded-0"><table class="table table-hover aa-table"><thead><tr><th>UID</th><th>Teacher</th><th>Present</th><th>Absent</th><th>Paid L</th><th>Unpaid L</th><th>Half Days</th><th>Not Marked</th><th>Payable Days</th></tr></thead><tbody>
              ${S.staffRows.map((r) => `<tr><td class="mono">${AA.esc(r.uid)}</td><td class="fw-semibold">${AA.esc(r.fullName)}</td><td class="text-success fw-semibold">${r.presentDays}</td><td class="text-danger fw-semibold">${r.absentDays}</td>
                <td>${r.paidLeaveDays}</td><td>${r.unpaidLeaveDays}</td><td>${r.halfDayPresentDays + r.halfDayPaidLeaveDays + r.halfDayUnpaidLeaveDays}</td><td class="text-secondary">${r.notMarkedDays}</td><td><strong>${r.payableDays}</strong></td></tr>`).join('')}</tbody></table></div>`}</div>`;
        }
      }

      const updateExport = () => { $('#export-btn').disabled = (S.type === 'student' ? S.stuRows : S.staffRows).length === 0; };
      $('#export-btn').onclick = async () => {
        const btn = $('#export-btn'); btn.disabled = true;
        const res = S.type === 'student'
          ? await AA.download('/api/reports/student/export-xlsx', studentParams(), 'AcadAura_Student_Attendance.xlsx')
          : await AA.download('/api/reports/staff/export-xlsx', staffParams(), 'AcadAura_Staff_Attendance.xlsx');
        updateExport();
        if (res.success) AA.toast(`Downloaded ${res.filename}`); else AA.toast(res.error || 'Export failed.', 'error');
      };

      drawTabs(); drawFilters(); await load();
    },
  };
})();
