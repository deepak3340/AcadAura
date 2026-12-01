(function () {
  'use strict';
  const AA = window.AA;
  const TABS = [{ id: 'classes', label: 'Classes & Sections', icon: 'layers' }, { id: 'years', label: 'Academic Years', icon: 'calendar-range' }];

  AA.views.principal.classes = {
    async render(ctx) {
      const S = { tab: 'classes', classes: [], years: [] };
      ctx.el.innerHTML = `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-1"><div id="tabs" class="flex-grow-1"></div><div id="head-action" class="mb-3"></div></div><div id="tab-body"></div>`;
      const body = ctx.el.querySelector('#tab-body');

      const drawHead = () => {
        ctx.el.querySelector('#tabs').innerHTML = AA.tabs(TABS, S.tab);
        const act = ctx.el.querySelector('#head-action');
        act.innerHTML = S.tab === 'classes'
          ? '<button class="btn btn-primary btn-sm" id="add-class"><i class="bi bi-plus-lg me-1"></i>Add Class</button>'
          : '<button class="btn btn-primary btn-sm" id="add-year"><i class="bi bi-plus-lg me-1"></i>Create Academic Year</button>';
        const ac = act.querySelector('#add-class'); if (ac) ac.onclick = () => classModal(null);
        const ay = act.querySelector('#add-year'); if (ay) ay.onclick = yearModal;
      };
      ctx.el.querySelector('#tabs').addEventListener('click', (e) => {
        const b = e.target.closest('[data-tab]'); if (!b) return;
        S.tab = b.dataset.tab; drawHead(); draw();
      });

      async function loadClasses() {
        const res = await AA.get('/api/classes', { includeInactive: 'true' });
        S.classes = res.success ? res.classes || [] : [];
        if (S.tab === 'classes' && ctx.alive()) drawClasses();
      }
      async function loadYears() {
        const res = await AA.get('/api/academic-years');
        S.years = res.success ? res.academicYears || [] : [];
        if (S.tab === 'years' && ctx.alive()) drawYears();
      }

      /* ---------------------------------------------------------- classes */
      function drawClasses() {
        if (S.classes.length === 0) { body.innerHTML = `<div class="aa-card">${AA.empty('layers', 'No classes configured yet.', 'Click "Add Class" to create classes and sections.')}</div>`; return; }
        body.innerHTML = S.classes.map((c) => `
          <div class="aa-card mb-3" data-class="${AA.esc(c.id)}">
            <div class="d-flex flex-wrap justify-content-between align-items-start gap-2">
              <div class="min-w-0"><h3 class="aa-card-title">${AA.esc(c.name)}</h3>
                <div class="aa-card-sub">${c.room ? `Room ${AA.esc(c.room)} \u2022 ` : ''}${c.studentCount || 0} active student(s) &bull; Status: ${AA.esc(c.status)}</div></div>
              <div class="d-flex gap-1 flex-shrink-0"><button class="btn btn-sm btn-outline-secondary" data-edit title="Edit Class"><i class="bi bi-pencil"></i></button>
                <button class="btn btn-sm btn-outline-danger" data-delete title="Archive or Delete Class"><i class="bi bi-trash"></i></button></div></div>
            <hr class="my-3">
            <div class="small fw-bold text-uppercase text-secondary mb-2">Sections</div>
            <div class="d-flex flex-wrap gap-2 mb-3">${(c.sectionRecords || []).length === 0 ? '<span class="small text-secondary">Single Batch (No sections)</span>' :
              c.sectionRecords.map((s) => `<button type="button" class="btn btn-sm ${s.status === 'active' ? 'btn-primary' : 'btn-outline-secondary'}" data-section="${AA.esc(s.id)}" data-status="${s.status}" title="Click to toggle section active/inactive">Section ${AA.esc(s.name)}</button>`).join('')}</div>
            <div class="input-group input-group-sm aa-section-add"><input class="form-control" maxlength="8" data-new-section placeholder="Add section (e.g. C)"><button class="btn btn-outline-primary" data-add-section>Add Section</button></div>
          </div>`).join('');
      }
      body.addEventListener('click', async (e) => {
        if (S.tab !== 'classes') return;
        const card = e.target.closest('[data-class]'); if (!card) return;
        const cls = S.classes.find((c) => c.id === card.dataset.class);
        if (e.target.closest('[data-edit]')) return classModal(cls);
        if (e.target.closest('[data-delete]')) return deleteClass(cls);
        const sec = e.target.closest('[data-section]');
        if (sec) {
          sec.disabled = true;
          const next = sec.dataset.status === 'active' ? 'inactive' : 'active';
          const res = await AA.put(`/api/sections/${sec.dataset.section}`, { status: next });
          if (res.success) loadClasses(); else { sec.disabled = false; AA.toast(res.error || 'Failed to update section.', 'error'); }
          return;
        }
        const addBtn = e.target.closest('[data-add-section]');
        if (addBtn) {
          const input = card.querySelector('[data-new-section]'); const val = input.value.trim().toUpperCase();
          if (!val) return;
          addBtn.disabled = true;
          const res = await AA.post(`/api/classes/${cls.id}/sections`, { name: val });
          if (res.success) { AA.toast(`Added section "${val}".`); loadClasses(); } else { addBtn.disabled = false; AA.toast(res.error || 'Failed to add section.', 'error'); }
        }
      });

      function classModal(cls) {
        const m = AA.modal({
          title: cls ? 'Edit Class' : 'Add New Class', icon: 'layers',
          body: `<form id="class-form"><div class="mb-3"><label class="form-label">Class Name</label><input class="form-control" name="name" required placeholder="e.g. Class 10" value="${AA.esc(cls ? cls.name : '')}"></div>
            <div class="row g-3 mb-3"><div class="col-12 col-sm-6"><label class="form-label">Room (Optional)</label><input class="form-control" name="room" placeholder="e.g. 101" value="${AA.esc(cls ? cls.room || '' : '')}"></div>
            <div class="col-12 col-sm-6"><label class="form-label">Sort Order</label><input class="form-control" type="number" name="order" value="${cls ? cls.displayOrder || 0 : S.classes.length + 1}"></div></div>
            ${cls ? '' : '<div class="mb-1"><label class="form-label">Initial Sections (comma-separated, leave blank for single batch)</label><input class="form-control" name="sections" placeholder="A, B" value="A, B"></div>'}</form>`,
          footer: '<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" type="submit" form="class-form">Save Class</button>',
        });
        m.q('#class-form').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target); m.busy(true);
          let res;
          if (cls) res = await AA.put(`/api/classes/${cls.id}`, { name: f.name, room: f.room, displayOrder: Number(f.order) });
          else res = await AA.post('/api/classes', { name: f.name, room: f.room, displayOrder: Number(f.order), sections: String(f.sections || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean) });
          m.busy(false);
          if (res.success) { AA.toast(cls ? 'Class updated.' : `Created class "${f.name}".`); m.close(); loadClasses(); } else m.error(res.error || 'Failed to save class.');
        };
      }

      function deleteClass(cls) {
        AA.safeDelete({
          itemType: 'Class', itemName: cls.name,
          onArchive: async () => {
            const res = await AA.post(`/api/classes/${cls.id}/archive`, {});
            if (!res.success) throw new Error(res.error);
            AA.toast(`Archived "${cls.name}".`); loadClasses();
          },
          onPermanentDelete: async (confirmationInput) => {
            const res = await AA.del(`/api/classes/${cls.id}`, { confirmationInput });
            if (!res.success) throw new Error(res.error);
            AA.toast(`Deleted "${cls.name}".`); loadClasses();
          },
        });
      }

      /* ------------------------------------------------------------ years */
      function drawYears() {
        body.innerHTML = `<div class="aa-card">${S.years.length === 0 ? AA.empty('calendar-range', 'No academic years created yet.') :
          `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Academic Year</th><th>Start Date</th><th>End Date</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          ${S.years.map((y) => `<tr data-year="${AA.esc(y.id)}"><td class="fw-semibold">${AA.esc(y.name)}</td><td>${AA.esc(y.startDate)}</td><td>${AA.esc(y.endDate)}</td>
            <td>${AA.badge(y.status, AA.statusVariant(y.status))}</td>
            <td><div class="d-flex gap-1">${y.status === 'upcoming' ? '<button class="btn btn-sm btn-outline-success" data-activate><i class="bi bi-play-circle me-1"></i>Activate</button>' : ''}
              ${y.status !== 'closed' ? '<button class="btn btn-sm btn-outline-secondary" data-close><i class="bi bi-lock me-1"></i>Close Year</button>' : ''}</div></td></tr>`).join('')}</tbody></table></div>`}</div>`;
      }
      body.addEventListener('click', async (e) => {
        if (S.tab !== 'years') return;
        const tr = e.target.closest('[data-year]'); if (!tr) return;
        const y = S.years.find((x) => x.id === tr.dataset.year);
        const act = e.target.closest('[data-activate]'); const cl = e.target.closest('[data-close]');
        if (!act && !cl) return;
        const ok = await AA.confirm(act
          ? { title: `Activate Academic Year "${y.name}"?`, message: 'Activating this session will automatically close any currently active academic year while preserving all historical data.', confirmText: 'Activate Session' }
          : { title: `Close Academic Year "${y.name}"?`, message: 'Closing an academic year makes its enrollments historical and read-only. You can still view historical reports anytime.', confirmText: 'Close Session', variant: 'warning' });
        if (!ok) return;
        const res = await AA.post(`/api/academic-years/${y.id}/${act ? 'activate' : 'close'}`, {});
        if (res.success) { AA.toast(res.message || `${act ? 'Activated' : 'Closed'} "${y.name}".`); await loadYears(); await AA.refreshContext(); }
        else AA.toast(res.error || (act ? 'Failed to activate.' : 'Failed to close year.'), 'error');
      });

      function yearModal() {
        const m = AA.modal({
          title: 'Create Academic Year', icon: 'calendar-range',
          body: `<form id="year-form"><div class="mb-3"><label class="form-label">Academic Year Name</label><input class="form-control" name="name" required placeholder="e.g. 2027\u201328"></div>
            <div class="row g-3 mb-3"><div class="col-12 col-sm-6"><label class="form-label">Start Date</label><input class="form-control" type="date" name="start" required></div>
            <div class="col-12 col-sm-6"><label class="form-label">End Date</label><input class="form-control" type="date" name="end" required></div></div>
            <div><label class="form-label">Notes (Optional)</label><input class="form-control" name="notes"></div></form>`,
          footer: '<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" type="submit" form="year-form">Create Year</button>',
        });
        m.q('#year-form').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target); m.busy(true);
          const res = await AA.post('/api/academic-years', { name: f.name, startDate: f.start, endDate: f.end, notes: f.notes });
          m.busy(false);
          if (res.success) { AA.toast(`Academic Year "${f.name}" created.`); m.close(); loadYears(); } else m.error(res.error || 'Failed to create academic year.');
        };
      }

      function draw() { S.tab === 'classes' ? drawClasses() : drawYears(); }
      drawHead();
      body.innerHTML = AA.skeleton(3);
      await Promise.all([loadClasses(), loadYears()]);
      draw();
    },
  };
})();
