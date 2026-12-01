/* AcadAura Forgot Password via Email OTP (4-screen recovery flow). */
(function () {
  'use strict';
  const AA = window.AA;
  const $ = (s, r) => (r || document).querySelector(s);

  let resendTimer = null;

  function clearResendTimer() {
    if (resendTimer) {
      clearInterval(resendTimer);
      resendTimer = null;
    }
  }

  function stepBanner(step) {
    const steps = [
      { key: 'request', num: '1', label: 'Email' },
      { key: 'verify', num: '2', label: 'Verify OTP' },
      { key: 'reset', num: '3', label: 'New Password' },
    ];
    if (step === 'success') return '';
    const idx = steps.findIndex((s) => s.key === step);
    return `<div class="aa-step-bar mb-3" aria-label="Password recovery progress">
      ${steps.map((s, i) => `
        <div class="aa-step-item${i === idx ? ' active' : i < idx ? ' done' : ''}">
          <span class="aa-step-num">${i < idx ? '<i class="bi bi-check-lg"></i>' : s.num}</span>
          <span class="aa-step-lbl">${AA.esc(s.label)}</span>
        </div>`).join('')}
    </div>`;
  }

  function renderFrame(step, bodyHtml) {
    const schoolName = AA.state.school.name || 'School Attendance Management System';
    document.getElementById('app').innerHTML = `
      <div class="aa-login">
        <div class="aa-login-card p-0 overflow-hidden">
          <div class="aa-login-navy-banner">
            <div class="d-flex align-items-center gap-3">
              <div class="aa-brand-icon"><i class="bi bi-shield-lock-fill"></i></div>
              <div class="min-w-0">
                <h1 class="h5 fw-bold text-white mb-0">AcadAura</h1>
                <div class="small text-white-50 text-truncate">${AA.esc(schoolName)} &bull; Account Recovery</div>
              </div>
            </div>
          </div>
          <div class="p-3 p-sm-4">
            ${stepBanner(step)}
            ${bodyHtml}
          </div>
        </div>
      </div>`;
  }

  function backToLogin(notice) {
    clearResendTimer();
    if (AA.renderLogin) AA.renderLogin(notice);
  }

  AA.openForgotPassword = function (initialEmail) {
    clearResendTimer();
    const state = {
      step: 'request',
      email: typeof initialEmail === 'string' ? initialEmail.trim().toLowerCase() : '',
      resetToken: '',
      cooldown: 60,
      expiryMinutes: 5,
      alertType: '',
      alertMsg: '',
    };

    function setAlert(type, msg) {
      state.alertType = type || '';
      state.alertMsg = msg || '';
      const box = $('#fp-alert');
      if (box) box.innerHTML = msg ? AA.alert(type, msg) : '';
    }

    function startCountdown(seconds) {
      clearResendTimer();
      state.cooldown = Math.max(0, Number(seconds) || 0);
      const syncUi = () => {
        const btn = $('#fp-resend-btn');
        const label = $('#fp-countdown');
        if (!btn) { clearResendTimer(); return; }
        if (state.cooldown > 0) {
          btn.disabled = true;
          if (label) label.textContent = `Resend available in ${state.cooldown}s`;
          btn.innerHTML = `<i class="bi bi-arrow-clockwise me-1"></i>Resend OTP (${state.cooldown}s)`;
        } else {
          btn.disabled = false;
          if (label) label.textContent = 'Didn\'t receive the code?';
          btn.innerHTML = '<i class="bi bi-arrow-clockwise me-1"></i>Resend OTP';
          clearResendTimer();
        }
      };
      syncUi();
      if (state.cooldown > 0) {
        resendTimer = setInterval(() => {
          state.cooldown -= 1;
          syncUi();
        }, 1000);
      }
    }

    function renderRequest() {
      state.step = 'request';
      clearResendTimer();
      renderFrame('request', `
        <h2 class="h6 fw-bold mb-1">Forgot your password?</h2>
        <p class="small text-secondary mb-3">Enter your registered school email address. We will send a secure 6-digit OTP to verify your identity.</p>
        <div id="fp-alert">${state.alertMsg ? AA.alert(state.alertType, state.alertMsg) : ''}</div>
        <form id="fp-request-form" novalidate>
          <div class="mb-3">
            <label class="form-label" for="fp-email">Registered Email Address</label>
            <div class="input-group">
              <span class="input-group-text bg-white"><i class="bi bi-envelope"></i></span>
              <input id="fp-email" class="form-control" type="email" autocomplete="email" autocapitalize="none" spellcheck="false"
                placeholder="name@school.edu" value="${AA.esc(state.email)}" required>
            </div>
          </div>
          <button class="btn btn-primary w-100 fw-semibold py-2" type="submit" id="fp-send-btn">Send OTP</button>
        </form>
        <div class="text-center mt-3 pt-3 border-top">
          <button type="button" class="btn btn-link btn-sm text-decoration-none fw-semibold" id="fp-back-login">
            <i class="bi bi-arrow-left me-1"></i>Back to Login
          </button>
        </div>
      `);

      $('#fp-back-login').onclick = () => backToLogin();
      $('#fp-request-form').onsubmit = async (e) => {
        e.preventDefault();
        const email = ($('#fp-email').value || '').trim().toLowerCase();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          return setAlert('danger', 'Please enter a valid registered email address.');
        }
        const btn = $('#fp-send-btn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Sending OTP...';
        setAlert('', '');

        const res = await AA.post('/api/auth/forgot-password/request-otp', { email });
        if (!res.success) {
          btn.disabled = false;
          btn.textContent = 'Send OTP';
          return setAlert('danger', res.error || 'Unable to send OTP right now. Please try again.');
        }

        state.email = email;
        state.expiryMinutes = res.expiresInMinutes || 5;
        state.alertType = 'info';
        state.alertMsg = res.message || 'If an active account is registered with that email address, a 6-digit verification code has been sent.';
        renderVerify(res.resendCooldownSeconds || 60);
      };
      setTimeout(() => $('#fp-email') && $('#fp-email').focus(), 40);
    }

    function renderVerify(initialCooldown) {
      state.step = 'verify';
      renderFrame('verify', `
        <h2 class="h6 fw-bold mb-1">Enter verification code</h2>
        <p class="small text-secondary mb-3">
          Enter the 6-digit OTP sent to <strong class="text-dark">${AA.esc(state.email)}</strong>.
          The code expires in ${AA.esc(state.expiryMinutes)} minutes.
        </p>
        <div id="fp-alert">${state.alertMsg ? AA.alert(state.alertType, state.alertMsg) : ''}</div>
        <form id="fp-verify-form" novalidate>
          <div class="mb-3">
            <label class="form-label" for="fp-otp">6-Digit OTP</label>
            <input id="fp-otp" class="form-control mono aa-otp-input" type="text" inputmode="numeric"
              pattern="\\d{6}" maxlength="6" autocomplete="one-time-code" placeholder="000000" required>
          </div>
          <button class="btn btn-primary w-100 fw-semibold py-2" type="submit" id="fp-verify-btn">Verify OTP</button>
        </form>
        <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mt-3 pt-3 border-top">
          <span class="small text-secondary" id="fp-countdown"></span>
          <button type="button" class="btn btn-outline-primary btn-sm fw-semibold" id="fp-resend-btn">
            <i class="bi bi-arrow-clockwise me-1"></i>Resend OTP
          </button>
        </div>
        <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mt-3 small">
          <button type="button" class="btn btn-link btn-sm p-0 text-decoration-none" id="fp-change-email">Use a different email</button>
          <button type="button" class="btn btn-link btn-sm p-0 text-decoration-none fw-semibold" id="fp-back-login">Back to Login</button>
        </div>
      `);

      const otpInput = $('#fp-otp');
      otpInput.addEventListener('input', () => {
        otpInput.value = otpInput.value.replace(/\D/g, '').slice(0, 6);
      });

      $('#fp-back-login').onclick = () => backToLogin();
      $('#fp-change-email').onclick = () => {
        state.alertMsg = '';
        renderRequest();
      };

      $('#fp-resend-btn').onclick = async () => {
        const btn = $('#fp-resend-btn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Sending...';
        const res = await AA.post('/api/auth/forgot-password/resend-otp', { email: state.email });
        if (!res.success) {
          setAlert('danger', res.error || 'Could not resend OTP.');
          startCountdown(res.retryAfterSeconds || 0);
          return;
        }
        otpInput.value = '';
        setAlert('success', 'A new 6-digit verification code has been dispatched if the email is registered.');
        startCountdown(res.resendCooldownSeconds || 60);
      };

      $('#fp-verify-form').onsubmit = async (e) => {
        e.preventDefault();
        const otp = (otpInput.value || '').replace(/\D/g, '');
        if (!/^\d{6}$/.test(otp)) {
          return setAlert('danger', 'Please enter the exact 6-digit numeric OTP.');
        }
        const btn = $('#fp-verify-btn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Verifying...';
        setAlert('', '');

        const res = await AA.post('/api/auth/forgot-password/verify-otp', { email: state.email, otp });
        if (!res.success || !res.resetToken) {
          btn.disabled = false;
          btn.textContent = 'Verify OTP';
          return setAlert('danger', res.error || 'Invalid or expired OTP.');
        }

        clearResendTimer();
        state.resetToken = res.resetToken;
        state.alertMsg = '';
        renderReset();
      };

      startCountdown(initialCooldown);
      setTimeout(() => otpInput && otpInput.focus(), 40);
    }

    function renderReset() {
      state.step = 'reset';
      clearResendTimer();
      renderFrame('reset', `
        <h2 class="h6 fw-bold mb-1">Create a new password</h2>
        <p class="small text-secondary mb-3">
          OTP verified for <strong class="text-dark">${AA.esc(state.email)}</strong>. Choose a strong new password for your AcadAura account.
        </p>
        <div id="fp-alert">${state.alertMsg ? AA.alert(state.alertType, state.alertMsg) : ''}</div>
        <form id="fp-reset-form" novalidate>
          <div class="mb-3">
            <label class="form-label" for="fp-new-pw">New Password</label>
            <input id="fp-new-pw" class="form-control" type="password" autocomplete="new-password"
              placeholder="Minimum 8 characters (letter + number)" required>
          </div>
          <div class="mb-2">
            <label class="form-label" for="fp-confirm-pw">Confirm Password</label>
            <input id="fp-confirm-pw" class="form-control" type="password" autocomplete="new-password"
              placeholder="Re-enter your new password" required>
          </div>
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
            <span class="small text-secondary">Min 8 chars with at least 1 letter and 1 number</span>
            <button type="button" class="btn btn-link btn-sm p-0 text-decoration-none" id="fp-toggle-pw">
              <i class="bi bi-eye me-1"></i>Show Passwords
            </button>
          </div>
          <button class="btn btn-primary w-100 fw-semibold py-2" type="submit" id="fp-reset-btn">Reset Password</button>
        </form>
        <div class="text-center mt-3 pt-3 border-top">
          <button type="button" class="btn btn-link btn-sm text-decoration-none fw-semibold" id="fp-back-login">
            <i class="bi bi-arrow-left me-1"></i>Back to Login
          </button>
        </div>
      `);

      $('#fp-toggle-pw').onclick = (e) => {
        const p1 = $('#fp-new-pw');
        const p2 = $('#fp-confirm-pw');
        const show = p1.type === 'password';
        p1.type = show ? 'text' : 'password';
        p2.type = show ? 'text' : 'password';
        e.currentTarget.innerHTML = `<i class="bi bi-eye${show ? '-slash' : ''} me-1"></i>${show ? 'Hide' : 'Show'} Passwords`;
      };

      $('#fp-back-login').onclick = () => backToLogin();

      $('#fp-reset-form').onsubmit = async (e) => {
        e.preventDefault();
        const newPassword = $('#fp-new-pw').value;
        const confirmPassword = $('#fp-confirm-pw').value;

        const weak = AA.validatePassword(newPassword);
        if (weak) return setAlert('danger', weak);
        if (newPassword !== confirmPassword) {
          return setAlert('danger', 'New password and confirmation do not match.');
        }

        const btn = $('#fp-reset-btn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Updating Password...';
        setAlert('', '');

        const res = await AA.post('/api/auth/forgot-password/reset-password', {
          email: state.email,
          resetToken: state.resetToken,
          newPassword,
          confirmPassword,
        });

        if (!res.success) {
          btn.disabled = false;
          btn.textContent = 'Reset Password';
          return setAlert('danger', res.error || 'Failed to update password.');
        }

        state.resetToken = '';
        renderSuccess();
      };

      setTimeout(() => $('#fp-new-pw') && $('#fp-new-pw').focus(), 40);
    }

    function renderSuccess() {
      state.step = 'success';
      clearResendTimer();
      renderFrame('success', `
        <div class="text-center py-2">
          <div class="aa-success-badge mx-auto mb-3"><i class="bi bi-check-circle-fill"></i></div>
          <h2 class="h5 fw-bold mb-2">Password Updated Successfully</h2>
          <p class="small text-secondary mb-4">
            Your AcadAura password has been reset. All previous active sessions have been signed out for your security.
          </p>
          <button type="button" class="btn btn-primary w-100 fw-semibold py-2" id="fp-return-login">
            Return to Login
          </button>
        </div>
      `);
      $('#fp-return-login').onclick = () => backToLogin();
    }

    renderRequest();
  };
})();
