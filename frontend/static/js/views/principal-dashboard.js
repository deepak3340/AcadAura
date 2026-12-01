(function () {
  'use strict';
  const AA = window.AA;

  AA.views.principal.dashboard = {
    async render(ctx) {
      const res = await AA.get('/api/dashboard/principal');
      if (!ctx.alive()) return;
      if (!res.success) {
        ctx.el.innerHTML = AA.errorRetry(res.error || 'Failed to load dashboard overview.');
        const retryBtn = ctx.el.querySelector('[data-retry]');
        if (retryBtn) retryBtn.onclick = () => AA.refreshView();
        return;
      }
      const d = res;
      const cal = d.calendar;
      const archivedTotal = (d.archivedCounts.classes || 0) + (d.archivedCounts.staff || 0) + (d.archivedCounts.students || 0);
      const closed = !cal.student.isWorkingDay || !cal.staff.isWorkingDay;

      const rows = d.classProgress.map((r) => `<tr>
          <td class="fw-semibold">${AA.esc(r.className)}</td><td>${r.totalStudents}</td>
          <td class="text-success fw-semibold">${r.presentCount}</td><td class="text-danger fw-semibold">${r.absentCount}</td>
          <td class="text-warning-emphasis fw-semibold">${r.leaveCount}</td><td class="text-secondary">${r.notMarkedCount}</td>
          <td>${r.isLocked ? AA.badge('Locked', 'primary') : r.markedCount > 0 ? AA.badge('Marked', 'success') : AA.badge('Pending', 'warning')}</td></tr>`).join('');

      ctx.el.innerHTML = `
        ${closed ? `<div class="alert alert-warning d-flex flex-wrap justify-content-between align-items-center gap-2 py-2">
            <div><i class="bi bi-calendar-x me-2"></i><strong>Today (${AA.esc(d.today)}): </strong>Students: ${AA.esc(cal.student.reason)} &bull; Staff: ${AA.esc(cal.staff.reason)}</div>
            <button type="button" class="btn btn-sm btn-warning" ${AA.goAttr('settings', { tab: 'calendar' })}>Manage Calendar</button></div>` : ''}

        <div class="row g-3 mb-3">
          ${AA.stat('Active Students', d.students.totalActive, 'mortarboard', 'primary', 'Session ' + (d.activeAcademicYear ? d.activeAcademicYear.name : 'N/A'))}
          <div class="col-12 col-sm-6 col-lg-3"><div class="aa-card h-100">
            <div class="d-flex justify-content-between gap-2">
              <div class="min-w-0"><div class="aa-stat-label">Students Present Today</div><div class="aa-stat-value text-success">${d.students.presentToday}</div>
                <div class="aa-stat-sub">Absent: ${d.students.absentToday} &bull; Leave: ${d.students.leaveToday} &bull; Not Marked: ${d.students.notMarkedToday}</div></div>
              <div style="width:64px;height:64px;flex:none"><canvas id="dash-donut" width="64" height="64" aria-label="Today's student attendance"></canvas></div>
            </div></div></div>
          ${AA.stat('Teachers Present Today', `${d.staff.present + d.staff.halfDayPresent} / ${d.staff.totalActiveStaff}`, 'briefcase', 'success',
            `Leave: ${d.staff.paidLeave + d.staff.unpaidLeave} \u2022 Not Marked: ${d.staff.notMarked}`)}
          <div class="col-12 col-sm-6 col-lg-3"><div class="aa-card h-100">
            <div class="aa-stat-label mb-2"><i class="bi bi-lightning-charge me-1"></i>Quick Actions</div>
            <div class="d-grid gap-1">
              <button type="button" class="btn btn-sm btn-light text-start d-flex justify-content-between" ${AA.goAttr('attendance', { tab: 'student' })}><span>Mark Student Attendance</span><i class="bi bi-arrow-right"></i></button>
              <button type="button" class="btn btn-sm btn-light text-start d-flex justify-content-between" ${AA.goAttr('attendance', { tab: 'staff' })}><span>Mark Staff Attendance</span><i class="bi bi-arrow-right"></i></button>
              <button type="button" class="btn btn-sm btn-light text-start d-flex justify-content-between" ${AA.goAttr('reports')}><span>Export Excel Registers</span><i class="bi bi-arrow-right"></i></button>
            </div></div></div>
        </div>

        <div class="row g-3">
          <div class="col-lg-8"><div class="aa-card h-100">
            <div class="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-3">
              <div><h2 class="aa-card-title">Today's Class Attendance Status</h2><div class="aa-card-sub">Date: ${AA.esc(d.today)}</div></div>
              <button type="button" class="btn btn-sm btn-outline-primary" ${AA.goAttr('attendance', { tab: 'student' })}>Open Attendance</button></div>
            ${d.classProgress.length === 0 ? AA.empty('layers', 'No active classes configured yet.', 'Create classes in the Classes module.') : `
            <div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Class</th><th>Students</th><th>Present</th><th>Absent</th><th>Leave</th><th>Not Marked</th><th>State</th></tr></thead>
            <tbody>${rows}</tbody></table></div>`}
          </div></div>
          <div class="col-lg-4 d-flex flex-column gap-3">
            <div class="aa-card flex-grow-1">
              <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2"><h3 class="aa-card-title"><i class="bi bi-shield-exclamation me-1 text-primary"></i>Recent Audit Trail</h3>
                <button type="button" class="btn btn-sm btn-link p-0" ${AA.goAttr('settings', { tab: 'audit' })}>View All</button></div>
              ${d.recentAuditLogs.length === 0 ? '<div class="small text-secondary">No activity recorded yet.</div>' :
                d.recentAuditLogs.map((l) => `<div class="border-bottom py-2"><div class="d-flex flex-wrap justify-content-between gap-1"><span class="badge text-bg-light mono">${AA.esc(l.action)}</span>
                  <span class="small text-secondary">${AA.fmtTime(l.timestamp)}</span></div><div class="small text-secondary mt-1">${AA.esc(l.details)}</div></div>`).join('')}
            </div>
            <div class="aa-card d-flex flex-wrap justify-content-between align-items-center gap-2">
              <div><div class="fw-bold small">Archived Records</div><div class="small text-secondary">${archivedTotal} archived item(s) safely preserved</div></div>
              <button type="button" class="btn btn-sm btn-outline-secondary" id="open-archived"><i class="bi bi-archive me-1"></i>Open</button></div>
          </div>
        </div>`;

      AA.bindNav(ctx.el);
      ctx.el.querySelector('#open-archived').onclick = () => AA.openArchivedRecords && AA.openArchivedRecords();
      const total = d.students.presentToday + d.students.absentToday + d.students.leaveToday;
      AA.chart(ctx.el.querySelector('#dash-donut'), {
        type: 'doughnut',
        data: { labels: ['Present', 'Absent', 'Leave'], datasets: [{ data: total ? [d.students.presentToday, d.students.absentToday, d.students.leaveToday] : [1], backgroundColor: total ? ['#16a34a', '#dc2626', '#d97706'] : ['#e2e8f0'], borderWidth: 0 }] },
        options: { cutout: '68%', plugins: { legend: { display: false }, tooltip: { enabled: !!total } }, animation: false },
      });
    },
  };
})();
