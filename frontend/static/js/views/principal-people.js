(function () {
  'use strict';
  const AA = window.AA;
  const TABS = [
    { id: 'students', label: 'Students', icon: 'mortarboard' },
    { id: 'staff', label: 'Teachers & Staff', icon: 'people' },
    { id: 'assignments', label: 'Class Assignments', icon: 'person-plus' },
    { id: 'promotion', label: 'Enrollment & Promotion', icon: 'arrow-right-circle' },
  ];
  const GENDERS = ['Male', 'Female', 'Other'];
  const genderOptions = (sel) => GENDERS.map((g) => `<option${g === sel ? ' selected' : ''}>${g}</option>`).join('');
  const sectionOptions = (cls, sel, singleLabel) => {
    const secs = (cls && cls.sections) || [];
    return secs.length === 0 ? `<option value="">${singleLabel || 'Single Batch'}</option>` : secs.map((s) => `<option value="${AA.esc(s)}"${s === sel ? ' selected' : ''}>Section ${AA.esc(s)}</option>`).join('');
  };

  AA.views.principal.people = {
    async render(ctx) {
      const p = ctx.params || {};
      const S = {
        tab: TABS.some((t) => t.id === p.tab) ? p.tab : 'students',
        years: [], classes: [], staff: [], students: [], assignments: [],
        ayId: '', classFilter: 'all', sectionFilter: 'all', search: '',
        promoSource: '', promoTarget: '', promoClass: 'all', candidates: [], promoRows: {},
      };

      async function loadMaster() {
        const [ayRes, clsRes, stfRes, asgRes] = await Promise.all([
          AA.get('/api/academic-years', null, { ttl: 30000 }),
          AA.get('/api/classes', null, { ttl: 30000 }),
          AA.get('/api/staff', null, { ttl: 30000 }),
          AA.get('/api/assignments', null, { ttl: 30000 }),
        ]);
        if (ayRes.success) {
          S.years = ayRes.academicYears || [];
          const active = S.years.find((y) => y.status === 'active') || S.years[0];
          if (active && !S.ayId) S.ayId = active.id;
          if (active && !S.promoSource) S.promoSource = active.id;
          const upcoming = S.years.find((y) => y.status === 'upcoming');
          if (upcoming && !S.promoTarget) S.promoTarget = upcoming.id;
        }
        if (clsRes.success) S.classes = clsRes.classes || [];
        if (stfRes.success) S.staff = stfRes.staff || [];
        if (asgRes.success) S.assignments = asgRes.assignments || [];
      }
      async function loadStudents() {
        const res = await AA.get('/api/students', { academicYearId: S.ayId, classId: S.classFilter, sectionName: S.sectionFilter, search: S.search.trim() });
        if (res.success) S.students = res.students || [];
      }
      await Promise.all([loadMaster().then(loadStudents)]);
      if (!ctx.alive()) return;

      ctx.el.innerHTML = `<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-1"><div id="tabs" class="flex-grow-1 min-w-0"></div><div id="head-action" class="mb-3"></div></div><div id="tab-body"></div>`;
      const tabsEl = ctx.el.querySelector('#tabs');
      const body = ctx.el.querySelector('#tab-body');
      const classById = (id) => S.classes.find((c) => c.id === id);

      function drawHead(syncScroll) {
        AA.updateTabs(tabsEl, TABS, S.tab, 'data-tab', syncScroll);
        const act = ctx.el.querySelector('#head-action');
        const label = { students: 'Add Student', staff: 'Add Teacher', assignments: 'Assign Teacher' }[S.tab];
        act.innerHTML = label ? `<button class="btn btn-primary btn-sm" id="head-btn"><i class="bi bi-plus-lg me-1"></i>${label}</button>` : '';
        const b = act.querySelector('#head-btn');
        if (b) b.onclick = () => ({ students: () => studentModal(null), staff: () => staffModal(null), assignments: assignModal })[S.tab]();
      }
      function selectTab(nextId, dir) {
        if (!nextId || nextId === S.tab || !TABS.some((t) => t.id === nextId)) return;
        const prevIdx = TABS.findIndex((t) => t.id === S.tab);
        const nextIdx = TABS.findIndex((t) => t.id === nextId);
        S.tab = nextId;
        drawHead(true);
        AA.animateTabPanel(body, dir || (nextIdx >= prevIdx ? 1 : -1));
        draw();
      }
      tabsEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-tab]'); if (!b) return;
        selectTab(b.dataset.tab);
      });
      AA.bindTabSwipe({ el: body, tabsEl, tabs: TABS, getActive: () => S.tab, onSelect: selectTab, ctx });

      /* ----------------------------------------------------------- students */
      function drawStudents() {
        const fc = classById(S.classFilter);
        body.innerHTML = `<div class="aa-card mb-3"><div class="row g-2">
            <div class="col-12 col-lg-4"><div class="input-group input-group-sm"><span class="input-group-text bg-white"><i class="bi bi-search"></i></span><input class="form-control" id="stu-search" placeholder="Search name, roll, adm no..." value="${AA.esc(S.search)}"></div></div>
            <div class="col-12 col-sm-6 col-lg-3"><select class="form-select form-select-sm" id="stu-ay">${S.years.map((y) => `<option value="${y.id}"${y.id === S.ayId ? ' selected' : ''}>AY ${AA.esc(y.name)} (${y.status})</option>`).join('')}</select></div>
            <div class="col-12 col-sm-6 col-lg-3"><select class="form-select form-select-sm" id="stu-class"><option value="all">All Classes</option>${AA.options(S.classes, S.classFilter)}</select></div>
            <div class="col-12 col-lg-2"><select class="form-select form-select-sm" id="stu-sec"${S.classFilter === 'all' || !(fc && fc.sections && fc.sections.length) ? ' disabled' : ''}><option value="all">All Sections</option>${((fc && fc.sections) || []).map((s) => `<option value="${AA.esc(s)}"${s === S.sectionFilter ? ' selected' : ''}>Section ${AA.esc(s)}</option>`).join('')}</select></div></div></div>
          <div class="aa-card" id="stu-list"></div>`;
        const reload = async () => { await loadStudents(); if (S.tab === 'students' && ctx.alive()) drawStudentList(); };
        body.querySelector('#stu-search').oninput = AA.debounce((e) => { S.search = e.target.value; reload(); }, 300);
        body.querySelector('#stu-ay').onchange = (e) => { S.ayId = e.target.value; reload(); };
        body.querySelector('#stu-class').onchange = (e) => { S.classFilter = e.target.value; S.sectionFilter = 'all'; drawStudents(); reload(); };
        body.querySelector('#stu-sec').onchange = (e) => { S.sectionFilter = e.target.value; reload(); };
        drawStudentList();
      }
      function drawStudentList() {
        const box = body.querySelector('#stu-list'); if (!box) return;
        box.innerHTML = S.students.length === 0 ? AA.empty('people', 'No students found matching current filters.') :
          `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Adm No</th><th>Roll</th><th>Student Name</th><th>Class &amp; Section</th><th>Guardian</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          ${S.students.map((s) => `<tr data-id="${AA.esc(s.id)}"><td class="mono">${AA.esc(s.admissionNo || '-')}</td><td class="mono">${AA.esc(s.rollNo || '-')}</td><td class="fw-semibold">${AA.esc(s.fullName)}</td>
            <td>${s.className ? AA.esc(s.className) + (s.sectionName ? ` (${AA.esc(s.sectionName)})` : '') : '<span class="text-secondary">Unenrolled in Year</span>'}</td>
            <td>${AA.esc(s.guardianName || '-')} ${s.guardianMobile ? `<span class="text-secondary">(${AA.esc(s.guardianMobile)})</span>` : ''}</td>
            <td>${AA.badge(s.lifecycleStatus, AA.statusVariant(s.lifecycleStatus))}</td>
            <td><div class="d-flex gap-1 flex-nowrap">
              <button class="btn btn-sm btn-outline-secondary" data-act="view" title="View Student Profile & History"><i class="bi bi-eye"></i></button>
              <button class="btn btn-sm btn-outline-secondary" data-act="edit" title="Edit Student"><i class="bi bi-pencil"></i></button>
              <button class="btn btn-sm btn-outline-secondary" data-act="status" title="${s.lifecycleStatus === 'active' ? 'Deactivate' : 'Activate'}"><i class="bi bi-power"></i></button>
              <button class="btn btn-sm btn-outline-danger" data-act="delete" title="Archive / Delete"><i class="bi bi-trash"></i></button></div></td></tr>`).join('')}</tbody></table></div>`;
      }
      body.addEventListener('click', async (e) => {
        if (S.tab !== 'students') return;
        const btn = e.target.closest('[data-act]'); if (!btn) return;
        const stu = S.students.find((s) => s.id === btn.closest('tr').dataset.id); if (!stu) return;
        if (btn.dataset.act === 'view') return studentProfile(stu.id);
        if (btn.dataset.act === 'edit') return studentModal(stu);
        if (btn.dataset.act === 'status') {
          btn.disabled = true;
          const next = stu.lifecycleStatus === 'active' ? 'inactive' : 'active';
          const res = await AA.post(`/api/students/${stu.id}/status`, { status: next });
          if (res.success) { AA.toast(`Updated "${stu.fullName}" to ${next}.`); await loadStudents(); drawStudentList(); } else { btn.disabled = false; AA.toast(res.error || 'Failed to update status.', 'error'); }
          return;
        }
        if (btn.dataset.act === 'delete') deleteEntity('Student', 'students', stu.id, stu.fullName);
      });

      async function studentProfile(id) {
        const res = await AA.get('/api/students/' + id);
        if (!res.success) return AA.toast(res.error || 'Failed to load student profile.', 'error');
        const st = res.student;
        AA.modal({
          title: st.fullName, subtitle: `Permanent ID: ${st.id} \u2022 Adm No: ${st.admissionNo || '-'}`, icon: 'person-vcard', size: 'lg',
          body: `<div class="row g-2 small mb-3"><div class="col-12 col-sm-6">Gender: <strong>${AA.esc(st.gender)}</strong></div><div class="col-12 col-sm-6">Status: <strong>${AA.esc(st.lifecycleStatus)}</strong></div>
            <div class="col-12 col-sm-6">Guardian: <strong>${AA.esc(st.guardianName || '-')}</strong></div><div class="col-12 col-sm-6">Contact: <strong>${AA.esc(st.guardianMobile || '-')}</strong></div></div>
            <h6 class="fw-bold small text-uppercase text-secondary">Academic Year Enrollment &amp; Attendance History</h6>
            ${(res.enrollments || []).length === 0 ? '<div class="small text-secondary">No enrollments yet.</div>' : res.enrollments.map((e) => `<div class="d-flex flex-wrap justify-content-between gap-2 border rounded-3 p-2 mb-2">
              <div><div class="small fw-semibold">AY ${AA.esc(e.academicYearName)} &bull; ${AA.esc(e.className)} ${e.sectionName ? `(Sec ${AA.esc(e.sectionName)})` : ''} &bull; Roll ${AA.esc(e.rollNo)}</div>
                <div class="small text-secondary">Decision: ${AA.esc(e.promotionDecision)} &bull; Enrollment Status: ${AA.esc(e.status)}</div></div>
              <div class="d-flex gap-2 small mono"><span class="text-success">P:${(e.attendanceSummary && e.attendanceSummary.presentDays) || 0}</span><span class="text-danger">A:${(e.attendanceSummary && e.attendanceSummary.absentDays) || 0}</span><span class="text-warning-emphasis">L:${(e.attendanceSummary && e.attendanceSummary.leaveDays) || 0}</span></div></div>`).join('')}`,
          footer: '<button class="btn btn-light" data-bs-dismiss="modal">Close</button>',
        });
      }

      function studentModal(stu) {
        if (!stu && S.classes.length === 0) return AA.toast('Create at least one active class in Classes module first.', 'error');
        const first = stu ? classById(stu.classId) || S.classes[0] : S.classes[0];
        const m = AA.modal({
          title: stu ? 'Edit Student Record' : 'Admit & Enroll Student', icon: 'person-plus', size: 'lg',
          body: `<form id="stu-form"><div class="row g-3">
            <div class="col-md-6"><label class="form-label">Admission No (Optional)</label><input class="form-control" name="admissionNo" placeholder="Auto-generated if blank" value="${AA.esc(stu ? stu.admissionNo || '' : '')}"></div>
            <div class="col-md-6"><label class="form-label">Roll No *</label><input class="form-control" name="rollNo" required value="${AA.esc(stu ? stu.rollNo || '' : '')}"></div>
            <div class="col-12"><label class="form-label">Student Full Name *</label><input class="form-control" name="fullName" required value="${AA.esc(stu ? stu.fullName : '')}"></div>
            <div class="col-md-6"><label class="form-label">Class *</label><select class="form-select" name="classId">${AA.options(S.classes, first ? first.id : '')}</select></div>
            <div class="col-md-6"><label class="form-label">Section</label><select class="form-select" name="sectionName"${!(first && first.sections && first.sections.length) ? ' disabled' : ''}>${sectionOptions(first, stu ? stu.sectionName : '')}</select></div>
            <div class="col-md-4"><label class="form-label">Gender</label><select class="form-select" name="gender">${genderOptions(stu ? stu.gender : 'Male')}</select></div>
            <div class="col-md-4"><label class="form-label">Guardian Name</label><input class="form-control" name="guardianName" value="${AA.esc(stu ? stu.guardianName || '' : '')}"></div>
            <div class="col-md-4"><label class="form-label">Guardian Mobile</label><input class="form-control" type="tel" name="guardianMobile" maxlength="10" value="${AA.esc(stu ? stu.guardianMobile || '' : '')}"></div></div></form>`,
          footer: '<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" type="submit" form="stu-form">Save Student</button>',
        });
        const clsSel = m.q('[name=classId]'); const secSel = m.q('[name=sectionName]');
        clsSel.onchange = () => { const c = classById(clsSel.value); secSel.innerHTML = sectionOptions(c, ''); secSel.disabled = !(c && c.sections && c.sections.length); };
        m.q('[name=guardianMobile]').oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, ''); };
        m.q('#stu-form').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target); m.busy(true);
          const payload = { admissionNo: f.admissionNo, fullName: f.fullName, gender: f.gender, guardianName: f.guardianName, guardianMobile: f.guardianMobile, academicYearId: S.ayId, classId: f.classId, sectionName: secSel.disabled ? '' : secSel.value, rollNo: f.rollNo };
          const res = stu ? await AA.put(`/api/students/${stu.id}`, payload) : await AA.post('/api/students', payload);
          m.busy(false);
          if (res.success) { AA.toast(stu ? 'Student updated.' : 'Student admitted & enrolled.'); m.close(); await loadStudents(); if (S.tab === 'students') drawStudentList(); } else m.error(res.error || 'Failed to save student.');
        };
      }

      function deleteEntity(type, path, id, name) {
        AA.safeDelete({
          itemType: type, itemName: name,
          onArchive: async () => {
            const res = await AA.post(`/api/${path}/${id}/archive`, {}); if (!res.success) throw new Error(res.error);
            AA.toast(`Archived "${name}".`); await refreshAll();
          },
          onPermanentDelete: async (confirmationInput) => {
            const res = await AA.del(`/api/${path}/${id}`, { confirmationInput }); if (!res.success) throw new Error(res.error);
            AA.toast(`Permanently deleted "${name}".`); await refreshAll();
          },
        });
      }
      async function refreshAll() { await loadMaster(); await loadStudents(); if (ctx.alive()) draw(); }

      /* -------------------------------------------------------------- staff */
      function drawStaff() {
        body.innerHTML = `<div class="aa-card">${S.staff.length === 0 ? AA.empty('person-badge', 'No Teachers / Staff added yet.', 'Click "Add Teacher" to create an account.') :
          `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>UID</th><th>Teacher Name</th><th>Mobile / Email</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          ${S.staff.map((t) => `<tr data-id="${AA.esc(t.id)}"><td class="mono">${AA.esc(t.uid)}</td><td><div class="fw-semibold">${AA.esc(t.fullName)}</div><div class="small text-secondary">${AA.esc(t.designation || 'Teacher')}</div></td>
            <td><div>${AA.esc(t.mobile)}</div><div class="small text-secondary">${AA.esc(t.email)}</div></td><td>${AA.badge(t.status, t.status === 'active' ? 'success' : 'danger')}</td>
            <td><div class="d-flex gap-1 flex-nowrap"><button class="btn btn-sm btn-outline-secondary" data-act="reset" title="Reset Teacher Password"><i class="bi bi-key"></i></button>
              <button class="btn btn-sm btn-outline-secondary" data-act="edit" title="Edit Teacher"><i class="bi bi-pencil"></i></button>
              <button class="btn btn-sm btn-outline-secondary" data-act="toggle" title="Activate / Deactivate"><i class="bi bi-power"></i></button>
              <button class="btn btn-sm btn-outline-danger" data-act="delete" title="Archive / Delete"><i class="bi bi-trash"></i></button></div></td></tr>`).join('')}</tbody></table></div>`}</div>`;
      }
      body.addEventListener('click', async (e) => {
        if (S.tab !== 'staff') return;
        const btn = e.target.closest('[data-act]'); if (!btn) return;
        const t = S.staff.find((x) => x.id === btn.closest('tr').dataset.id); if (!t) return;
        if (btn.dataset.act === 'reset') return resetModal(t);
        if (btn.dataset.act === 'edit') return staffModal(t);
        if (btn.dataset.act === 'toggle') {
          btn.disabled = true;
          const res = await AA.post(`/api/staff/${t.id}/toggle-status`, {});
          if (res.success) { AA.toast(`Teacher "${t.fullName}" status updated.`); await loadMaster(); drawStaff(); } else { btn.disabled = false; AA.toast(res.error || 'Failed to update status.', 'error'); }
          return;
        }
        if (btn.dataset.act === 'delete') deleteEntity('Staff', 'staff', t.id, t.fullName);
      });

      function staffModal(t) {
        const m = AA.modal({
          title: t ? 'Edit Teacher Profile' : 'Add Teacher / Staff', icon: 'person-badge',
          body: `<form id="staff-form"><div class="row g-3">
            <div class="col-12"><label class="form-label">Full Name *</label><input class="form-control" name="fullName" required value="${AA.esc(t ? t.fullName : '')}"></div>
            <div class="col-md-7"><label class="form-label">10-Digit Mobile *</label><input class="form-control" type="tel" name="mobile" required maxlength="10" value="${AA.esc(t ? t.mobile : '')}"></div>
            <div class="col-md-5"><label class="form-label">Gender</label><select class="form-select" name="gender">${genderOptions(t ? t.gender || 'Male' : 'Male')}</select></div>
            <div class="col-12"><label class="form-label">Email Address *</label><input class="form-control" type="email" name="email" required value="${AA.esc(t ? t.email : '')}"></div>
            <div class="col-12"><label class="form-label">Designation</label><input class="form-control" name="designation" value="${AA.esc(t ? t.designation || 'Teacher' : 'Teacher')}"></div>
            ${t ? '' : '<div class="col-12"><label class="form-label">Initial Password * (8+ chars, letter + number)</label><input class="form-control" type="password" name="password" required autocomplete="new-password" placeholder="e.g. Teacher@123"></div>'}</div></form>`,
          footer: '<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" type="submit" form="staff-form">Save Teacher</button>',
        });
        m.q('[name=mobile]').oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, ''); };
        m.q('#staff-form').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target);
          if (!t) { const weak = AA.validatePassword(f.password); if (weak) return m.error(weak); }
          const payload = { fullName: f.fullName, mobile: f.mobile, email: f.email, designation: f.designation, gender: f.gender };
          if (!t) payload.password = f.password;
          m.busy(true);
          const res = t ? await AA.put(`/api/staff/${t.id}`, payload) : await AA.post('/api/staff', payload);
          m.busy(false);
          if (res.success) { AA.toast(t ? 'Teacher updated.' : `Teacher created (UID: ${res.staff && res.staff.uid}).`); m.close(); await loadMaster(); if (S.tab === 'staff') drawStaff(); } else m.error(res.error || 'Failed to save teacher.');
        };
      }

      function resetModal(t) {
        const m = AA.modal({
          title: 'Reset Teacher Password', subtitle: `${t.fullName} (UID: ${t.uid})`, icon: 'key', size: 'sm',
          body: `<form id="reset-form"><div class="mb-3"><label class="form-label">New Password (8+ chars, letter + number)</label><input class="form-control" type="password" name="n1" autocomplete="new-password" required></div>
            <div><label class="form-label">Confirm New Password</label><input class="form-control" type="password" name="n2" autocomplete="new-password" required></div></form>`,
          footer: '<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" type="submit" form="reset-form">Reset Password</button>',
        });
        m.q('#reset-form').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target);
          const weak = AA.validatePassword(f.n1); if (weak) return m.error(weak);
          if (f.n1 !== f.n2) return m.error('New password and confirmation do not match.');
          m.busy(true);
          const res = await AA.post(`/api/principal/teachers/${t.id}/reset-password`, { newPassword: f.n1, confirmPassword: f.n2 });
          m.busy(false);
          if (res.success) { AA.toast(res.message || 'Teacher password reset.'); m.close(); } else m.error(res.error || 'Failed to reset password.');
        };
      }

      /* -------------------------------------------------------- assignments */
      function drawAssignments() {
        body.innerHTML = `<div class="aa-card">${S.assignments.length === 0 ? AA.empty('person-plus', 'No class assignments yet.', 'Assign a teacher to a class/section with effective dates.') :
          `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Teacher</th><th>Class &amp; Section</th><th>Effective From</th><th>Effective To</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          ${S.assignments.map((a) => `<tr data-id="${AA.esc(a.id)}"><td class="fw-semibold">${AA.esc(a.teacherName)} <span class="text-secondary mono small">(${AA.esc(a.teacherUid)})</span></td>
            <td>${AA.esc(a.className)} ${a.sectionName ? '\u2014 Section ' + AA.esc(a.sectionName) : '\u2014 All Sections'}</td><td>${AA.esc(a.effectiveFrom)}</td><td>${AA.esc(a.effectiveTo || 'Ongoing')}</td>
            <td>${AA.badge(a.isActive ? 'ACTIVE' : 'INACTIVE', a.isActive ? 'success' : 'secondary')}</td>
            <td><button class="btn btn-sm btn-outline-danger" data-act="del" title="Remove Assignment"><i class="bi bi-trash"></i></button></td></tr>`).join('')}</tbody></table></div>`}</div>`;
      }
      body.addEventListener('click', async (e) => {
        if (S.tab !== 'assignments') return;
        const b = e.target.closest('[data-act=del]'); if (!b) return;
        b.disabled = true;
        const res = await AA.del(`/api/assignments/${b.closest('tr').dataset.id}`);
        if (res.success) { AA.toast('Assignment removed.'); await loadMaster(); drawAssignments(); } else { b.disabled = false; AA.toast(res.error || 'Failed to remove assignment.', 'error'); }
      });
      function assignModal() {
        const active = S.staff.filter((s) => s.status === 'active');
        if (S.staff.length === 0 || S.classes.length === 0) return AA.toast('Add at least one active teacher and class first.', 'error');
        const m = AA.modal({
          title: 'Assign Teacher to Class', icon: 'person-plus',
          body: `<form id="asg-form"><div class="row g-3">
            <div class="col-12"><label class="form-label">Teacher</label><select class="form-select" name="teacherId">${active.map((t) => `<option value="${t.id}">${AA.esc(t.fullName)} (${AA.esc(t.uid)})</option>`).join('')}</select></div>
            <div class="col-md-6"><label class="form-label">Class</label><select class="form-select" name="classId">${AA.options(S.classes, S.classes[0].id)}</select></div>
            <div class="col-md-6"><label class="form-label">Section Scope</label><select class="form-select" name="sectionName"><option value="">All Sections</option>${((S.classes[0].sections) || []).map((s) => `<option value="${AA.esc(s)}">Section ${AA.esc(s)}</option>`).join('')}</select></div>
            <div class="col-md-6"><label class="form-label">Effective From *</label><input class="form-control" type="date" name="from" required value="${AA.todayIST()}"></div>
            <div class="col-md-6"><label class="form-label">Effective To (Optional)</label><input class="form-control" type="date" name="to"></div></div></form>`,
          footer: '<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" type="submit" form="asg-form">Assign</button>',
        });
        m.q('[name=classId]').onchange = (e) => { const c = classById(e.target.value); m.q('[name=sectionName]').innerHTML = '<option value="">All Sections</option>' + ((c && c.sections) || []).map((s) => `<option value="${AA.esc(s)}">Section ${AA.esc(s)}</option>`).join(''); };
        m.q('#asg-form').onsubmit = async (e) => {
          e.preventDefault(); const f = AA.formData(e.target); m.busy(true);
          const res = await AA.post('/api/assignments', { teacherId: f.teacherId, classId: f.classId, sectionName: f.sectionName, effectiveFrom: f.from, effectiveTo: f.to || null });
          m.busy(false);
          if (res.success) { AA.toast('Teacher assigned to class/section.'); m.close(); await loadMaster(); if (S.tab === 'assignments') drawAssignments(); } else m.error(res.error || 'Failed to create assignment.');
        };
      }

      /* ---------------------------------------------------------- promotion */
      async function loadCandidates() {
        if (!S.promoSource || !S.promoTarget) { S.candidates = []; S.promoRows = {}; return; }
        const res = await AA.get('/api/promotions/candidates', { sourceYearId: S.promoSource, targetYearId: S.promoTarget, classId: S.promoClass });
        if (!res.success) { S.candidates = []; return; }
        S.candidates = res.candidates || []; S.promoRows = {};
        S.candidates.forEach((c) => {
          if (!c.alreadyEnrolledInTarget) S.promoRows[c.studentId] = { selected: false, decision: 'promoted', targetClassId: c.sourceClassId, targetSectionName: c.sourceSectionName || '', targetRollNo: c.sourceRollNo, remarks: '' };
        });
      }
      const selectedPromos = () => Object.entries(S.promoRows).filter(([, v]) => v.selected).map(([studentId, v]) => ({ studentId, decision: v.decision, targetClassId: v.targetClassId, targetSectionName: v.targetSectionName, targetRollNo: v.targetRollNo, remarks: v.remarks }));

      function drawPromotion() {
        body.innerHTML = `<div class="aa-card mb-3"><div class="row g-3">
          <div class="col-md-4"><label class="form-label">Source Academic Year</label><select class="form-select form-select-sm" data-pk="promoSource">${S.years.map((y) => `<option value="${y.id}"${y.id === S.promoSource ? ' selected' : ''}>${AA.esc(y.name)} (${y.status})</option>`).join('')}</select></div>
          <div class="col-md-4"><label class="form-label">Target Academic Year</label><select class="form-select form-select-sm" data-pk="promoTarget"><option value="">Select target academic year...</option>${S.years.filter((y) => y.id !== S.promoSource && y.status !== 'closed').map((y) => `<option value="${y.id}"${y.id === S.promoTarget ? ' selected' : ''}>${AA.esc(y.name)} (${y.status})</option>`).join('')}</select></div>
          <div class="col-md-4"><label class="form-label">Filter Source Class</label><select class="form-select form-select-sm" data-pk="promoClass"><option value="all">All Classes</option>${AA.options(S.classes, S.promoClass)}</select></div></div></div>
          <div class="aa-card"><div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3"><div class="small text-secondary">Principal decides manually for each student: <strong>Promote</strong>, <strong>Repeat Same Class</strong>, <strong>Transfer</strong>, or <strong>Drop</strong>. Previous-year records remain untouched.</div>
            <div id="promo-commit"></div></div><div id="promo-table">${AA.skeleton(3)}</div></div>`;
        body.querySelectorAll('[data-pk]').forEach((sel) => {
          sel.onchange = async () => { S[sel.dataset.pk] = sel.value; if (sel.dataset.pk === 'promoSource' && S.promoTarget === S.promoSource) S.promoTarget = ''; drawPromotion(); await loadCandidates(); if (S.tab === 'promotion' && ctx.alive()) drawPromoTable(); };
        });
        loadCandidates().then(() => { if (S.tab === 'promotion' && ctx.alive()) drawPromoTable(); });
      }

      function drawPromoTable() {
        const box = body.querySelector('#promo-table'); if (!box) return;
        updateCommit();
        if (!S.promoTarget) { box.innerHTML = AA.empty('arrow-right-circle', 'Create an upcoming academic year in Classes → Academic Years, then select it as Target Year above.'); return; }
        if (S.candidates.length === 0) { box.innerHTML = AA.empty('people', 'No enrolled students found in selected source year.'); return; }
        box.innerHTML = `<div class="aa-table-wrap"><table class="table table-hover aa-table"><thead><tr><th>Select</th><th>Student</th><th>Current Class</th><th>Decision</th><th>Target Class</th><th>Target Section</th><th>Target Roll</th></tr></thead><tbody>
          ${S.candidates.map((c) => {
            if (c.alreadyEnrolledInTarget) {
              return `<tr><td>-</td><td>${AA.esc(c.studentName)}</td><td>${AA.esc(c.sourceClassName)} ${c.sourceSectionName ? `(${AA.esc(c.sourceSectionName)})` : ''} &bull; Roll ${AA.esc(c.sourceRollNo)}</td>
                <td colspan="4" class="text-secondary small">Already processed: ${c.targetEnrollment ? AA.esc(`${c.targetEnrollment.decision} -> ${c.targetEnrollment.className} (Roll ${c.targetEnrollment.rollNo})`) : AA.esc(c.sourceStatus)}</td></tr>`;
            }
            const r = S.promoRows[c.studentId]; if (!r) return '';
            const tgt = classById(r.targetClassId); const terminal = r.decision === 'transferred' || r.decision === 'dropped';
            return `<tr data-pid="${AA.esc(c.studentId)}"><td><input type="checkbox" class="form-check-input" data-f="selected"${r.selected ? ' checked' : ''}></td><td class="fw-semibold">${AA.esc(c.studentName)}</td>
              <td>${AA.esc(c.sourceClassName)} ${c.sourceSectionName ? `(${AA.esc(c.sourceSectionName)})` : ''} &bull; #${AA.esc(c.sourceRollNo)}</td>
              <td><select class="form-select form-select-sm aa-col-select" data-f="decision">${[['promoted', 'Promote'], ['repeated', 'Repeat Same Class'], ['transferred', 'Transferred / Left'], ['dropped', 'Dropped']].map(([v, l]) => `<option value="${v}"${v === r.decision ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
              <td><select class="form-select form-select-sm aa-col-select" data-f="targetClassId"${terminal || r.decision === 'repeated' ? ' disabled' : ''}>${AA.options(S.classes, r.targetClassId)}</select></td>
              <td><select class="form-select form-select-sm" style="min-width:95px" data-f="targetSectionName"${terminal || !(tgt && tgt.sections && tgt.sections.length) ? ' disabled' : ''}>${(tgt && tgt.sections && tgt.sections.length) ? tgt.sections.map((s) => `<option value="${AA.esc(s)}"${s === r.targetSectionName ? ' selected' : ''}>${AA.esc(s)}</option>`).join('') : '<option value="">Single</option>'}</select></td>
              <td><input class="form-control form-control-sm" style="min-width:76px" data-f="targetRollNo"${terminal ? ' disabled' : ''} value="${AA.esc(r.targetRollNo)}"></td></tr>`;
          }).join('')}</tbody></table></div>`;
      }

      function updateCommit() {
        const box = body.querySelector('#promo-commit'); if (!box) return;
        const n = selectedPromos().length;
        box.innerHTML = n ? `<button class="btn btn-primary btn-sm" id="commit-btn">Commit ${n} Decision(s)</button>` : '';
        const b = box.querySelector('#commit-btn');
        if (b) b.onclick = async () => {
          const ok = await AA.confirm({ title: 'Confirm Student Promotion Batch', message: `Commit ${n} enrollment decision(s)? Previous academic year attendance and class histories will remain preserved.`, confirmText: 'Execute Promotions' });
          if (!ok) return;
          b.disabled = true;
          const res = await AA.post('/api/promotions/execute', { sourceYearId: S.promoSource, targetYearId: S.promoTarget, decisions: selectedPromos(), confirmed: true });
          if (res.success) { AA.toast(res.message || 'Promotions committed successfully.'); await loadCandidates(); await loadStudents(); if (S.tab === 'promotion') drawPromoTable(); }
          else { b.disabled = false; AA.toast(res.error || 'Failed to execute promotions.', 'error'); }
        };
      }

      body.addEventListener('change', (e) => {
        if (S.tab !== 'promotion') return;
        const f = e.target.dataset.f; if (!f) return;
        const tr = e.target.closest('tr[data-pid]'); const row = S.promoRows[tr.dataset.pid]; const cand = S.candidates.find((c) => c.studentId === tr.dataset.pid);
        if (f === 'selected') row.selected = e.target.checked;
        else {
          row[f] = e.target.value; row.selected = true;
          if (f === 'decision' && row.decision === 'repeated') { row.targetClassId = cand.sourceClassId; row.targetSectionName = cand.sourceSectionName || ''; }
          if (f === 'targetClassId') { const c = classById(row.targetClassId); row.targetSectionName = (c && c.sections && c.sections[0]) || ''; }
        }
        if (['decision', 'targetClassId'].includes(f)) { const scroll = window.scrollY; drawPromoTable(); window.scrollTo({ top: scroll }); } else updateCommit();
      });
      body.addEventListener('input', (e) => {
        if (S.tab !== 'promotion' || e.target.dataset.f !== 'targetRollNo') return;
        const row = S.promoRows[e.target.closest('tr[data-pid]').dataset.pid]; row.targetRollNo = e.target.value; row.selected = true;
        const cb = e.target.closest('tr').querySelector('[data-f=selected]'); if (cb) cb.checked = true; updateCommit();
      });

      function draw() { ({ students: drawStudents, staff: drawStaff, assignments: drawAssignments, promotion: drawPromotion })[S.tab](); }
      drawHead(); draw();
    },
  };
})();
