const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadCore(locationOpts, globalOverrides) {
  const code = fs.readFileSync(
    path.resolve(__dirname, '../../frontend/static/js/core.js'),
    'utf8'
  );
  const windowObj = Object.assign(
    {
      location: Object.assign(
        { hostname: 'localhost', protocol: 'http:', origin: 'http://localhost:3000' },
        locationOpts || {}
      ),
    },
    globalOverrides || {}
  );
  const metaContent = globalOverrides && globalOverrides.__metaApiBase;
  const documentObj = {
    querySelector(sel) {
      if (sel === 'meta[name="acadaura-api-base"]' && metaContent !== undefined) {
        return { getAttribute: () => metaContent };
      }
      return null;
    },
  };
  const sandbox = {
    window: windowObj,
    document: documentObj,
    URLSearchParams,
    URL,
    Intl,
    Map,
    Set,
    console,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(code, sandbox);
  return sandbox.window.AA;
}

test('resolves same-origin empty string for localhost and loopback', () => {
  for (const host of ['localhost', '127.0.0.1', '127.0.1.1', '[::1]', 'dev.localhost']) {
    const AA = loadCore({ hostname: host, protocol: 'http:' });
    assert.equal(AA.API_BASE_URL, '', `expected same-origin for ${host}`);
    assert.equal(AA.resolveApiUrl('/api/auth/login'), '/api/auth/login');
  }
});

test('resolves same-origin empty string for all private LAN IPv4 ranges and mDNS', () => {
  const lanHosts = [
    '192.168.1.42',
    '192.168.0.105',
    '10.0.0.5',
    '10.254.12.88',
    '172.16.0.10',
    '172.24.5.6',
    '172.31.255.254',
    '169.254.10.20',
    'my-laptop.local',
  ];
  for (const host of lanHosts) {
    const AA = loadCore({ hostname: host, protocol: 'http:' });
    assert.equal(AA.API_BASE_URL, '', `expected same-origin for LAN host ${host}`);
    assert.equal(AA.resolveApiUrl('/api/auth/login'), '/api/auth/login');
  }
});

test('resolves same-origin on Render and Cloud Run preview, remote Render on Vercel', () => {
  assert.equal(
    loadCore({ hostname: 'acadaura.onrender.com', protocol: 'https:' }).API_BASE_URL,
    ''
  );
  assert.equal(
    loadCore({ hostname: 'ais-dev-preview.a.run.app', protocol: 'https:' }).API_BASE_URL,
    ''
  );
  assert.equal(
    loadCore({ hostname: 'forgettest-frontend.vercel.app', protocol: 'https:' }).API_BASE_URL,
    'https://forgettest.onrender.com'
  );
});

test('normalizes explicit global or meta API base URLs without trailing slash or duplicate /api', () => {
  const AA1 = loadCore(
    { hostname: 'forgettest-frontend.vercel.app', protocol: 'https:' },
    { ACADAURA_API_BASE_URL: 'https://api.acadaura.edu///' }
  );
  assert.equal(AA1.API_BASE_URL, 'https://api.acadaura.edu');
  assert.equal(AA1.resolveApiUrl('/api/auth/login'), 'https://api.acadaura.edu/api/auth/login');

  const AA2 = loadCore(
    { hostname: 'forgettest-frontend.vercel.app', protocol: 'https:' },
    { __metaApiBase: 'https://api.acadaura.edu/api/' }
  );
  assert.equal(AA2.API_BASE_URL, 'https://api.acadaura.edu');
  assert.equal(AA2.resolveApiUrl('api/health'), 'https://api.acadaura.edu/api/health');
});
