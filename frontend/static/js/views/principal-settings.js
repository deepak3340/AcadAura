(function () {
  'use strict';
  const AA = window.AA;
  const TABS = [
    { id: 'school', label: 'School Details', icon: 'building' },
    { id: 'calendar', label: 'Holidays & Weekly Offs', icon: 'calendar3' },
    { id: 'policy', label: 'Attendance Policy & App', icon: 'sliders' },
    { id: 'passwords', label: 'Password Management', icon: 'key' },
    { id: 'audit', label: 'Audit Logs', icon: 'shield-exclamation' },
  ];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const SCOPES = [['all', 'Students & Staff'], ['students_only', 'Students Only'], ['staff_only', 'Staff Only']];
  const scopeLabel = (s) => String(s).replace('_', ' ');

  AA.views.principal.settings = {
    async render(ctx) {
      const p = ctx.params || {};
      const S = { tab: TABS.some((t) => t.id === p.tab) ? p.tab : 'school', school: {}, policy: {}, holidays: [], offs: [], teachers: [], logs: [], auditSearch: '' };

      async function loadAll() {
        const [setRes, holRes, offRes, stfRes, logRes] = await Promise.all([
          AA.get('/api/settings'),
          AA.get('/api/calendar/holidays'),
          AA.get('/api/calendar/weekly-offs'),
          AA.get('/api/staff', null, { ttl: 30000 }),
          AA.get('/api/audit-logs'),
        ]);
        if (setRes.success) { S.school = setRes.school || {}; S.policy = setRes.policy || {}; }
        S.holidays = holRes.success ? holRes.holidays || [] : S.holidays;
        S.offs = offRes.success ? offRes.weeklyOffs || [] : S.offs;
        S.teachers = stfRes.success ? stfRes.staff || [] : S.teachers;
        S.logs = logRes.success ? logRes.logs || [] : S.logs;
      }
      async function reloadHolidays() {
        const holRes = await AA.get('/api/calendar/holidays');
        if (holRes.success) S.holidays = holRes.holidays || [];
      }
      async function reloadWeeklyOffs() {
        const offRes = await AA.get('/api/calendar/weekly-offs');
        if (offRes.success) S.offs = offRes.weeklyOffs || [];
      }
      await loadAll();
      if (!ctx.alive()) return;

      ctx.el.innerHTML = `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-1"><div id="tabs" class="flex-grow-1 min-w-0"></div>
        <div class="mb-3"><button class="btn btn-outline-secondary btn-sm" id="open-archived"><i class="bi bi-archive me-1"></i>Archived Records</button></div></div><div id="tab-body"></div>`;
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
      tabsEl.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (!b) return; selectTab(b.dataset.tab); });
      AA.bindTabSwipe({ el: body, tabsEl, tabs: TABS, getActive: () => S.tab, onSelect: selectTab, ctx });
      ctx.el.querySelector('#open-archived').onclick = () => AA.openArchivedRecords();

      const field = (label, name, val, extra) => `<div class="${extra && extra.col ? extra.col : 'col-md-6'}"><label class="form-label">${label}</label><input class="form-control" name="${name}" type="${(extra && extra.type) || 'text'}" value="${AA.esc(val === undefined || val === null ? '' : val)}"${extra && extra.required ? ' required' : ''}${extra && extra.attrs ? ' ' + extra.attrs : ''}></div>`;

      /* ----------------------------------------------------------- school */
      function drawSchool() {
        const s = S.school;
        body.innerHTML = `<form class="aa-card" id="school-form"><h3 class="aa-card-title mb-3">School Identity &amp; Contact Details</h3><div class="row g-3">
          ${field('School Name', 'name', s.name, { required: true })}${field('School Code', 'code', s.code, { required: true })}
          ${field('Principal Name', 'principalName', s.principalName)}${field('Established Year', 'establishedYear', s.establishedYear)}
          ${field('Office Phone', 'phone', s.phone)}${field('Official Email', 'email', s.email, { type: 'email' })}
          ${field('Campus Address', 'address', s.address, { col: 'col-12' })}${field('Tagline', 'tagline', s.tagline, { col: 'col-12' })}
          <div class="col-12 text-end"><button class="btn btn-primary" type="submit"><i class="bi bi-save me-1"></i>Save School Details</button></div></div></form>`;
        body.querySelector('#school-form').onsubmit = async (e) => {
          e.preventDefault();
          const btn = e.target.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          const res = await AA.put('/api/settings/school', AA.formData(e.target));
          if (btn) btn.disabled = false;
          if (res.success) { await AA.refreshContext(); S.school = Object.assign({}, S.school, AA.formData(e.target)); AA.toast('School profile settings saved.'); }
          else AA.toast(res.error || 'Failed to save school settings.', 'error');
        };
      }

      /* --------------------------------------------------------- calendar */
      function drawCalendar() {
        body.innerHTML = `<div class="row g-3">
          <div class="col-lg-7"><div class="aa-card h-100"><h3 class="aa-card-title mb-3">Holidays (Student &amp; Staff Scopes)</h3>
            <form id="hol-form" class="row g-2 mb-3">
              <div class="col-md-6"><input class="form-control form-control-sm" name="name" required placeholder="Holiday Name"></div>
              <div class="col-md-6"><select class="form-select form-select-sm" name="scope"><option value="all">Applies to: Students &amp; Staff</option><option value="students_only">Applies to: Students Only</option><option value="staff_only">Applies to: Staff Only</option></select></div>
              <div class="col-md-6"><label class="form-label mb-0 small text-secondary">Start date</label><input class="form-control form-control-sm" type="date" name="start" required></div>
              <div class="col-md-6"><label class="form-label mb-0 small text-secondary">End date (optional)</label><input class="form-control form-control-sm" type="date" name="end"></div>
              <div class="col-md-6"><select class="form-select form-select-sm" name="type"><option value="school">School Holiday</option><option value="national">National</option><option value="festival">Festival</option><option value="vacation">Vacation</option></select></div>
              <div class="col-md-6 text-md-end"><button class="btn btn-primary btn-sm" type="submit"><i class="bi bi-plus-lg me-1"></i>Add Holiday</button></div></form>
            ${S.holidays.length === 0 ? '<div class="small text-secondary">No holidays added yet.</div>' : S.holidays.map((h) => `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 border rounded-3 p-2 mb-2" data-hol="${AA.esc(h.id)}">
              <div class="min-w-0 flex-grow-1"><div class="fw-semibold small">${AA.esc(h.name)}</div><div class="small text-secondary">${AA.esc(h.startDate)} to ${AA.esc(h.endDate)} &bull; Scope: ${AA.esc(scopeLabel(h.scope))}</div></div>
              <button class="btn btn-sm btn-outline-danger flex-shrink-0" data-del-hol><i class="bi bi-trash"></i></button></div>`).join('')}</div></div>
          <div class="col-lg-5"><div class="aa-card h-100"><h3 class="aa-card-title mb-3">Weekly Offs</h3>
            <div class="d-flex flex-wrap gap-2 mb-3"><select class="form-select form-select-sm flex-grow-1" style="min-width:120px" id="off-day">${WEEKDAYS.map((d) => `<option>${d}</option>`).join('')}</select>
              <select class="form-select form-select-sm flex-grow-1" style="min-width:140px" id="off-scope">${SCOPES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
              <button class="btn btn-primary btn-sm" id="add-off">Add Weekly Off</button></div>
            ${S.offs.length === 0 ? '<div class="small text-secondary">No weekly offs configured.</div>' : S.offs.map((w) => `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 border rounded-3 p-2 mb-2" data-off="${AA.esc(w.id)}">
              <div><span class="fw-semibold small">${AA.esc(w.dayName)}</span> <span class="small text-secondary">(${AA.esc(scopeLabel(w.scope))})</span></div>
              <button class="btn btn-sm btn-outline-danger flex-shrink-0" data-del-off><i class="bi bi-trash"></i></button></div>`).join('')}</div></div></div>`;
        body.querySelector('#hol-form').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target);
          const btn = e.target.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          const res = await AA.post('/api/calendar/holidays', { name: f.name, startDate: f.start, endDate: f.end || f.start, scope: f.scope, type: f.type });
          if (btn) btn.disabled = false;
          if (res.success) { AA.toast('Holiday added.'); await reloadHolidays(); drawCalendar(); } else AA.toast(res.error || 'Failed to add holiday.', 'error');
        };
        body.onclick = async (e) => {
          const dh = e.target.closest('[data-del-hol]');
          if (dh) {
            dh.disabled = true;
            const res = await AA.del(`/api/calendar/holidays/${dh.closest('[data-hol]').dataset.hol}`);
            if (res.success) { await reloadHolidays(); drawCalendar(); } else { dh.disabled = false; AA.toast(res.error || 'Failed to delete holiday.', 'error'); }
            return;
          }
          const doff = e.target.closest('[data-del-off]');
          if (doff) {
            doff.disabled = true;
            const id = doff.closest('[data-off]').dataset.off;
            const res = await AA.put('/api/calendar/weekly-offs', { items: S.offs.filter((w) => w.id !== id) });
            if (res.success) { AA.toast('Weekly off removed.'); await reloadWeeklyOffs(); drawCalendar(); } else { doff.disabled = false; AA.toast(res.error || 'Failed to update weekly offs.', 'error'); }
            return;
          }
          const addOff = e.target.closest('#add-off');
          if (addOff) {
            const day = body.querySelector('#off-day').value; const scope = body.querySelector('#off-scope').value;
            if (S.offs.some((w) => w.dayName === day && w.scope === scope)) return AA.toast(`Weekly off for ${day} (${scope}) already exists.`, 'error');
            addOff.disabled = true;
            const res = await AA.put('/api/calendar/weekly-offs', { items: S.offs.concat([{ id: 'new', dayName: day, scope, isActive: true }]) });
            if (res.success) { AA.toast('Weekly off updated.'); await reloadWeeklyOffs(); drawCalendar(); } else { addOff.disabled = false; AA.toast(res.error || 'Failed to update weekly offs.', 'error'); }
          }
        };
      }

      /* ----------------------------------------------------------- policy */
      function drawPolicy() {
        const pol = S.policy;
        const num = (label, name, extra) => `<div class="col-md-6 col-lg-4"><label class="form-label">${label}</label><input class="form-control" type="number" name="${name}" ${extra || 'step="0.25" min="0" max="1"'} value="${pol[name]}"></div>`;
        body.innerHTML = `<form class="aa-card" id="policy-form"><h3 class="aa-card-title">Staff Payable-Day Weights &amp; App Security Rules</h3>
          <p class="small text-secondary">Weights determine payable day calculations in Staff Monthly Attendance Reports (attendance accounting only, not payroll disbursement).</p>
          <div class="row g-3 mb-3">${num('Paid Leave Weight (0.0 \u2013 1.0)', 'paidLeaveWeight')}${num('Unpaid Leave Weight (0.0 \u2013 1.0)', 'unpaidLeaveWeight')}${num('Half-Day Present Weight', 'halfDayPresentWeight')}
            ${num('Half-Day Paid Leave Weight', 'halfDayPaidLeaveWeight')}${num('Half-Day Unpaid Leave Weight', 'halfDayUnpaidLeaveWeight')}${num('Inactivity Auto-Logout (Minutes)', 'inactivityTimeoutMinutes', 'min="5" max="120"')}</div>
          <div class="form-check mb-3"><input class="form-check-input" type="checkbox" name="allowTeacherEditSameDay" id="allow-edit"${pol.allowTeacherEditSameDay ? ' checked' : ''}>
            <label class="form-check-label small" for="allow-edit">Allow assigned Teachers to edit unlocked past/same-day attendance (uncheck to restrict Teachers to marking Today only)</label></div>
          <div class="text-end"><button class="btn btn-primary" type="submit"><i class="bi bi-save me-1"></i>Save Policy &amp; Settings</button></div></form>`;
        body.querySelector('#policy-form').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target);
          const btn = e.target.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          const payload = {
            paidLeaveWeight: +f.paidLeaveWeight, unpaidLeaveWeight: +f.unpaidLeaveWeight, halfDayPresentWeight: +f.halfDayPresentWeight,
            halfDayPaidLeaveWeight: +f.halfDayPaidLeaveWeight, halfDayUnpaidLeaveWeight: +f.halfDayUnpaidLeaveWeight,
            allowTeacherEditSameDay: !!f.allowTeacherEditSameDay, inactivityTimeoutMinutes: +f.inactivityTimeoutMinutes, maxSessionLifetimeHours: pol.maxSessionLifetimeHours,
          };
          const res = await AA.put('/api/settings/policy', payload);
          if (btn) btn.disabled = false;
          if (res.success) { S.policy = Object.assign({}, S.policy, payload); await AA.refreshContext(); AA.toast('Attendance policy & application settings saved.'); }
          else AA.toast(res.error || 'Failed to update policy.', 'error');
        };
      }

      /* -------------------------------------------------------- passwords */
      function drawPasswords() {
        body.innerHTML = `<div class="row g-3">
          <div class="col-lg-5"><form class="aa-card" id="own-pw"><h3 class="aa-card-title">Change Principal Password</h3><p class="small text-secondary">Minimum 8 characters with at least one letter and one number.</p>
            <div class="mb-3"><label class="form-label">Current Password</label><input class="form-control" type="password" name="cur" autocomplete="current-password" required></div>
            <div class="mb-3"><label class="form-label">New Password</label><input class="form-control" type="password" name="n1" autocomplete="new-password" required></div>
            <div class="mb-3"><label class="form-label">Confirm New Password</label><input class="form-control" type="password" name="n2" autocomplete="new-password" required></div>
            <button class="btn btn-primary" type="submit">Update Principal Password</button></form></div>
          <div class="col-lg-7"><div class="aa-card h-100"><h3 class="aa-card-title">Teacher Password Management</h3><p class="small text-secondary">Reset passwords for teaching staff directly (revokes their existing sessions).</p>
            ${S.teachers.length === 0 ? '<div class="small text-secondary">No teachers created yet.</div>' : S.teachers.map((t) => `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 border rounded-3 p-2 mb-2" data-t="${AA.esc(t.id)}">
              <div class="min-w-0 flex-grow-1"><div class="fw-semibold small">${AA.esc(t.fullName)}</div><div class="small text-secondary">UID: ${AA.esc(t.uid)} &bull; ${AA.esc(t.status)}</div></div>
              <button class="btn btn-sm btn-outline-primary flex-shrink-0" data-reset>Reset Password</button></div>`).join('')}</div></div></div>`;
        body.querySelector('#own-pw').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target);
          const weak = AA.validatePassword(f.n1); if (weak) return AA.toast(weak, 'error');
          if (f.n1 !== f.n2) return AA.toast('New password and confirmation do not match.', 'error');
          const btn = e.target.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          const res = await AA.post('/api/auth/change-password', { currentPassword: f.cur, newPassword: f.n1, confirmPassword: f.n2 });
          if (btn) btn.disabled = false;
          if (res.success) { e.target.reset(); AA.toast('Principal password updated successfully.'); } else AA.toast(res.error || 'Failed to update password.', 'error');
        };
        body.onclick = (e) => {
          const b = e.target.closest('[data-reset]'); if (!b) return;
          const t = S.teachers.find((x) => x.id === b.closest('[data-t]').dataset.t);
          const m = AA.modal({
            title: 'Reset Password', subtitle: `${t.fullName} (UID: ${t.uid})`, icon: 'key', size: 'sm',
            body: `<form id="reset-form"><div class="mb-3"><label class="form-label">New Password (8+ chars, letter + number)</label><input class="form-control" type="password" name="n1" autocomplete="new-password" required></div>
              <div><label class="form-label">Confirm New Password</label><input class="form-control" type="password" name="n2" autocomplete="new-password" required></div></form>`,
            footer: '<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" type="submit" form="reset-form">Confirm Reset</button>',
          });
          m.q('#reset-form').onsubmit = async (ev) => {
            ev.preventDefault(); const f = AA.formData(ev.target);
            const weak = AA.validatePassword(f.n1); if (weak) return m.error(weak);
            if (f.n1 !== f.n2) return m.error('Passwords do not match.');
            m.busy(true);
            const res = await AA.post(`/api/principal/teachers/${t.id}/reset-password`, { newPassword: f.n1, confirmPassword: f.n2 });
            m.busy(false);
            if (res.success) { AA.toast(res.message || 'Teacher password reset.'); m.close(); } else m.error(res.error || 'Failed to reset teacher password.');
          };
        };
      }

      /* ------------------------------------------------------------ audit */
      function drawAudit() {
        body.innerHTML = `<div class="aa-card"><div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3"><h3 class="aa-card-title">System Audit Trail</h3>
          <input class="form-control form-control-sm aa-search-input" id="audit-q" placeholder="Search action, user, details..." value="${AA.esc(S.auditSearch)}"></div><div id="audit-list"></div></div>`;
        const list = () => {
          const q = S.auditSearch.trim().toLowerCase();
          const rows = S.logs.filter((l) => !q || `${l.userName} ${l.action} ${l.details}`.toLowerCase().includes(q));
          body.querySelector('#audit-list').innerHTML = rows.length === 0 ? AA.empty('shield-check', 'No audit entries match.') :
            `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Timestamp</th><th>Actor</th><th>Action</th><th>Details</th></tr></thead><tbody>
            ${rows.map((l) => `<tr><td class="small text-nowrap">${AA.fmtDateTime(l.timestamp)}</td><td>${AA.esc(l.userName)} <span class="text-secondary">(${AA.esc(l.userRole)})</span></td><td><span class="badge text-bg-light mono">${AA.esc(l.action)}</span></td><td class="small">${AA.esc(l.details)}</td></tr>`).join('')}</tbody></table></div>`;
        };
        body.querySelector('#audit-q').oninput = AA.debounce((e) => { S.auditSearch = e.target.value; list(); }, 200);
        list();
      }

      function draw() { body.onclick = null; ({ school: drawSchool, calendar: drawCalendar, policy: drawPolicy, passwords: drawPasswords, audit: drawAudit })[S.tab](); }
      drawTabs(); draw();
    },
  };
})();
