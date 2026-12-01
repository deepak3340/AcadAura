(function () {
  'use strict';
  const AA = window.AA;

  /* ------------------------------------------------------------ My Summary */
  const DAY_STATUS = Object.assign({}, AA.STAFF_STATUS, {
    holiday: { label: 'Holiday / Weekly Off', variant: 'secondary' },
    future: { label: 'Upcoming', variant: 'light' },
  });

  AA.views.staff['my-summary'] = {
    async render(ctx) {
      const t = AA.todayIST().split('-').map(Number);
      let year = t[0]; let month = t[1];

      async function load() {
        const body = ctx.el.querySelector('#sum-body');
        body.innerHTML = AA.skeleton(4);
        const res = await AA.get('/api/teacher/my-attendance', { year, month });
        if (!ctx.alive()) return;
        if (!res.success) {
          body.innerHTML = AA.errorRetry(res.error || 'Failed to load your attendance summary.');
          const rb = body.querySelector('[data-retry]');
          if (rb) rb.onclick = () => load();
          return;
        }
        ctx.el.querySelector('#sum-note').innerHTML = res.policyNote ? `<div class="alert alert-info py-2 small"><i class="bi bi-info-circle me-2"></i>${AA.esc(res.policyNote)}</div>` : '';
        const s = res.summary;
        const metric = (label, value, cls) => `<div class="col-6 col-sm-4 col-md"><div class="aa-card h-100"><div class="aa-stat-label">${label}</div><div class="aa-stat-value ${cls || ''}">${value}</div></div></div>`;
        body.innerHTML = `
          <div class="row g-3 mb-3">
            ${metric('Working Days', s.workingDays)}${metric('Present', s.presentDays, 'text-success')}${metric('Absent', s.absentDays, 'text-danger')}
            ${metric('Paid / Unpaid Leave', s.paidLeaveDays + s.unpaidLeaveDays, 'text-warning-emphasis')}${metric('Payable Days', s.payableDays, 'text-primary')}
          </div>
          <div class="d-flex flex-wrap gap-3 small text-secondary mb-3">
            <span>Half-Day Present: <strong>${s.halfDayPresentDays}</strong></span><span>Half-Day Paid Leave: <strong>${s.halfDayPaidLeaveDays}</strong></span>
            <span>Half-Day Unpaid Leave: <strong>${s.halfDayUnpaidLeaveDays}</strong></span><span>Not Marked (Excluded from Absent): <strong>${s.notMarkedDays}</strong></span></div>
          <div class="aa-card p-0"><div class="p-3 border-bottom"><h3 class="aa-card-title"><i class="bi bi-calendar3 me-2 text-primary"></i>Daily Attendance Register &mdash; ${AA.MONTHS[month - 1]} ${year}</h3></div>
            <div class="aa-table-wrap border-0 rounded-0"><table class="table table-hover aa-table"><thead><tr><th>Date</th><th>Calendar Status</th><th>Attendance Status</th><th>Remarks</th></tr></thead><tbody>
            ${(res.days || []).map((d) => { const b = DAY_STATUS[d.status] || DAY_STATUS.not_marked;
              return `<tr><td class="mono small">${AA.esc(d.date)}</td><td>${d.isWorkingDay ? 'Working Day' : AA.esc(d.calendarReason)}</td><td>${AA.badge(b.label, b.variant)}</td><td>${AA.esc(d.remarks || '-')}</td></tr>`; }).join('')}
            </tbody></table></div></div>`;
      }

      ctx.el.innerHTML = `
        <div class="d-flex flex-wrap justify-content-between align-items-start gap-3 mb-3">
          <div><h2 class="aa-card-title fs-6"><i class="bi bi-clipboard-data me-2 text-primary"></i>My Monthly Staff Attendance &amp; Payable Days</h2>
            <div class="aa-card-sub">Personal attendance log marked by the Principal for the selected calendar month.</div></div>
          <div class="d-flex flex-wrap gap-2"><select class="form-select form-select-sm w-auto" id="sum-month">${AA.MONTHS.map((m, i) => `<option value="${i + 1}"${i + 1 === month ? ' selected' : ''}>${m}</option>`).join('')}</select>
            <select class="form-select form-select-sm w-auto" id="sum-year">${[t[0] - 1, t[0], t[0] + 1].map((y) => `<option${y === year ? ' selected' : ''}>${y}</option>`).join('')}</select></div>
        </div><div id="sum-note"></div><div id="sum-body"></div>`;
      ctx.el.querySelector('#sum-month').onchange = (e) => { month = +e.target.value; load(); };
      ctx.el.querySelector('#sum-year').onchange = (e) => { year = +e.target.value; load(); };
      await load();
    },
  };

  /* ------------------------------------------------------------ My Account */
  AA.views.staff['my-account'] = {
    async render(ctx) {
      const u = AA.state.user;
      ctx.el.innerHTML = `
        <div id="acct-msg"></div>
        <div class="row g-3">
          <div class="col-lg-6"><form class="aa-card" id="acct-profile">
            <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3"><h3 class="aa-card-title"><i class="bi bi-person-check me-2 text-primary"></i>My Profile Information</h3>
              <span class="badge text-bg-light mono">UID: ${AA.esc(u.uid)}</span></div>
            <div class="mb-3"><label class="form-label">Full Name</label><input class="form-control" name="fullName" required value="${AA.esc(u.fullName)}"></div>
            <div class="mb-3"><label class="form-label">Mobile Number</label><input class="form-control" type="tel" name="mobile" required value="${AA.esc(u.mobile)}"></div>
            <div class="mb-3"><label class="form-label">Email Address</label><input class="form-control" type="email" name="email" value="${AA.esc(u.email)}"></div>
            <div class="mb-3"><label class="form-label">Gender</label><select class="form-select" name="gender">${['Male', 'Female', 'Other'].map((g) => `<option${(u.gender || 'Male') === g ? ' selected' : ''}>${g}</option>`).join('')}</select></div>
            <button class="btn btn-primary" type="submit"><i class="bi bi-save me-1"></i>Save Profile</button></form></div>
          <div class="col-lg-6 d-flex flex-column gap-3">
            <form class="aa-card" id="acct-pw"><h3 class="aa-card-title mb-3"><i class="bi bi-key me-2 text-primary"></i>Change Password</h3>
              <div class="mb-3"><label class="form-label">Current Password</label><input class="form-control" type="password" name="cur" autocomplete="current-password" required></div>
              <div class="mb-3"><label class="form-label">New Password (8+ chars, letters + numbers)</label><input class="form-control" type="password" name="n1" autocomplete="new-password" required></div>
              <div class="mb-3"><label class="form-label">Confirm New Password</label><input class="form-control" type="password" name="n2" autocomplete="new-password" required></div>
              <button class="btn btn-primary" type="submit"><i class="bi bi-key me-1"></i>Update Password</button></form>
            <div class="aa-card d-flex flex-wrap justify-content-between align-items-center gap-2"><div><h4 class="fs-6 fw-bold mb-1">Active Device Sessions</h4>
              <div class="small text-secondary">Review active sign-ins or log out across all devices.</div></div>
              <button class="btn btn-outline-secondary" id="acct-sessions"><i class="bi bi-display me-1"></i>Manage Sessions</button></div>
          </div></div>`;
      const msg = (type, text) => { ctx.el.querySelector('#acct-msg').innerHTML = AA.alert(type, text); window.scrollTo({ top: 0, behavior: 'smooth' }); };
      ctx.el.querySelector('#acct-sessions').onclick = () => AA.openSessions();
      ctx.el.querySelector('#acct-profile').onsubmit = async (e) => {
        e.preventDefault();
        const f = AA.formData(e.target);
        const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
        const res = await AA.put('/api/auth/profile', { fullName: f.fullName, email: f.email, mobile: f.mobile, gender: f.gender });
        btn.disabled = false;
        if (res.success && res.user) { AA.state.user = res.user; await AA.refreshContext(); msg('success', 'Profile details updated successfully.'); }
        else msg('danger', res.error || 'Failed to update profile.');
      };
      ctx.el.querySelector('#acct-pw').onsubmit = async (e) => {
        e.preventDefault();
        const f = AA.formData(e.target);
        const weak = AA.validatePassword(f.n1);
        if (weak) return msg('danger', weak);
        if (f.n1 !== f.n2) return msg('danger', 'New password and confirmation do not match.');
        const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
        const res = await AA.post('/api/auth/change-password', { currentPassword: f.cur, newPassword: f.n1, confirmPassword: f.n2 });
        btn.disabled = false;
        if (res.success) { e.target.reset(); msg('success', 'Password updated successfully.'); }
        else msg('danger', res.error || 'Failed to change password.');
      };
    },
  };
})();
