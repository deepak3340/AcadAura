(function () {
  'use strict';
  const AA = window.AA;

  AA.views.staff.dashboard = {
    async render(ctx) {
      const res = await AA.get('/api/dashboard/teacher');
      if (!ctx.alive()) return;
      if (!res.success) {
        ctx.el.innerHTML = AA.errorRetry(res.error || 'Failed to load teacher dashboard.');
        const retryBtn = ctx.el.querySelector('[data-retry]');
        if (retryBtn) retryBtn.onclick = () => AA.refreshView();
        return;
      }
      const d = res;
      const classes = d.assignedClasses || [];
      const totalStudents = classes.reduce((s, c) => s + (c.totalStudents || 0), 0);
      const totalMarked = classes.reduce((s, c) => s + (c.markedCount || 0), 0);
      const my = AA.STAFF_STATUS[d.myAttendanceToday || 'not_marked'] || AA.STAFF_STATUS.not_marked;
      const month = d.myMonthlySummary || {};
      const closed = !d.calendar.student.isWorkingDay || !d.calendar.staff.isWorkingDay;

      const rows = classes.map((c) => {
        const notMarked = Math.max(0, (c.totalStudents || 0) - (c.markedCount || 0));
        return `<tr><td class="fw-semibold">${AA.esc(c.className)}<div class="small text-secondary fw-normal">${c.sectionName ? 'Section ' + AA.esc(c.sectionName) : 'All Sections'}</div></td>
          <td class="small">${AA.esc(c.effectiveFrom)} &rarr; ${AA.esc(c.effectiveTo || 'Ongoing')}</td><td>${c.totalStudents}</td>
          <td class="text-success fw-semibold">${c.presentCount}</td><td class="text-danger fw-semibold">${c.absentCount}</td>
          <td class="text-warning-emphasis fw-semibold">${c.leaveCount}</td><td class="text-secondary">${notMarked}</td>
          <td>${c.isLocked ? AA.badge('Locked', 'primary') : AA.badge('Open', 'success')}</td>
          <td><button type="button" class="btn btn-sm ${c.isLocked ? 'btn-outline-secondary' : 'btn-primary'}" ${AA.goAttr('attendance', { tab: 'mark', classId: c.classId, sectionName: c.sectionName || '', date: d.today })}>${c.isLocked ? 'View' : 'Mark'}</button></td></tr>`;
      }).join('');

      ctx.el.innerHTML = `
        <div class="aa-card mb-3 d-flex flex-wrap justify-content-between align-items-center gap-3" style="background:linear-gradient(135deg,#eef2ff,#fff)">
          <div><div class="small text-primary fw-bold text-uppercase">Teacher Workspace &bull; ${d.activeAcademicYear ? 'AY ' + AA.esc(d.activeAcademicYear.name) : 'Academic Session'}</div>
            <h2 class="h5 fw-bold mb-1">Welcome, ${AA.esc(AA.state.user.fullName)}</h2>
            <p class="small text-secondary mb-0">View your currently assigned classes, mark daily student attendance, and review your monthly staff attendance summary.</p></div>
          <div class="d-flex flex-wrap gap-2">
            <button type="button" class="btn btn-primary" ${AA.goAttr('attendance', { tab: 'mark', date: d.today })}><i class="bi bi-calendar-check me-1"></i>Mark Today's Attendance</button>
            <button type="button" class="btn btn-outline-primary" ${AA.goAttr('my-summary')}><i class="bi bi-clipboard-data me-1"></i>My Monthly Summary</button></div>
        </div>
        ${closed ? `<div class="alert alert-warning py-2"><i class="bi bi-calendar-x me-2"></i><strong>Calendar Notice (${AA.esc(d.today)}): </strong>Students: ${AA.esc(d.calendar.student.reason)} &bull; Staff: ${AA.esc(d.calendar.staff.reason)}</div>` : ''}
        <div class="row g-3 mb-3">
          ${AA.stat('Assigned Classes', classes.length, 'layers', 'primary', `${totalStudents} active students assigned`)}
          ${AA.stat('Marked Today', `${totalMarked} / ${totalStudents}`, 'check-circle', 'success', `Not Marked: ${Math.max(0, totalStudents - totalMarked)}`)}
          <div class="col-12 col-sm-6 col-lg-3"><div class="aa-card h-100"><div class="aa-stat-label">My Status Today</div>
            <div class="mt-2">${AA.badge(my.label, my.variant)}</div><div class="aa-stat-sub mt-1">${AA.esc(d.today)}</div></div></div>
          ${AA.stat('My Month Payable Days', month.payableDays ?? 0, 'clipboard-data', 'info', `Out of ${month.workingDays ?? 0} working days (Policy Weight)`)}
        </div>
        <div class="aa-card">
          <div class="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-3">
            <div><h3 class="aa-card-title">My Assigned Classes &amp; Daily Progress</h3><div class="aa-card-sub">Only classes with an active effective-date assignment for today (${AA.esc(d.today)}) appear here.</div></div>
            <button type="button" class="btn btn-sm btn-outline-primary" ${AA.goAttr('attendance', { tab: 'classes' })}>View Rosters <i class="bi bi-arrow-right"></i></button></div>
          ${classes.length === 0 ? AA.empty('journal-x', 'No classes are currently assigned to your account for today.', 'Contact the Principal if you need class assignments configured.') :
            `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Class &amp; Section</th><th>Effective Period</th><th>Students</th><th>Present</th><th>Absent</th><th>Leave</th><th>Not Marked</th><th>State</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>`}
        </div>`;
      AA.bindNav(ctx.el);
    },
  };
})();
