(function () {
  'use strict';
  const AA = window.AA;

  /* Archive-or-delete wizard. opts: { itemType, itemName, dependencySummary?, onArchive?(), onPermanentDelete(confirmationInput) } */
  AA.safeDelete = function (opts) {
    const deps = opts.dependencySummary || [];
    const total = deps.reduce((s, d) => s + d.count, 0);
    let mode = opts.onArchive ? 'choose' : 'confirm_name';
    let typed = '';
    let busy = false;
    const m = AA.modal({ title: '', icon: 'archive', variant: 'danger', body: '', static: false, onHidden: () => {} });

    function setHeader(title, icon, variant) {
      m.q('.modal-title').textContent = title;
      const ic = m.q('.aa-modal-icon');
      if (ic) { ic.className = `aa-modal-icon text-bg-${variant}`; ic.innerHTML = `<i class="bi bi-${icon}"></i>`; }
    }
    const targetLine = `<p class="small text-secondary mb-3">Target: <strong>${AA.esc(opts.itemName)}</strong></p>`;

    function draw() {
      if (mode === 'choose') {
        setHeader(`Archive or Delete ${opts.itemType}`, 'archive', 'primary');
        m.body(`${targetLine}<div data-modal-error></div>
          ${total > 0 ? `<div class="border rounded-3 p-2 mb-3 bg-light"><div class="small fw-bold mb-1">Linked Historical Records:</div>
            ${deps.map((d) => `<div class="small d-flex justify-content-between"><span>${AA.esc(d.label)}:</span><strong>${d.count}</strong></div>`).join('')}</div>` : ''}
          <div class="border border-primary-subtle bg-primary-subtle bg-opacity-25 rounded-3 p-3 mb-3">
            <div class="fw-bold small">Recommended: Archive (Soft Delete)</div>
            <p class="small text-secondary mb-2">Hides this ${AA.esc(opts.itemType.toLowerCase())} from active workflows while preserving all historical attendance and enrollment records.</p>
            <button type="button" class="btn btn-primary btn-sm" data-archive><i class="bi bi-archive me-1"></i>Archive "${AA.esc(opts.itemName)}"</button></div>
          <div class="border border-danger-subtle rounded-3 p-3">
            <div class="fw-bold small text-danger">Permanent Deletion</div>
            <p class="small text-secondary mb-2">Irreversibly removes this ${AA.esc(opts.itemType.toLowerCase())} and linked data. Requires name confirmation and your password.</p>
            <button type="button" class="btn btn-outline-danger btn-sm" data-perm><i class="bi bi-trash me-1"></i>Continue to Permanent Delete</button></div>`);
        m.q('[data-archive]').onclick = async () => {
          if (busy) return; busy = true; m.busy(true);
          try { await opts.onArchive(); m.close(); } catch (e) { m.error((e && e.message) || 'Failed to archive item.'); }
          busy = false; m.busy(false);
        };
        m.q('[data-perm]').onclick = () => { mode = 'confirm_name'; draw(); };
      } else if (mode === 'confirm_name') {
        setHeader(`Step 1 of 2: Confirm ${opts.itemType} Name`, 'exclamation-triangle', 'danger');
        m.body(`${targetLine}<div data-modal-error></div>
          <form id="sd-name"><label class="form-label">Type <strong>${AA.esc(opts.itemName)}</strong> to confirm (case-sensitive)</label>
          <input class="form-control mb-3" name="n" autocomplete="off" value="${AA.esc(typed)}" required>
          <div class="d-flex justify-content-end gap-2"><button type="button" class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-danger" type="submit">Continue</button></div></form>`);
        m.q('#sd-name').onsubmit = (e) => {
          e.preventDefault();
          typed = m.q('[name=n]').value;
          if (typed.trim() !== String(opts.itemName).trim()) return m.error(`Please type "${opts.itemName}" exactly (case-sensitive) to proceed.`);
          mode = 'second_warning_auth'; draw();
        };
      } else {
        setHeader('Step 2 of 2: Principal Authorization', 'shield-lock', 'danger');
        m.body(`${targetLine}<div data-modal-error></div>
          <form id="sd-pw"><label class="form-label">Enter your Principal password to authorize permanent deletion</label>
          <input class="form-control mb-3" type="password" name="pw" autocomplete="current-password" required>
          <div class="d-flex justify-content-end gap-2"><button type="button" class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-danger" type="submit"><i class="bi bi-trash me-1"></i>Delete Permanently</button></div></form>`);
        m.q('#sd-pw').onsubmit = async (e) => {
          e.preventDefault(); m.busy(true); m.error('');
          const re = await AA.post('/api/auth/reauthenticate', { password: m.q('[name=pw]').value });
          if (!re.success) { m.busy(false); return m.error(re.error || 'Principal password verification failed.'); }
          try { await opts.onPermanentDelete(typed.trim()); m.close(); }
          catch (err) { m.error((err && err.message) || 'Failed to complete permanent deletion.'); }
          m.busy(false);
        };
      }
    }
    draw();
    return m;
  };

  /* Archived Records modal (classes / teachers / students). */
  AA.openArchivedRecords = function () {
    let tab = 'classes';
    let data = { classes: [], staff: [], students: [] };
    let classOptions = [];
    let selectedClass = '';
    let selectedSection = '';
    let changed = false;

    const m = AA.modal({
      title: 'Archived Records', subtitle: 'Restore archived records, filter students by class/section, or authorize permanent deletion', icon: 'archive', size: 'lg',
      body: AA.spinner('Loading archived records...'),
      footer: '<button class="btn btn-light" data-bs-dismiss="modal">Close</button>',
      onHidden: () => { if (changed) AA.refreshView(); },
    });

    function getStudentClassOptions() {
      const byId = new Map();
      classOptions.forEach((c) => {
        byId.set(c.id, { id: c.id, name: c.name, sections: Array.from(new Set(c.sections || [])).sort() });
      });
      data.students.forEach((s) => {
        if (!s.classId) return;
        let entry = byId.get(s.classId);
        if (!entry) {
          entry = { id: s.classId, name: s.className || s.classId, sections: [] };
          byId.set(s.classId, entry);
        }
        if (s.sectionName && !entry.sections.includes(s.sectionName)) {
          entry.sections.push(s.sectionName);
          entry.sections.sort();
        }
      });
      return Array.from(byId.values());
    }

    function getSectionsForSelectedClass() {
      if (!selectedClass || selectedClass === '__unenrolled__') return [];
      const opt = getStudentClassOptions().find((c) => c.id === selectedClass);
      const fromMeta = opt ? opt.sections : [];
      const fromStudents = data.students
        .filter((s) => s.classId === selectedClass && s.sectionName)
        .map((s) => s.sectionName);
      return Array.from(new Set(fromMeta.concat(fromStudents))).sort();
    }

    function getFilteredItems() {
      if (tab !== 'students') return data[tab];
      return data.students.filter((s) => {
        if (selectedClass === '__unenrolled__') return !s.classId;
        if (selectedClass && s.classId !== selectedClass) return false;
        if (selectedSection === '__none__') return !s.sectionName;
        if (selectedSection && s.sectionName !== selectedSection) return false;
        return true;
      });
    }

    function describeScope() {
      if (tab === 'classes') return 'all archived classes';
      if (tab === 'staff') return 'all archived teachers';
      if (selectedClass === '__unenrolled__') return 'all unenrolled archived students';
      if (selectedClass) {
        const clsObj = getStudentClassOptions().find((c) => c.id === selectedClass);
        const clsLabel = clsObj ? clsObj.name : selectedClass;
        if (selectedSection === '__none__') return `archived students in ${clsLabel} (No Section)`;
        if (selectedSection) return `archived students in ${clsLabel} - Section ${selectedSection}`;
        return `all archived students in ${clsLabel}`;
      }
      return 'all archived students';
    }

    async function load() {
      const res = await AA.get('/api/archived');
      if (res.success && res.archived) {
        data = res.archived;
        classOptions = res.studentClassOptions || [];
      } else if (!res.success) {
        m.error(res.error || 'Failed to load archived records.');
      }
      draw();
    }

    function row(type, item) {
      const name = type === 'staff' || type === 'students' ? item.fullName : item.name;
      let sub = '';
      if (type === 'classes') {
        sub = `Archived ${item.archivedAt ? new Date(item.archivedAt).toLocaleDateString('en-IN') : ''}`;
      } else if (type === 'staff') {
        sub = item.mobile || '';
      } else {
        const parts = [item.admissionNo || item.id];
        if (item.className) {
          parts.push(item.sectionName ? `${item.className} - Sec ${item.sectionName}` : item.className);
        } else {
          parts.push('Unenrolled');
        }
        if (item.rollNo) parts.push(`Roll ${item.rollNo}`);
        sub = parts.join(' • ');
      }
      const label = type === 'staff' ? `${name} (UID: ${item.uid})` : name;
      return `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 border rounded-3 p-2 mb-2" data-type="${type}" data-id="${AA.esc(item.id)}" data-name="${AA.esc(name)}">
        <div class="min-w-0 flex-grow-1"><div class="fw-semibold small text-truncate">${AA.esc(label)}</div><div class="small text-secondary text-truncate">${AA.esc(sub)}</div></div>
        <div class="d-flex gap-1 flex-shrink-0"><button class="btn btn-sm btn-outline-primary" data-restore><i class="bi bi-arrow-counterclockwise me-1"></i>Restore</button>
        <button class="btn btn-sm btn-outline-danger" data-del title="Permanent Delete"><i class="bi bi-trash"></i></button></div></div>`;
    }

    function draw() {
      const empty = { classes: 'No archived classes found.', staff: 'No archived teacher accounts found.', students: 'No archived students match the selected filter.' };
      const visible = getFilteredItems();
      const clsOpts = getStudentClassOptions();
      const secOpts = getSectionsForSelectedClass();
      const hasUnenrolled = data.students.some((s) => !s.classId);
      const hasNoSection = selectedClass && selectedClass !== '__unenrolled__' && data.students.some((s) => s.classId === selectedClass && !s.sectionName);

      const studentFilterBar = tab === 'students' ? `<div class="row g-2 align-items-end mb-3">
        <div class="col-12 col-sm-5">
          <label class="form-label small text-secondary mb-1">Class</label>
          <select class="form-select form-select-sm" data-arch-class>
            <option value="">All Classes (${data.students.length})</option>
            ${clsOpts.map((c) => {
              const cnt = data.students.filter((s) => s.classId === c.id).length;
              return `<option value="${AA.esc(c.id)}"${selectedClass === c.id ? ' selected' : ''}>${AA.esc(c.name)} (${cnt})</option>`;
            }).join('')}
            ${hasUnenrolled ? `<option value="__unenrolled__"${selectedClass === '__unenrolled__' ? ' selected' : ''}>Unenrolled (${data.students.filter((s) => !s.classId).length})</option>` : ''}
          </select>
        </div>
        <div class="col-12 col-sm-4">
          <label class="form-label small text-secondary mb-1">Section</label>
          <select class="form-select form-select-sm" data-arch-sec${!selectedClass || selectedClass === '__unenrolled__' ? ' disabled' : ''}>
            <option value="">All Sections</option>
            ${secOpts.map((sec) => `<option value="${AA.esc(sec)}"${selectedSection === sec ? ' selected' : ''}>Section ${AA.esc(sec)}</option>`).join('')}
            ${hasNoSection ? `<option value="__none__"${selectedSection === '__none__' ? ' selected' : ''}>No Section</option>` : ''}
          </select>
        </div>
        <div class="col-12 col-sm-3 text-sm-end">
          ${visible.length > 0 ? `<button type="button" class="btn btn-danger btn-sm w-100" data-del-all><i class="bi bi-trash3 me-1"></i>Delete All (${visible.length})</button>` : ''}
        </div>
      </div>` : (visible.length > 0 ? `<div class="d-flex justify-content-end mb-2">
        <button type="button" class="btn btn-danger btn-sm" data-del-all><i class="bi bi-trash3 me-1"></i>Delete All (${visible.length})</button>
      </div>` : '');

      m.body(`<div data-modal-error></div>
        <ul class="nav aa-tabs mb-3">${[['classes', 'Classes'], ['staff', 'Teachers'], ['students', 'Students']].map(([id, l]) =>
          `<li class="nav-item"><button type="button" class="nav-link${tab === id ? ' active' : ''}" data-t="${id}">${l} (${data[id].length})</button></li>`).join('')}</ul>
        ${studentFilterBar}
        <div>${visible.length === 0 ? AA.empty('archive', empty[tab]) : visible.map((i) => row(tab, i)).join('')}</div>`);
    }

    function openBulkDeleteModal(visibleCount) {
      const scope = describeScope();
      const bm = AA.modal({
        title: `Delete ${visibleCount} Archived Record${visibleCount === 1 ? '' : 's'}`,
        subtitle: 'Permanent deletion requires Principal password verification',
        icon: 'exclamation-triangle',
        variant: 'danger',
        size: 'sm',
        body: `<div data-modal-error></div>
          <p class="small text-secondary mb-3">You are about to permanently delete <strong>${visibleCount}</strong> record(s) from <strong>${AA.esc(scope)}</strong>. This cannot be undone.</p>
          <form id="arch-bulk-form">
            <label class="form-label small fw-semibold">Type <strong>DELETE ALL</strong> to confirm</label>
            <input class="form-control mb-2" name="confirm" autocomplete="off" placeholder="DELETE ALL" required>
            <label class="form-label small fw-semibold">Principal Password</label>
            <input class="form-control mb-3" type="password" name="pw" autocomplete="current-password" placeholder="Enter your Principal password" required>
            <div class="d-flex justify-content-end gap-2">
              <button type="button" class="btn btn-light" data-bs-dismiss="modal">Cancel</button>
              <button type="submit" class="btn btn-danger"><i class="bi bi-trash3 me-1"></i>Delete All</button>
            </div>
          </form>`,
      });
      bm.q('#arch-bulk-form').onsubmit = async (e) => {
        e.preventDefault();
        const confirmVal = bm.q('[name=confirm]').value.trim();
        const pwVal = bm.q('[name=pw]').value;
        if (confirmVal !== 'DELETE ALL') {
          return bm.error('Please type DELETE ALL exactly to confirm.');
        }
        if (!pwVal) {
          return bm.error('Principal password is required.');
        }
        bm.busy(true);
        bm.error('');
        const re = await AA.post('/api/auth/reauthenticate', { password: pwVal });
        if (!re.success) {
          bm.busy(false);
          return bm.error(re.error || 'Principal password verification failed.');
        }
        const payload = {
          type: tab,
          confirmationInput: confirmVal,
        };
        if (tab === 'students' && selectedClass) {
          payload.classId = selectedClass;
          if (selectedSection) payload.sectionName = selectedSection;
        }
        const res = await AA.del('/api/archived/bulk', payload);
        bm.busy(false);
        if (!res.success) {
          return bm.error(res.error || 'Bulk permanent deletion failed.');
        }
        const deletedSet = new Set(res.deletedIds || []);
        data[tab] = data[tab].filter((item) => !deletedSet.has(item.id));
        changed = true;
        AA.clearCache();
        AA.toast(res.message || `Deleted ${res.deletedCount || 0} archived record(s).`, res.deletedCount > 0 ? 'success' : 'warning');
        bm.close();
        draw();
      };
    }

    m.el.addEventListener('change', (e) => {
      const clsSel = e.target.closest('[data-arch-class]');
      if (clsSel) {
        selectedClass = clsSel.value;
        selectedSection = '';
        draw();
        return;
      }
      const secSel = e.target.closest('[data-arch-sec]');
      if (secSel) {
        selectedSection = secSel.value;
        draw();
      }
    });

    m.el.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-t]');
      if (t) { tab = t.dataset.t; draw(); return; }
      if (e.target.closest('[data-del-all]')) {
        const visible = getFilteredItems();
        if (visible.length > 0) openBulkDeleteModal(visible.length);
        return;
      }
      const holder = e.target.closest('[data-type]'); if (!holder) return;
      const { type, id, name } = holder.dataset;
      if (e.target.closest('[data-restore]')) {
        const res = await AA.post(`/api/${type}/${id}/restore`, {});
        if (res.success) {
          AA.toast(`Restored "${name}" to active status.`);
          data[type] = data[type].filter((item) => item.id !== id);
          changed = true;
          AA.clearCache();
          draw();
        } else m.error(res.error || 'Failed to restore record.');
      } else if (e.target.closest('[data-del]')) {
        const endpoint = `/api/${type}/${id}`;
        AA.safeDelete({
          itemType: type === 'classes' ? 'Class' : type === 'staff' ? 'Staff' : 'Student', itemName: name,
          onPermanentDelete: async (confirmationInput) => {
            const res = await AA.del(endpoint, { confirmationInput });
            if (!res.success) throw new Error(res.error || 'Permanent deletion refused.');
            AA.toast(`Permanently deleted "${name}".`);
            data[type] = data[type].filter((item) => item.id !== id);
            changed = true;
            AA.clearCache();
            draw();
          },
        });
      }
    });
    load();
  };
})();
