const { JSDOM, VirtualConsole } = require('jsdom');
const BASE = 'http://127.0.0.1:5055/';
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => /fonts.googleapis/.test(e.message) || errors.push('jsdomError: ' + (e.detail && e.detail.message || e.message)));
vc.on('error', (...a) => { if (!/Failed to create chart/.test(a.join(' '))) errors.push('console.error: ' + a.join(' ')); });
vc.on('warn', (...a) => { if (!/Chart could not be drawn/.test(a.join(' '))) errors.push('warn: ' + a.join(' ')); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const ok = (c, m) => { if (c) { passed++; console.log('  PASS', m); } else { failed++; console.log('  FAIL', m); } };

(async () => {
  const dom = await JSDOM.fromURL(BASE, {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = (u, o) => fetch(new URL(u, BASE).href, o);
      w.scrollTo = () => {};
      w.HTMLCanvasElement.prototype.getContext = () => null;
    },
  });
  const w = dom.window; const d = w.document;
  async function waitFor(fn, label, t = 8000) { const s = Date.now(); while (Date.now() - s < t) { try { const v = fn(); if (v) return v; } catch (e) {} await sleep(50); } throw new Error('timeout: ' + label); }
  const text = () => d.querySelector('#aa-view') ? d.querySelector('#aa-view').textContent : '';
  async function login(id, pw) {
    await waitFor(() => d.querySelector('#login-form'), 'login form');
    d.querySelector('#login-identifier').value = id; d.querySelector('#login-password').value = pw;
    d.querySelector('#login-form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  }
  async function go(view, label, expect) {
    w.AA.navigate(view);
    await sleep(100);
    await waitFor(() => !d.querySelector('#aa-view .aa-skeleton'), label + ' loaded', 10000);
    const t = text();
    ok(!/Something went wrong/.test(t) && t.trim().length > 20, `${label} renders`);
    if (expect) ok(expect.test(t), `${label} content ${expect}`);
  }

  console.log('# 1. Login screen + principal login by EMAIL');
  await login('principal@acadaura.school', 'Admin@2026!Test');
  await waitFor(() => d.querySelector('.aa-shell'), 'shell');
  ok(!!d.querySelector('.aa-shell'), 'principal logged in with email');
  await waitFor(() => !d.querySelector('#aa-view .aa-skeleton'), 'dashboard');
  ok(/Active Students/.test(text()), 'principal dashboard visible');

  console.log('# 2. Seed data through the UI API layer');
  const A = w.AA;
  const cls = await A.post('/api/classes', { name: 'Class 5', room: '12', displayOrder: 1, sections: ['A', 'B'] });
  ok(cls.success, 'create class');
  const stf = await A.post('/api/staff', { fullName: 'Rohit Sharma', mobile: '9876543210', email: 'Rohit@School.in', designation: 'Teacher', gender: 'Male', password: 'Teach@1234' });
  ok(stf.success, 'create teacher: ' + (stf.error || stf.staff && stf.staff.uid));
  const classes = await A.get('/api/classes'); const cid = classes.classes[0].id;
  const asg = await A.post('/api/assignments', { teacherId: stf.staff.id, classId: cid, sectionName: '', effectiveFrom: '2026-01-01', effectiveTo: null });
  ok(asg.success, 'assign teacher: ' + (asg.error || ''));
  for (const [i, n] of ['Aarav Gupta', 'Diya Patel', 'Kabir Singh'].entries()) {
    const r = await A.post('/api/students', { fullName: n, rollNo: String(i + 1), gender: 'Male', guardianName: 'G', guardianMobile: '9000000000', classId: cid, sectionName: 'A', academicYearId: (await A.get('/api/academic-years')).academicYears[0].id });
    ok(r.success, 'admit ' + n + (r.error ? ' ' + r.error : ''));
  }

  console.log('# 3. Every principal screen');
  await go('dashboard', 'dashboard', /Class 5/);
  await go('attendance', 'attendance hub', /Student Attendance/);
  await waitFor(() => d.querySelector('#roster-host'), 'student roster');
  ok(/Aarav Gupta/.test(text()), 'student roster lists admitted students');
  // mark all present + save
  d.querySelector('[data-all=present]').click();
  d.querySelector('#save-stu').click();
  await waitFor(() => /saved|Saved/i.test((d.querySelector('#aa-toasts') || { textContent: '' }).textContent), 'save toast');
  ok(true, 'student attendance saved');
  d.querySelector('[data-tab=staff]').click();
  await waitFor(() => /Rohit Sharma/.test(text()), 'staff roster');
  ok(true, 'staff attendance roster shows teacher');
  d.querySelector('[data-tab=history]').click(); await waitFor(() => /Class 5|No historical/.test(text()), 'history');
  d.querySelector('[data-tab=locks]').click(); await waitFor(() => /Lock/.test(text()), 'locks');
  await go('people', 'people hub', /Aarav Gupta/);
  d.querySelector('[data-tab=staff]').click(); await waitFor(() => /Rohit Sharma/.test(text()), 'staff tab');
  d.querySelector('[data-tab=assignments]').click(); await waitFor(() => /Rohit Sharma/.test(text()), 'assignments tab');
  d.querySelector('[data-tab=promotion]').click(); await sleep(400);
  ok(!/Something went wrong/.test(text()), 'promotion tab renders');
  await go('classes', 'classes hub', /Class 5/);
  d.querySelector('[data-tab=years]').click(); await sleep(150); ok(/Academic Year/.test(text()), 'academic years tab');
  await go('reports', 'reports', /Student Attendance Summary/);
  await waitFor(() => /Aarav Gupta/.test(text()), 'report rows');
  ok(true, 'student report has rows');
  d.querySelector('[data-tab=staff]').click(); await waitFor(() => /Rohit Sharma|Staff Attendance/.test(text()), 'staff report');
  await go('settings', 'settings', /School Identity/);
  for (const t of ['calendar', 'policy', 'passwords', 'audit']) { d.querySelector(`[data-tab=${t}]`).click(); await sleep(120); ok(!/Something went wrong/.test(text()) && text().length > 40, 'settings tab ' + t); }
  // account modals
  d.querySelector('#profile-btn').click(); await waitFor(() => d.querySelector('.modal.show #profile-form'), 'profile modal');
  ok(true, 'profile modal opens');
  w.bootstrap.Modal.getInstance(d.querySelector('.modal.show')).hide(); await sleep(400);

  console.log('# 4. Logout, then login variants');
  await A.api('/api/auth/logout', { method: 'POST', body: {} }); A.setToken(null);
  w.location.reload;
  const dom2 = null;
  console.log('# 5. Teacher login by EMAIL (mixed case), then by mobile, then UID');
  for (const [label, ident] of [['email (different case)', 'rohit@school.in'], ['mobile', '9876543210'], ['uid', stf.staff.uid]]) {
    const r = await A.api('/api/auth/login', { method: 'POST', body: { identifier: ident, password: 'Teach@1234' } });
    ok(r.success && r.user.role === 'staff', 'teacher login via ' + label);
    if (r.success) { await A.api('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + r.token }, body: {} }); }
  }
  // Teacher UI
  const r = await A.api('/api/auth/login', { method: 'POST', body: { identifier: 'rohit@school.in', password: 'Teach@1234' } });
  A.setToken(r.token); A.state.user = r.user; A.state.policy.inactivityTimeoutMinutes = 15;
  A.refreshView && null;
  // re-render shell via boot
  await A.boot();
  await waitFor(() => d.querySelector('.aa-shell'), 'teacher shell');
  ok(/Teacher Portal/.test(d.body.textContent), 'teacher shell renders');
  await go('dashboard', 'teacher dashboard', /Class 5/);
  await go('attendance', 'teacher attendance', /Mark Student Attendance/);
  await waitFor(() => d.querySelector('#roster-host') || /No enrolled/.test(text()), 'teacher roster');
  ok(/Aarav Gupta/.test(text()), 'teacher sees roster');
  d.querySelector('[data-tab=classes]').click(); await waitFor(() => /Aarav Gupta/.test(text()), 'class rosters');
  d.querySelector('[data-tab=history]').click(); await sleep(300); ok(!/Something went wrong/.test(text()), 'teacher history');
  await go('my-summary', 'my summary', /Daily Attendance Register/);
  await go('my-account', 'my account', /My Profile Information/);

  console.log('\nJS errors captured:', errors.length); errors.slice(0, 15).forEach((e) => console.log('  -', e));
  console.log(`\nRESULT: ${passed} passed, ${failed} failed, ${errors.length} js errors`);
  process.exit(failed || errors.length ? 1 : 0);
})().catch((e) => { console.error('E2E CRASH', e.message, '\nerrors:', errors.slice(0, 10)); process.exit(2); });
