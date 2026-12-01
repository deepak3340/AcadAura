/* AcadAura app shell: login, router, layout, account modals, inactivity timeout. */
(function () {
  'use strict';
  const AA = window.AA;
  const $ = (s, r) => (r || document).querySelector(s);

  const NAV = {
    principal: [
      { id: 'dashboard', label: 'Dashboard', icon: 'speedometer2' },
      { id: 'attendance', label: 'Attendance', icon: 'calendar-check' },
      { id: 'people', label: 'People', icon: 'people' },
      { id: 'classes', label: 'Classes', icon: 'layers' },
      { id: 'reports', label: 'Reports', icon: 'file-earmark-spreadsheet' },
      { id: 'settings', label: 'Settings', icon: 'gear' },
    ],
    staff: [
      { id: 'dashboard', label: 'Dashboard', icon: 'speedometer2' },
      { id: 'attendance', label: 'Attendance', icon: 'calendar-check' },
      { id: 'my-summary', label: 'My Summary', icon: 'clipboard-data' },
      { id: 'my-account', label: 'My Account', icon: 'person-check' },
    ],
  };
  const TITLES = {
    principal: {
      dashboard: 'Principal Dashboard', attendance: 'Attendance Workspace', people: 'Students & Teachers',
      classes: 'Classes, Sections & Academic Years', reports: 'Reports & Excel Exports', settings: 'School Settings & Audit',
    },
    staff: {
      dashboard: 'Teacher Dashboard', attendance: 'Class Attendance & Rosters', 'my-summary': 'My Attendance Summary', 'my-account': 'My Account & Security',
    },
  };

  const roleKey = () => (AA.state.user && AA.state.user.role === 'principal' ? 'principal' : 'staff');
  let current = { id: 'dashboard', params: {} };
  let renderToken = 0;
  let cleanups = [];

  /* ------------------------------------------------------------ context */
  function applyContext(data) {
    if (data.user) AA.state.user = data.user;
    if ('activeAcademicYear' in data) AA.state.activeYear = data.activeAcademicYear || null;
    if (data.school) AA.state.school = Object.assign({}, AA.state.school, data.school);
    if (data.policy) AA.state.policy = Object.assign({}, AA.state.policy, data.policy);
    if (data.session && data.session.inactivityTimeoutMinutes) AA.state.policy.inactivityTimeoutMinutes = data.session.inactivityTimeoutMinutes;
  }
  AA.refreshContext = async function () {
    const data = await AA.api('/api/auth/me');
    if (data.success && data.user) { applyContext(data); updateChrome(); }
    return data;
  };

  /* -------------------------------------------------------------- login */
  function renderLogin(notice) {
    stopInactivity();
    AA.destroyCharts();
    document.getElementById('app').innerHTML = `
      <div class="aa-login"><div class="aa-login-card">
        <div class="d-flex align-items-center gap-3 pb-3 border-bottom">
          <div class="aa-brand-icon"><i class="bi bi-mortarboard-fill"></i></div>
          <div class="min-w-0"><h1 class="h5 fw-bold mb-0">AcadAura</h1>
            <div class="small text-secondary text-truncate">${AA.esc(AA.state.school.name || 'School Attendance Management System')}</div></div>
        </div>
        <div class="pt-3">
          <h2 class="h6 fw-bold mb-1">Sign in to your account</h2>
          <p class="small text-secondary">Authorized access for Principal and Teaching Staff only.</p>
          <div id="login-alert">${notice ? AA.alert('warning', notice) : ''}</div>
          <form id="login-form" novalidate>
            <div class="mb-3"><label class="form-label" for="login-identifier">Login ID (UID, Mobile, or Email)</label>
              <div class="input-group"><span class="input-group-text bg-white"><i class="bi bi-person-check"></i></span>
              <input id="login-identifier" class="form-control" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="Enter UID , Mobile , Email"></div></div>
            <div class="mb-2"><label class="form-label" for="login-password">Password</label>
              <div class="input-group"><span class="input-group-text bg-white"><i class="bi bi-lock"></i></span>
              <input id="login-password" class="form-control" type="password" autocomplete="current-password" placeholder="Enter your password">
              <button class="btn btn-outline-secondary" type="button" id="toggle-pw" aria-label="Show password"><i class="bi bi-eye"></i></button></div></div>
            <div class="d-flex justify-content-end mb-3">
              <button type="button" class="btn btn-link btn-sm p-0 text-decoration-none fw-semibold" id="forgot-pw-link">Forgot Password?</button>
            </div>
            <button class="btn btn-primary w-100 fw-semibold py-2" type="submit" id="login-btn">Sign In</button>
          </form>
          <div class="d-flex gap-2 mt-4 pt-3 border-top small text-secondary"><i class="bi bi-shield-check text-primary"></i>
            <span>Use Forgot Password above for Email OTP reset, or contact the Principal Administrator inside Settings.</span></div>
        </div></div></div>`;
    const form = $('#login-form');
    $('#forgot-pw-link').onclick = () => {
      if (AA.openForgotPassword) AA.openForgotPassword();
    };
    $('#toggle-pw').onclick = () => {
      const i = $('#login-password'); const show = i.type === 'password';
      i.type = show ? 'text' : 'password';
      $('#toggle-pw').innerHTML = `<i class="bi bi-eye${show ? '-slash' : ''}"></i>`;
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const box = $('#login-alert'); const btn = $('#login-btn');
      const id = $('#login-identifier').value.trim(); const pw = $('#login-password').value;
      if (!id) { box.innerHTML = AA.alert('danger', 'Please enter your UID, registered mobile number, or email.'); return; }
      if (!pw) { box.innerHTML = AA.alert('danger', 'Please enter your password.'); return; }
      btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Signing in...';
      box.innerHTML = '';
      const data = await AA.api('/api/auth/login', { method: 'POST', body: { identifier: id, password: pw } });
      if (!data.success || !data.token || !data.user) {
        btn.disabled = false; btn.textContent = 'Sign In';
        const fallback = data.timeout
          ? 'Server response timed out. Please retry.'
          : data.network
            ? 'Unable to reach the server. Check your connection and retry.'
            : 'Invalid credentials. Please check your details.';
        box.innerHTML = AA.alert('danger', data.error || fallback);
        return;
      }
      AA.setToken(data.token);
      AA.clearCache();
      applyContext(data);
      current = { id: 'dashboard', params: {} };
      renderShell();
    };
    setTimeout(() => $('#login-identifier') && $('#login-identifier').focus(), 50);
    if (AA.warmup) AA.warmup();
  }
  AA.renderLogin = renderLogin;

  AA.onSessionExpired = function (msg) {
    if (!AA.state.user) return;
    AA.setToken(null); AA.state.user = null; AA.clearCache();
    document.querySelectorAll('.modal.show').forEach((m) => { try { bootstrap.Modal.getInstance(m).hide(); } catch (e) { /* ignore */ } });
    renderLogin(msg || 'Your session has ended. Please sign in again.');
  };

  /* -------------------------------------------------------------- shell */
  function renderShell() {
    closeMobileNav();
    const u = AA.state.user;
    const nav = NAV[roleKey()];
    document.getElementById('app').innerHTML = `
      <div class="aa-shell">
        <div class="aa-scrim" id="aa-scrim" aria-hidden="true"></div>
        <aside class="aa-sidebar" id="aa-sidebar" aria-label="Main navigation">
          <div class="aa-brand justify-content-between">
            <div class="d-flex align-items-center gap-2 min-w-0">
              <div class="aa-brand-icon"><i class="bi bi-mortarboard-fill"></i></div>
              <div class="min-w-0"><div class="t1">AcadAura</div><div class="t2">${u.role === 'principal' ? 'Principal Console' : 'Teacher Portal'}</div></div>
            </div>
            <button type="button" class="btn btn-sm btn-outline-light d-lg-none border-0" id="close-nav-btn" aria-label="Close navigation"><i class="bi bi-x-lg"></i></button>
          </div>
          <nav class="aa-nav"><div class="lbl">Workspace</div>
            ${nav.map((n) => `<button type="button" data-nav="${n.id}"><i class="bi bi-${n.icon}"></i><span>${n.label}</span></button>`).join('')}</nav>
          <div class="aa-side-user"><div class="n">${AA.esc(u.fullName)}</div>
            <div class="u mb-2">${AA.esc(u.uid)} &bull; ${u.role === 'principal' ? 'Principal' : 'Teacher'}</div>
            <button class="btn btn-sm btn-outline-light w-100" id="side-logout"><i class="bi bi-box-arrow-right me-1"></i>Sign Out</button></div>
        </aside>
        <div class="aa-main">
          <header class="aa-topbar">
            <div class="d-flex align-items-center gap-2 min-w-0 flex-grow-1">
              <button class="btn btn-light d-lg-none flex-shrink-0" id="menu-btn" aria-label="Open navigation" aria-expanded="false" aria-controls="aa-sidebar"><i class="bi bi-list fs-5"></i></button>
              <div class="min-w-0"><h1 id="aa-title" class="text-truncate"></h1><div class="sub text-truncate" id="aa-school"></div></div>
            </div>
            <div class="d-flex align-items-center gap-1 gap-sm-2 flex-shrink-0">
              <span id="aa-ay"></span>
              <span class="d-none d-md-inline-flex align-items-center gap-1 small text-secondary"><i class="bi bi-calendar3"></i>${new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date())}</span>
              <button class="btn btn-light d-flex align-items-center gap-2 py-1" id="profile-btn" title="Account Profile" aria-label="Account Profile">
                <span class="aa-avatar" id="aa-avatar"></span>
                <span class="text-start d-none d-xl-block lh-sm"><span class="d-block fw-bold small" id="aa-uname"></span><span class="d-block text-secondary" style="font-size:.7rem" id="aa-urole"></span></span>
              </button>
              <button class="btn btn-outline-secondary d-none d-md-inline-flex align-items-center gap-1" id="top-logout" aria-label="Sign Out"><i class="bi bi-box-arrow-right"></i><span>Sign Out</span></button>
            </div>
          </header>
          <main class="aa-content" id="aa-view"></main>
        </div>
      </div>`;
    updateChrome();
    $('#aa-sidebar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-nav]');
      if (b) { AA.navigate(b.dataset.nav); closeMobileNav(); }
    });
    $('#menu-btn').onclick = openMobileNav;
    $('#close-nav-btn').onclick = closeMobileNav;
    $('#aa-scrim').onclick = closeMobileNav;
    $('#profile-btn').onclick = openProfile;
    $('#side-logout').onclick = confirmLogout;
    $('#top-logout').onclick = confirmLogout;
    startInactivity();
    renderView();
  }
  function openMobileNav() {
    const s = $('#aa-sidebar'), sc = $('#aa-scrim'), mb = $('#menu-btn');
    if (s) s.classList.add('open');
    if (sc) sc.classList.add('open');
    if (mb) mb.setAttribute('aria-expanded', 'true');
    document.body.classList.add('aa-drawer-open');
  }
  function closeMobileNav() {
    const s = $('#aa-sidebar'), sc = $('#aa-scrim'), mb = $('#menu-btn');
    if (s) s.classList.remove('open');
    if (sc) sc.classList.remove('open');
    if (mb) mb.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('aa-drawer-open');
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('aa-drawer-open')) {
      closeMobileNav();
    }
  });
  if (window.matchMedia) {
    const mq = window.matchMedia('(min-width: 992px)');
    const onMq = (ev) => { if (ev.matches) closeMobileNav(); };
    if (mq.addEventListener) mq.addEventListener('change', onMq);
    else if (mq.addListener) mq.addListener(onMq);
  }

  function updateChrome() {
    const u = AA.state.user; if (!u || !$('#aa-title')) return;
    $('#aa-title').textContent = (TITLES[roleKey()][current.id]) || (u.role === 'principal' ? 'AcadAura Principal Console' : 'AcadAura Teacher Portal');
    $('#aa-school').textContent = AA.state.school.name || '';
    $('#aa-avatar').textContent = AA.initial(u.fullName);
    $('#aa-uname').textContent = u.fullName;
    $('#aa-urole').textContent = `${u.role === 'principal' ? 'Principal' : 'Teacher'} \u2022 ${u.uid}`;
    $('#aa-ay').innerHTML = AA.state.activeYear ? `<span class="badge text-bg-primary bg-opacity-10 text-primary-emphasis border border-primary-subtle">AY ${AA.esc(AA.state.activeYear.name)}</span>` : '';
    document.querySelectorAll('[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === current.id));
  }

  /* ------------------------------------------------------------- router */
  AA.navigate = function (id, params) {
    current = { id, params: params || {} };
    updateChrome();
    renderView();
    window.scrollTo({ top: 0 });
  };
  AA.refreshView = function () { renderView(); };
  AA.currentView = () => current;

  async function renderView() {
    cleanups.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
    cleanups = [];
    AA.destroyCharts();
    const host = $('#aa-view'); if (!host) return;
    const view = AA.views[roleKey()][current.id] || AA.views[roleKey()].dashboard;
    const token = ++renderToken;
    host.innerHTML = AA.skeleton(5);
    const ctx = {
      el: host, params: current.params, alive: () => token === renderToken,
      onCleanup: (fn) => cleanups.push(fn),
    };
    try { await view.render(ctx); }
    catch (err) {
      console.error(err);
      if (ctx.alive()) host.innerHTML = AA.alert('danger', 'Something went wrong while loading this page: ' + (err && err.message ? err.message : err));
    }
  }

  /* -------------------------------------------------------- inactivity */
  let idleTimer = null, countdownTimer = null, lastActivity = Date.now(), warnModal = null;
  const EVENTS = ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'];
  function onActivity() {
    lastActivity = Date.now();
    if (warnModal) { warnModal.close(); warnModal = null; clearInterval(countdownTimer); }
  }
  function startInactivity() {
    stopInactivity();
    lastActivity = Date.now();
    EVENTS.forEach((e) => window.addEventListener(e, throttledActivity, { passive: true }));
    idleTimer = setInterval(() => {
      const timeout = Math.max(5, AA.state.policy.inactivityTimeoutMinutes) * 60000;
      const idle = Date.now() - lastActivity;
      if (idle >= timeout) { doLogout(); return; }
      if (idle >= timeout - 60000 && !warnModal) showWarning(Math.max(1, Math.ceil((timeout - idle) / 1000)));
    }, 15000);
  }
  let lastTick = 0;
  function throttledActivity() {
    const now = Date.now();
    if (warnModal) return; // only the modal buttons may extend the session once the warning is up
    if (now - lastTick > 1000) { lastTick = now; lastActivity = now; }
  }
  function stopInactivity() {
    EVENTS.forEach((e) => window.removeEventListener(e, throttledActivity));
    clearInterval(idleTimer); clearInterval(countdownTimer); idleTimer = countdownTimer = null; warnModal = null;
  }
  function showWarning(seconds) {
    let left = seconds;
    const pad = (n) => (n < 10 ? '0' + n : n);
    warnModal = AA.modal({
      title: 'Session Expiring Soon', icon: 'clock-history', variant: 'warning', size: 'sm', static: true, focus: false,
      body: `<p class="text-secondary small">Due to inactivity, your secure session will automatically terminate to protect school attendance records.</p>
             <div class="text-center"><div class="display-6 fw-bold mono" id="idle-count">00:${pad(left)}</div><div class="small text-secondary">Seconds remaining</div></div>`,
      footer: `<button class="btn btn-light" data-out>Log Out Now</button><button class="btn btn-primary" data-stay>Stay Logged In</button>`,
    });
    warnModal.q('[data-stay]').onclick = () => { const m = warnModal; warnModal = null; clearInterval(countdownTimer); lastActivity = Date.now(); AA.api('/api/auth/heartbeat', { method: 'POST', body: {} }); m.close(); };
    warnModal.q('[data-out]').onclick = () => { doLogout(); };
    countdownTimer = setInterval(() => {
      left -= 1;
      const el = warnModal && warnModal.q('#idle-count');
      if (el) el.textContent = '00:' + pad(Math.max(0, left));
      if (left <= 0) doLogout();
    }, 1000);
  }

  /* ------------------------------------------------------------- logout */
  async function doLogout() {
    stopInactivity();
    closeMobileNav();
    if (AA.getToken()) { try { await AA.api('/api/auth/logout', { method: 'POST', body: {} }); } catch (e) { /* ignore */ } }
    document.querySelectorAll('.modal.show').forEach((m) => { try { bootstrap.Modal.getInstance(m).hide(); } catch (e) { /* ignore */ } });
    AA.setToken(null); AA.state.user = null; AA.state.activeYear = null; AA.clearCache();
    renderLogin();
  }
  AA.logout = doLogout;
  async function confirmLogout() {
    const u = AA.state.user;
    const ok = await AA.confirm({
      title: 'Sign out of AcadAura?', icon: 'box-arrow-right', confirmText: 'Sign Out', html: true,
      message: `Signed in as <strong>${AA.esc(u.fullName)}</strong> (${u.role === 'principal' ? 'Principal Administrator' : 'Faculty Member'}).`,
    });
    if (ok) doLogout();
  }

  /* ------------------------------------------------------ account modals */
  function openProfile() {
    const u = AA.state.user; const s = AA.state.school; const isP = u.role === 'principal';
    const m = AA.modal({
      title: isP ? 'Principal & School Profile' : 'Teacher Profile', subtitle: `UID: ${u.uid} \u2022 ${isP ? 'PRINCIPAL' : 'TEACHER'}`, icon: 'person-circle', size: 'lg',
      body: `<div class="d-flex flex-wrap gap-2 mb-3">
          <button type="button" class="btn btn-outline-secondary btn-sm" data-pw><i class="bi bi-key me-1"></i>Change Password</button>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-sessions><i class="bi bi-display me-1"></i>Active Sessions</button></div>
        <form id="profile-form"><div class="row g-3">
          <div class="col-12"><label class="form-label">Full Name</label><input class="form-control" name="fullName" value="${AA.esc(u.fullName)}" required></div>
          <div class="col-md-6"><label class="form-label">Mobile Number</label><input class="form-control" type="tel" name="mobile" value="${AA.esc(u.mobile)}" required></div>
          <div class="col-md-6"><label class="form-label">Email Address</label><input class="form-control" type="email" name="email" value="${AA.esc(u.email)}" required></div>
          ${isP ? `<div class="col-12"><hr class="my-1"><h6 class="fw-bold small mb-0"><i class="bi bi-building me-1"></i>School Information</h6></div>
            <div class="col-12"><label class="form-label">School Name</label><input class="form-control" name="schoolName" value="${AA.esc(s.name)}" required></div>
            <div class="col-md-6"><label class="form-label">School Code</label><input class="form-control" name="schoolCode" value="${AA.esc(s.code)}" required></div>
            <div class="col-md-6"><label class="form-label">Office Phone</label><input class="form-control" name="schoolPhone" value="${AA.esc(s.phone)}"></div>
            <div class="col-12"><label class="form-label">Address</label><input class="form-control" name="schoolAddress" value="${AA.esc(s.address)}"></div>` : ''}
        </div></form>`,
      footer: `<button class="btn btn-light" data-bs-dismiss="modal">Close</button><button class="btn btn-primary" form="profile-form" type="submit">Save Profile</button>`,
    });
    m.q('[data-pw]').onclick = () => { m.close(); setTimeout(openChangePassword, 250); };
    m.q('[data-sessions]').onclick = () => { m.close(); setTimeout(openSessions, 250); };
    m.q('#profile-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = AA.formData(e.target); m.busy(true); m.error('');
      if (isP) {
        const sRes = await AA.put('/api/settings/school', { name: f.schoolName, code: f.schoolCode, address: f.schoolAddress, phone: f.schoolPhone });
        if (!sRes.success) { m.busy(false); return m.error(sRes.error || 'Failed to update school details.'); }
      }
      const res = await AA.put('/api/auth/profile', { fullName: f.fullName, mobile: f.mobile, email: f.email });
      m.busy(false);
      if (!res.success) return m.error(res.error || 'Failed to update profile.');
      await AA.refreshContext();
      AA.toast('Profile updated successfully.');
      m.close();
    };
  }
  AA.openProfile = openProfile;

  function openChangePassword() {
    const m = AA.modal({
      title: 'Change Password', subtitle: 'Min 8 characters with letters and numbers', icon: 'key', size: 'sm',
      body: `<form id="pw-form"><div class="mb-3"><label class="form-label">Current Password</label><input class="form-control" type="password" name="cur" autocomplete="current-password" required></div>
        <div class="mb-3"><label class="form-label">New Password</label><input class="form-control" type="password" name="n1" autocomplete="new-password" placeholder="Minimum 8 chars (letter + number)" required></div>
        <div class="mb-2"><label class="form-label">Confirm New Password</label><input class="form-control" type="password" name="n2" autocomplete="new-password" required></div>
        <button type="button" class="btn btn-link btn-sm p-0" data-show><i class="bi bi-eye me-1"></i>Show Passwords</button></form>`,
      footer: `<button class="btn btn-light" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" form="pw-form" type="submit">Update Password</button>`,
    });
    m.q('[data-show]').onclick = (e) => {
      const inputs = m.qa('#pw-form input'); const show = inputs[0].type === 'password';
      inputs.forEach((i) => { i.type = show ? 'text' : 'password'; });
      e.currentTarget.innerHTML = `<i class="bi bi-eye${show ? '-slash' : ''} me-1"></i>${show ? 'Hide' : 'Show'} Passwords`;
    };
    m.q('#pw-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = AA.formData(e.target); m.error('');
      const weak = AA.validatePassword(f.n1);
      if (weak) return m.error(weak);
      if (f.n1 !== f.n2) return m.error('New password and confirmation do not match.');
      m.busy(true);
      const res = await AA.post('/api/auth/change-password', { currentPassword: f.cur, newPassword: f.n1, confirmPassword: f.n2 });
      m.busy(false);
      if (!res.success) return m.error(res.error || 'Failed to update password.');
      AA.toast('Password updated successfully.');
      m.close();
    };
  }
  AA.openChangePassword = openChangePassword;

  async function openSessions() {
    const m = AA.modal({
      title: 'Active Sessions', subtitle: 'Devices currently signed in to your account', icon: 'shield-check',
      body: AA.spinner('Checking active sessions...'),
      footer: `<button class="btn btn-light" data-bs-dismiss="modal">Close</button><button class="btn btn-outline-danger" data-all disabled><i class="bi bi-box-arrow-right me-1"></i>Sign Out All Devices</button>`,
    });
    const res = await AA.get('/api/auth/sessions');
    const list = res.success ? res.sessions || [] : [];
    m.body(list.length === 0 ? '<div class="text-center text-secondary py-3">Current device active.</div>' :
      list.map((s) => `<div class="d-flex align-items-center gap-3 border rounded-3 p-2 mb-2">
        <div class="aa-avatar"><i class="bi bi-${s.deviceType === 'Mobile' ? 'phone' : 'display'}"></i></div>
        <div class="flex-grow-1"><div class="fw-bold small">${AA.esc(s.browser)} (${AA.esc(s.deviceType)}) ${s.isCurrent ? '<span class="badge text-bg-success ms-1">Current</span>' : ''}</div>
        <div class="text-secondary" style="font-size:.74rem">Last activity: ${AA.fmtTime(s.lastActivityAt)}</div></div></div>`).join(''));
    const btn = m.q('[data-all]');
    btn.disabled = list.length <= 1;
    btn.onclick = async () => {
      btn.disabled = true;
      await AA.post('/api/auth/logout-all', {});
      m.close(); stopInactivity();
      AA.setToken(null); AA.state.user = null; renderLogin();
    };
  }
  AA.openSessions = openSessions;

  /* --------------------------------------------------------------- boot */
  AA.boot = async function () {
    if (!AA.getToken()) { renderLogin(); return; }
    document.getElementById('app').innerHTML = '<div class="aa-login"><div class="text-center"><div class="spinner-border text-primary mb-3"></div><div class="text-secondary small">Loading AcadAura...</div></div></div>';
    const data = await AA.api('/api/auth/me');
    if (data.success && data.user) { applyContext(data); renderShell(); }
    else { AA.setToken(null); renderLogin(); }
  };
  document.querySelectorAll('link[data-async-css]').forEach((l) => { l.media = 'all'; });
  document.addEventListener('DOMContentLoaded', AA.boot);
})();
