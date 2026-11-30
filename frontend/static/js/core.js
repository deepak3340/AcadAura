
/* AcadAura core helpers - vanilla JS, no build step. Everything is exposed on window.AA */
(function () {
  'use strict';

  const AA = (window.AA = {
    views: { principal: {}, staff: {} },
    state: {
      user: null,
      activeYear: null,
      school: {
        name: 'AcadAura School',
        code: 'ACADAURA',
        tagline: 'Structured Attendance Workspace for Schools',
        address: '',
        phone: '',
        email: '',
        principalName: 'Principal',
        establishedYear: '2024',
        logoUrl: '',
      },
      policy: {
        paidLeaveWeight: 1,
        unpaidLeaveWeight: 0,
        halfDayPresentWeight: 0.5,
        halfDayPaidLeaveWeight: 1,
        halfDayUnpaidLeaveWeight: 0.5,
        allowTeacherEditSameDay: true,
        inactivityTimeoutMinutes: 15,
        maxSessionLifetimeHours: 8,
      },
    },
  });

  AA.MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  AA.WEEKDAYS = [
    'Monday', 'Tuesday', 'Wednesday', 'Thursday',
    'Friday', 'Saturday', 'Sunday'
  ];

  /* ------------------------------------------------------------------ utils */

  AA.esc = function (v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[c])
    );
  };

  AA.qs = function (params) {
    const p = new URLSearchParams();

    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        p.append(k, v);
      }
    });

    const s = p.toString();
    return s ? '?' + s : '';
  };

  AA.todayIST = function () {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  };

  AA.fmtDate = function (iso) {
    if (!iso) return '-';

    const d = new Date(String(iso).slice(0, 10) + 'T00:00:00');

    return isNaN(d)
      ? '-'
      : d.toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });
  };

  AA.fmtDateTime = function (iso) {
    if (!iso) return '-';

    const d = new Date(iso);

    return isNaN(d)
      ? '-'
      : d.toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Kolkata',
        });
  };

  AA.fmtTime = function (iso) {
    const d = new Date(iso);

    return isNaN(d)
      ? '-'
      : d.toLocaleTimeString('en-IN', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Kolkata',
        });
  };

  AA.initial = (name) =>
    String(name || '?').trim().charAt(0).toUpperCase();

  AA.debounce = function (fn, ms) {
    let t;

    return function (...a) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, a), ms || 250);
    };
  };

  AA.validatePassword = function (pw) {
    if (!pw || pw.trim().length === 0) {
      return 'Password is required.';
    }

    if (pw.length < 8) {
      return 'Password must be at least 8 characters long.';
    }

    if (!/[A-Za-z]/.test(pw)) {
      return 'Password must include at least one letter.';
    }

    if (!/[0-9]/.test(pw)) {
      return 'Password must include at least one number.';
    }

    return null;
  };

  AA.pct = (n) =>
    Number.isFinite(+n)
      ? (+n).toFixed(1).replace(/\.0$/, '') + '%'
      : '0%';

  AA.monthKey = function (y, m) {
    return `${y}-${String(m).padStart(2, '0')}`;
  };

  AA.yearsAround = function () {
    const y = new Date().getFullYear();
    return [y - 2, y - 1, y, y + 1];
  };

  /* -------------------------------------------------------------------- api */

  // Production API is hosted separately from this static Vercel frontend.
  // Keep every API call (including file downloads) routed through this base URL.
  const API_BASE_URL = 'https://forgettest.onrender.com';

  function resolveApiUrl(url) {
    const value = String(url || '');
    if (/^https?:\/\//i.test(value)) return value;
    return API_BASE_URL + (value.startsWith('/') ? value : '/' + value);
  }

  const TOKEN_KEY = 'acadaura_auth_token';

  AA.getToken = function () {
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch (e) {
      return null;
    }
  };

  AA.setToken = function (t) {
    try {
      if (t) {
        sessionStorage.setItem(TOKEN_KEY, t);
      } else {
        sessionStorage.removeItem(TOKEN_KEY);
      }
    } catch (e) {
      /* ignore storage errors */
    }
  };

  const cache = new Map();

  AA.clearCache = function () {
    cache.clear();
  };

  /* Central API request handler */
  async function request(url, options) {
    options = options || {};
    url = resolveApiUrl(url);

    const token = AA.getToken();
    const headers = Object.assign({}, options.headers || {});

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    if (token) {
      headers.Authorization = 'Bearer ' + token;
    }

    const controller = new AbortController();
    const timeoutMs = 20000;

    const timeoutId = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    let res;

    try {
      res = await fetch(url, {
        method: options.method || 'GET',
        headers: headers,
        body: options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
        credentials: 'same-origin',
        signal: controller.signal,
      });
    } catch (e) {
      if (e && e.name === 'AbortError') {
        return {
          success: false,
          error: 'Server response timed out. Please retry.',
          network: true,
          timeout: true,
        };
      }

      return {
        success: false,
        error: 'Unable to reach the server. Check your connection and retry.',
        network: true,
      };
    } finally {
      clearTimeout(timeoutId);
    }

    const type = res.headers.get('content-type') || '';
    let data;

    if (type.includes('application/json')) {
      try {
        data = await res.json();
      } catch (e) {
        return {
          success: false,
          error: 'Invalid response received from server.',
          status: res.status,
        };
      }
    } else {
      if (res.ok) {
        return { success: true };
      }

      return {
        success: false,
        error: 'Request failed with status ' + res.status,
        status: res.status,
      };
    }

    if (!res.ok && data.success !== false) {
      data = Object.assign({}, data, {
        success: false,
        error: data.error || 'HTTP ' + res.status,
      });
    }

    if (
      res.status === 401 &&
      token &&
      /session|unauthori/i.test(data.error || '') &&
      new URL(url).pathname !== '/api/auth/login'
    ) {
      if (AA.onSessionExpired) {
        AA.onSessionExpired(data.error);
      }
    }

    return data;
  }

  AA.api = request;

  AA.get = async function (url, params, opts) {
    const full = url + AA.qs(params);
    const ttl = opts && opts.ttl;

    if (ttl) {
      const hit = cache.get(full);

      if (hit && hit.exp > Date.now()) {
        return hit.data;
      }
    }

    const data = await request(full);

    if (ttl && data && data.success) {
      cache.set(full, {
        data: data,
        exp: Date.now() + ttl,
      });
    }

    return data;
  };

  async function write(method, url, body) {
    const data = await request(url, {
      method: method,
      body: body === undefined ? {} : body,
    });

    if (data && data.success) {
      cache.clear();
    }

    return data;
  }

  AA.post = (u, b) => write('POST', u, b);
  AA.put = (u, b) => write('PUT', u, b);
  AA.del = (u, b) => write('DELETE', u, b);

  /* Excel / file download */
  AA.download = async function (url, params, fallbackName) {
    try {
      const token = AA.getToken();

      const res = await fetch(resolveApiUrl(url) + AA.qs(params), {
        headers: token
          ? { Authorization: 'Bearer ' + token }
          : {},
      });

      if (!res.ok) {
        const type = res.headers.get('content-type') || '';

        if (type.includes('application/json')) {
          const e = await res.json();

          return {
            success: false,
            error: e.error || 'Failed to export Excel register.',
          };
        }

        return {
          success: false,
          error: 'Export failed with status ' + res.status,
        };
      }

      const blob = await res.blob();

      const m = (res.headers.get('content-disposition') || '')
        .match(/filename="?([^";]+)"?/i);

      const filename =
        (m && m[1]) || fallbackName || 'AcadAura.xlsx';

      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');

      a.href = href;
      a.download = filename;

      document.body.appendChild(a);
      a.click();
      a.remove();

      setTimeout(() => URL.revokeObjectURL(href), 1500);

      return {
        success: true,
        filename: filename,
      };
    } catch (e) {
      return {
        success: false,
        error: (e && e.message) || 'Failed to download Excel file.',
      };
    }
  };

  /* --------------------------------------------------------------------- ui */

  AA.icon = (name, extra) =>
    `<i class="bi bi-${name}${extra ? ' ' + extra : ''}"></i>`;

  AA.alert = function (type, msg, icon) {
    if (!msg) return '';

    const ic = icon || (
      type === 'success'
        ? 'check-circle-fill'
        : type === 'danger'
          ? 'exclamation-circle-fill'
          : type === 'warning'
            ? 'exclamation-triangle-fill'
            : 'info-circle-fill'
    );

    return `<div class="alert alert-${type} d-flex align-items-start gap-2 py-2 px-3 small mb-3" role="alert"><i class="bi bi-${ic} mt-1"></i><div>${AA.esc(msg)}</div></div>`;
  };

  AA.spinner = (text) =>
    `<div class="aa-loading"><div class="spinner-border spinner-border-sm text-primary" role="status"></div><span>${AA.esc(text || 'Loading...')}</span></div>`;

  AA.skeleton = function (rows) {
    let h = '<div class="aa-skeleton-wrap">';

    for (let i = 0; i < (rows || 4); i++) {
      h += '<div class="aa-skeleton"></div>';
    }

    return h + '</div>';
  };

  AA.empty = (icon, title, text) =>
    `<div class="aa-empty"><i class="bi bi-${icon || 'inbox'}"></i><h6>${AA.esc(title || 'Nothing here yet')}</h6>${text ? `<p>${AA.esc(text)}</p>` : ''}</div>`;

  AA.badge = (text, variant) =>
    `<span class="badge aa-badge bg-${variant || 'secondary'}-subtle text-${variant || 'secondary'}-emphasis">${AA.esc(text)}</span>`;

  AA.statusVariant = function (s) {
    return ({
      active: 'success',
      present: 'success',
      upcoming: 'info',
      inactive: 'warning',
      archived: 'secondary',
      closed: 'secondary',
      absent: 'danger',
      dropped: 'danger',
      leave: 'warning',
      transferred: 'info',
      repeated: 'warning',
      completed: 'secondary',
    }[s]) || 'secondary';
  };

  AA.stat = (label, value, icon, variant, sub) =>
    `<div class="col-6 col-lg-3"><div class="aa-card aa-stat h-100"><div class="aa-stat-icon text-bg-${variant || 'primary'}"><i class="bi bi-${icon}"></i></div><div><div class="aa-stat-value">${AA.esc(value)}</div><div class="aa-stat-label">${AA.esc(label)}</div>${sub ? `<div class="aa-stat-sub">${AA.esc(sub)}</div>` : ''}</div></div></div>`;

  AA.tabs = function (items, active, attr) {
    attr = attr || 'data-tab';

    return `<ul class="nav aa-tabs mb-3">${items.map((t) =>
      `<li class="nav-item"><button type="button" class="nav-link${t.id === active ? ' active' : ''}" ${attr}="${t.id}">${t.icon ? `<i class="bi bi-${t.icon} me-1"></i>` : ''}${AA.esc(t.label)}</button></li>`
    ).join('')}</ul>`;
  };

  AA.toast = function (message, type) {
    type = type || 'success';

    let root = document.getElementById('aa-toasts');

    if (!root) {
      root = document.createElement('div');
      root.id = 'aa-toasts';
      root.className = 'toast-container position-fixed top-0 end-0 p-3';
      root.style.zIndex = 2000;
      document.body.appendChild(root);
    }

    const el = document.createElement('div');

    el.className =
      `toast align-items-center text-bg-${type === 'error' ? 'danger' : type} border-0`;

    el.setAttribute('role', 'alert');

    el.innerHTML =
      `<div class="d-flex"><div class="toast-body">${AA.esc(message)}</div><button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button></div>`;

    root.appendChild(el);

    const t = new bootstrap.Toast(el, { delay: 3500 });

    el.addEventListener('hidden.bs.toast', () => el.remove());

    t.show();
  };

  /* Dynamic Bootstrap modal */
  AA.modal = function (opts) {
    opts = opts || {};

    const root =
      document.getElementById('aa-modals') || document.body;

    const el = document.createElement('div');

    el.className = 'modal fade';
    el.tabIndex = -1;

    el.innerHTML = `<div class="modal-dialog modal-dialog-centered modal-dialog-scrollable ${opts.size ? 'modal-' + opts.size : ''}">
      <div class="modal-content aa-modal">
        <div class="modal-header">
          ${opts.icon ? `<div class="aa-modal-icon text-bg-${opts.variant || 'primary'}"><i class="bi bi-${opts.icon}"></i></div>` : ''}
          <div class="flex-grow-1 min-w-0">
            <h5 class="modal-title">${AA.esc(opts.title || '')}</h5>
            ${opts.subtitle ? `<div class="small text-secondary">${AA.esc(opts.subtitle)}</div>` : ''}
          </div>
          <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
        </div>
        <div class="modal-body">${opts.body || ''}</div>
        ${opts.footer !== undefined ? `<div class="modal-footer">${opts.footer}</div>` : ''}
      </div>
    </div>`;

    root.appendChild(el);

    const underneath = Array.from(
      document.querySelectorAll('.modal.show')
    )
      .map((o) => bootstrap.Modal.getInstance(o))
      .filter(Boolean);

    underneath.forEach((inst) => {
      if (inst._focustrap && inst._focustrap.deactivate) {
        inst._focustrap.deactivate();
      }
    });

    const depth = Math.min(underneath.length, 2);

    if (depth > 0) {
      el.classList.add(`aa-modal-depth-${depth}`);
    }

    const bs = new bootstrap.Modal(el, {
      backdrop: opts.static ? 'static' : true,
      keyboard: !opts.static,
    });

    const api = {
      el,
      bs,

      close: () => bs.hide(),

      q: (s) => el.querySelector(s),

      qa: (s) => Array.from(el.querySelectorAll(s)),

      body: (h) => {
        el.querySelector('.modal-body').innerHTML = h;
      },

      footer: (h) => {
        const f = el.querySelector('.modal-footer');
        if (f) f.innerHTML = h;
      },

      error: (msg) => {
        let box = el.querySelector('[data-modal-error]');

        if (!box) {
          box = document.createElement('div');
          box.setAttribute('data-modal-error', '');
          el.querySelector('.modal-body').prepend(box);
        }

        box.innerHTML = msg ? AA.alert('danger', msg) : '';
      },

      busy: (flag) => {
        el.querySelectorAll('button[type=submit], [data-busy]')
          .forEach((b) => {
            b.disabled = !!flag;
          });
      },
    };

    el.addEventListener('hidden.bs.modal', () => {
      if (opts.onHidden) opts.onHidden();

      el.remove();

      const top =
        Array.from(document.querySelectorAll('.modal.show')).pop();

      const inst = top && bootstrap.Modal.getInstance(top);

      if (inst && inst._focustrap && inst._focustrap.activate) {
        inst._focustrap.activate();
      }

      if (top) {
        document.body.classList.add('modal-open');
      }
    });

    el.addEventListener('shown.bs.modal', () => {
      const first = el.querySelector(
        '[autofocus], input:not([type=hidden]):not([disabled]), select'
      );

      if (first && opts.focus !== false) {
        first.focus();
      }

      if (opts.onShown) {
        opts.onShown(api);
      }
    });

    bs.show();

    if (depth > 0) {
      const backdrops =
        document.querySelectorAll('.modal-backdrop');

      const topBackdrop = backdrops[backdrops.length - 1];

      if (topBackdrop) {
        topBackdrop.classList.add(`aa-backdrop-depth-${depth}`);
      }
    }

    return api;
  };

  AA.confirm = function (opts) {
    return new Promise((resolve) => {
      let decided = false;

      const variant = opts.variant || 'primary';

      const m = AA.modal({
        title: opts.title || 'Please confirm',
        icon: opts.icon || (
          variant === 'danger'
            ? 'exclamation-triangle'
            : 'question-circle'
        ),
        variant,
        size: 'sm',
        focus: false,

        body: `<p class="mb-0 text-secondary">${opts.html ? opts.message : AA.esc(opts.message || '')}</p>`,

        footer: `<button type="button" class="btn btn-light" data-no>${AA.esc(opts.cancelText || 'Cancel')}</button>
                 <button type="button" class="btn btn-${variant}" data-yes>${AA.esc(opts.confirmText || 'Confirm')}</button>`,

        onHidden: () => {
          if (!decided) resolve(false);
        },
      });

      m.q('[data-no]').onclick = () => {
        decided = true;
        resolve(false);
        m.close();
      };

      m.q('[data-yes]').onclick = () => {
        decided = true;
        resolve(true);
        m.close();
      };
    });
  };

  /* Re-authentication prompt */
  AA.reauth = function (reason) {
    return new Promise((resolve) => {
      let ok = false;

      const m = AA.modal({
        title: 'Confirm your password',
        icon: 'shield-lock',
        variant: 'warning',
        size: 'sm',

        body: `<p class="small text-secondary">${AA.esc(reason || 'Please re-enter your password to continue.')}</p>
               <form data-form>
                 <input type="password" class="form-control" name="pw" placeholder="Current password" autocomplete="current-password" required>
               </form>`,

        footer: `<button type="button" class="btn btn-light" data-bs-dismiss="modal">Cancel</button>
                 <button type="button" class="btn btn-warning" data-ok>Verify</button>`,

        onHidden: () => resolve(ok),
      });

      const submit = async () => {
        const pw = m.q('[name=pw]').value;

        if (!pw) {
          return m.error('Password is required.');
        }

        m.busy(true);

        const res = await AA.post(
          '/api/auth/reauthenticate',
          { password: pw }
        );

        m.busy(false);

        if (res.success) {
          ok = true;
          m.close();
        } else {
          m.error(res.error || 'Incorrect password.');
        }
      };

      m.q('[data-ok]').onclick = submit;

      m.q('[data-form]').onsubmit = (e) => {
        e.preventDefault();
        submit();
      };
    });
  };

  /* Reads a form into a plain object */
  AA.formData = function (form) {
    const out = {};

    form.querySelectorAll('input, select, textarea').forEach((el) => {
      if (!el.name) return;

      if (el.type === 'checkbox') {
        out[el.name] = el.checked;
      } else if (el.type === 'radio') {
        if (el.checked) {
          out[el.name] = el.value;
        }
      } else {
        out[el.name] =
          typeof el.value === 'string' && el.type !== 'password'
            ? el.value.trim()
            : el.value;
      }
    });

    return out;
  };

  AA.options = function (
    items,
    selected,
    getVal,
    getLabel,
    placeholder
  ) {
    getVal = getVal || ((x) => x.id);
    getLabel = getLabel || ((x) => x.name);

    return (
      (placeholder !== undefined
        ? `<option value="">${AA.esc(placeholder)}</option>`
        : '') +
      items.map((x) =>
        `<option value="${AA.esc(getVal(x))}"${String(getVal(x)) === String(selected) ? ' selected' : ''}>${AA.esc(getLabel(x))}</option>`
      ).join('')
    );
  };

  /* Chart.js helper */
  AA.chart = function (canvas, config) {
    if (!canvas || !window.Chart) return null;

    try {
      const existing = Chart.getChart(canvas);

      if (existing) {
        existing.destroy();
      }

      const c = new Chart(canvas, config);

      (AA.charts = AA.charts || []).push(c);

      return c;
    } catch (e) {
      console.warn('Chart could not be drawn:', e && e.message);
      return null;
    }
  };

  AA.destroyCharts = function () {
    (AA.charts || []).forEach((c) => {
      try {
        c.destroy();
      } catch (e) {
        /* ignore */
      }
    });

    AA.charts = [];
  };

  /* Staff / student status vocab */

  AA.STUDENT_STATUS = {
    present: {
      label: 'Present',
      short: 'P',
      variant: 'success',
    },
    absent: {
      label: 'Absent',
      short: 'A',
      variant: 'danger',
    },
    leave: {
      label: 'Leave',
      short: 'L',
      variant: 'warning',
    },
    not_marked: {
      label: 'Not Marked',
      short: '-',
      variant: 'secondary',
    },
  };

  AA.STAFF_STATUS = {
    present: {
      label: 'Present',
      short: 'P',
      variant: 'success',
    },
    absent: {
      label: 'Absent',
      short: 'A',
      variant: 'danger',
    },
    paid_leave: {
      label: 'Paid Leave',
      short: 'PL',
      variant: 'info',
    },
    unpaid_leave: {
      label: 'Unpaid Leave',
      short: 'UL',
      variant: 'warning',
    },
    half_day_present: {
      label: 'Half Day Present',
      short: 'HDP',
      variant: 'primary',
    },
    half_day_paid_leave: {
      label: 'Half Day Paid Leave',
      short: 'HDPL',
      variant: 'info',
    },
    half_day_unpaid_leave: {
      label: 'Half Day Unpaid Leave',
      short: 'HDUL',
      variant: 'warning',
    },
    not_marked: {
      label: 'Not Marked',
      short: '-',
      variant: 'secondary',
    },
  };

  /* Delegated navigation */
  AA.bindNav = function (root) {
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-go]');

      if (!b) return;

      let params = {};

      try {
        params = b.dataset.params
          ? JSON.parse(b.dataset.params)
          : {};
      } catch (err) {
        params = {};
      }

      AA.navigate(b.dataset.go, params);
    });
  };

  AA.goAttr = (view, params) =>
    `data-go="${view}"${params ? ` data-params='${AA.esc(JSON.stringify(params))}'` : ''}`;

})();
