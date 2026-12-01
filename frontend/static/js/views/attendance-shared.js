(function () {
  'use strict';
  const AA = window.AA;

  const SEG = [
    { val: 'present', label: 'Present' },
    { val: 'absent', label: 'Absent' },
    { val: 'leave', label: 'Leave' },
  ];

  AA.att = {
    counts(roster) {
      const c = { present: 0, absent: 0, leave: 0, notMarked: 0 };
      roster.forEach((r) => {
        if (r.status === 'present') c.present++;
        else if (r.status === 'absent') c.absent++;
        else if (r.status === 'leave') c.leave++;
        else c.notMarked++;
      });
      return c;
    },

    countsHtml(roster, withTotal) {
      const c = AA.att.counts(roster);
      return `<div class="d-flex flex-wrap gap-3 small" data-counts>
        ${withTotal ? `<span class="fw-bold">Students: ${roster.length}</span>` : ''}
        <span class="text-success">Present: <strong>${c.present}</strong></span><span class="text-danger">Absent: <strong>${c.absent}</strong></span>
        <span class="text-warning-emphasis">Leave: <strong>${c.leave}</strong></span><span class="text-secondary">Not Marked: <strong>${c.notMarked}</strong></span></div>`;
    },

    /* Roster table. idKey is the property used as the row identifier (enrollmentId / studentId). */
    rosterTable(roster, o) {
      o = o || {};
      const idKey = o.idKey || 'enrollmentId';
      const rows = roster.map((r) => `<tr data-row="${AA.esc(r[idKey])}">
        <td class="mono fw-semibold">${AA.esc(r.rollNo || '-')}</td>
        <td><div class="fw-semibold">${AA.esc(r.studentName)}</div>${r.admissionNo ? `<div class="small text-secondary mono">${AA.esc(r.admissionNo)}</div>` : ''}</td>
        ${o.showSection ? `<td>${AA.esc(r.sectionName || '-')}</td>` : ''}
        ${o.showStatusBadge ? `<td data-badge>${AA.att.statusBadge(r.status)}</td>` : ''}
        <td><div class="aa-seg" role="group">${SEG.concat([{ val: 'not_marked', label: o.clearLabel || 'Not Marked' }]).map((b) =>
          `<button type="button" data-set="${b.val}" class="${r.status === b.val ? 'on-' + b.val : ''}"${o.canEdit ? '' : ' disabled'}>${b.label}</button>`).join('')}</div></td>
        ${o.showNote ? `<td><input class="form-control form-control-sm aa-col-remark" data-note type="text" value="${AA.esc(r.note || '')}" placeholder="Optional note"${o.canEdit ? '' : ' disabled'}></td>` : ''}
      </tr>`).join('');
      return `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Roll</th><th>Student Name</th>
        ${o.showSection ? '<th>Section</th>' : ''}${o.showStatusBadge ? '<th>Status</th>' : ''}<th>${o.showStatusBadge ? 'Mark Attendance' : 'Attendance Status'}</th>${o.showNote ? '<th>Remark / Note</th>' : ''}</tr></thead>
        <tbody>${rows}</tbody></table></div>`;
    },

    statusBadge(s) {
      const m = AA.STUDENT_STATUS[s] || AA.STUDENT_STATUS.not_marked;
      return AA.badge(m.label, m.variant);
    },

    /* Wires the roster table: clicking a segment button or typing a note mutates `roster` in place. */
    bindRoster(host, roster, idKey, onChange) {
      idKey = idKey || 'enrollmentId';
      host.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-set]');
        if (!btn || btn.disabled) return;
        const tr = btn.closest('tr[data-row]');
        const row = roster.find((r) => String(r[idKey]) === tr.dataset.row);
        if (!row) return;
        row.status = btn.dataset.set;
        tr.querySelectorAll('[data-set]').forEach((b) => { b.className = b.dataset.set === row.status ? 'on-' + row.status : ''; });
        const badge = tr.querySelector('[data-badge]'); if (badge) badge.innerHTML = AA.att.statusBadge(row.status);
        if (onChange) onChange();
      });
      host.addEventListener('input', (e) => {
        if (!e.target.matches('[data-note]')) return;
        const tr = e.target.closest('tr[data-row]');
        const row = roster.find((r) => String(r[idKey]) === tr.dataset.row);
        if (row) row.note = e.target.value;
      });
    },

    markAll(host, roster, status, onChange) {
      roster.forEach((r) => { r.status = status; });
      host.querySelectorAll('tr[data-row]').forEach((tr) => {
        tr.querySelectorAll('[data-set]').forEach((b) => { b.className = b.dataset.set === status ? 'on-' + status : ''; });
        const badge = tr.querySelector('[data-badge]'); if (badge) badge.innerHTML = AA.att.statusBadge(status);
      });
      if (onChange) onChange();
    },

    historyTable(rows, o) {
      o = o || {};
      return `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Date</th><th>Academic Year</th><th>Class &amp; Section</th><th>Present</th><th>Absent</th><th>Leave</th><th>${o.lockLabel || 'Lock'}</th><th>${o.actionHeader || 'Action'}</th></tr></thead><tbody>
        ${rows.map((h, i) => `<tr><td class="mono">${AA.esc(h.date)}</td><td>${AA.esc(h.academicYearName)}</td>
          <td>${AA.esc(h.className)} ${h.sectionName ? `<span class="text-secondary">(Sec ${AA.esc(h.sectionName)})</span>` : ''}</td>
          <td class="text-success fw-semibold">${h.presentCount}</td><td class="text-danger fw-semibold">${h.absentCount}</td><td class="text-warning-emphasis fw-semibold">${h.leaveCount}</td>
          <td>${h.isLocked ? AA.badge('Locked', 'primary') : AA.badge(o.openLabel || 'Open', 'success')}</td>
          <td><button type="button" class="btn btn-sm btn-outline-primary" data-open="${i}">${AA.esc(o.actionLabel || 'Open')}</button></td></tr>`).join('')}
        </tbody></table></div>`;
    },

    /* Principal-only dialog that collects an unlock reason (>= 5 chars). Resolves true when unlocked. */
    unlock(target) {
      return new Promise((resolve) => {
        let done = false;
        const m = AA.modal({
          title: 'Unlock Attendance Register', subtitle: 'Target: ' + target.label, icon: 'unlock', variant: 'warning',
          body: `<form id="unlock-form"><label class="form-label">Reason for Unlocking (minimum 5 characters)</label>
            <textarea class="form-control" name="reason" rows="3" required minlength="5" placeholder="e.g. Correcting medical leave entry verified by parent"></textarea></form>`,
          footer: `<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-warning" type="submit" form="unlock-form">Confirm Unlock</button>`,
          onHidden: () => { if (!done) resolve(false); },
        });
        m.q('#unlock-form').onsubmit = async (e) => {
          e.preventDefault();
          const reason = m.q('[name=reason]').value.trim();
          if (reason.length < 5) return m.error('Please provide a reason of at least 5 characters.');
          m.busy(true);
          const res = await AA.post('/api/attendance/locks/unlock', {
            scope: target.scope, academicYearId: target.academicYearId, classId: target.classId,
            sectionName: target.sectionName || '', date: target.date, reason,
          });
          m.busy(false);
          if (!res.success) return m.error(res.error || 'Failed to unlock attendance.');
          done = true; AA.toast('Attendance unlocked for authorized correction.'); resolve(true); m.close();
        };
      });
    },
  };
})();
