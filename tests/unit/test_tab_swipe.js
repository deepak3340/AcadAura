const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadCoreWithDom(innerWidth, coarsePointer) {
  const code = fs.readFileSync(
    path.resolve(__dirname, '../../frontend/static/js/core.js'),
    'utf8'
  );
  const windowObj = {
    innerWidth: innerWidth || 390,
    location: { hostname: 'localhost', protocol: 'http:', origin: 'http://localhost:3000' },
    matchMedia(q) {
      if (q === '(pointer: coarse)') return { matches: !!coarsePointer };
      return { matches: false };
    },
  };
  const bodyClasses = new Set();
  const documentObj = {
    body: {
      classList: {
        contains: (c) => bodyClasses.has(c),
        add: (c) => bodyClasses.add(c),
        remove: (c) => bodyClasses.delete(c),
      },
    },
    querySelector: () => null,
  };
  const sandbox = {
    window: windowObj,
    document: documentObj,
    URLSearchParams,
    URL,
    Intl,
    Map,
    Set,
    Date,
    console,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(code, sandbox);
  return { AA: sandbox.window.AA, windowObj, bodyClasses };
}

test('evaluateSwipeGesture distinguishes intentional horizontal swipes from vertical scroll and jitter', () => {
  const { AA } = loadCoreWithDom(390, true);
  // Intentional left swipe (next tab)
  assert.equal(AA._evaluateSwipeGesture({ dx: -72, dy: 14, dt: 220 }), 1);
  // Intentional right swipe (previous tab)
  assert.equal(AA._evaluateSwipeGesture({ dx: 68, dy: -10, dt: 240 }), -1);
  // Slow deliberate swipe (> 48px, < 1200ms)
  assert.equal(AA._evaluateSwipeGesture({ dx: -64, dy: 8, dt: 780 }), 1);
  // Fast flick (36px in 85ms => 0.42 px/ms)
  assert.equal(AA._evaluateSwipeGesture({ dx: -36, dy: 4, dt: 85 }), 1);
  // Small accidental movement
  assert.equal(AA._evaluateSwipeGesture({ dx: -18, dy: 2, dt: 120 }), 0);
  // Vertical scroll
  assert.equal(AA._evaluateSwipeGesture({ dx: -25, dy: 95, dt: 200 }), 0);
  assert.equal(AA._evaluateSwipeGesture({ dx: -44, dy: 42, dt: 180 }), 0);
  // Held too long
  assert.equal(AA._evaluateSwipeGesture({ dx: -90, dy: 0, dt: 1400 }), 0);
});

test('stepTabIndex moves sequentially and clamps at boundaries', () => {
  const { AA } = loadCoreWithDom(390, true);
  const tabs = [
    { id: 'school' },
    { id: 'calendar' },
    { id: 'policy' },
    { id: 'passwords' },
    { id: 'audit' },
  ];
  const s1 = AA._stepTabIndex(tabs, 'school', 1);
  assert.equal(s1.index, 1);
  assert.equal(s1.tab.id, 'calendar');
  assert.equal(AA._stepTabIndex(tabs, 'school', -1), null);
  const s2 = AA._stepTabIndex(tabs, 'audit', -1);
  assert.equal(s2.index, 3);
  assert.equal(s2.tab.id, 'passwords');
  assert.equal(AA._stepTabIndex(tabs, 'audit', 1), null);
});

test('isSwipeInteractiveTarget & hasHorizontalScrollAncestor protect controls and wide tables', () => {
  const { AA } = loadCoreWithDom(390, true);
  const inputTarget = { closest: (s) => (s.includes('input') ? {} : null) };
  const labelTarget = { closest: () => null, nodeType: 1, scrollWidth: 300, clientWidth: 300, parentElement: null };
  assert.equal(AA._isSwipeInteractiveTarget(inputTarget), true);
  assert.equal(AA._isSwipeInteractiveTarget(labelTarget), false);

  const root = { nodeType: 1 };
  const wideTableWrap = { nodeType: 1, scrollWidth: 680, clientWidth: 340, parentElement: root };
  const td = { nodeType: 1, scrollWidth: 120, clientWidth: 120, parentElement: wideTableWrap };
  assert.equal(AA._hasHorizontalScrollAncestor(td, root), true);
  assert.equal(AA._hasHorizontalScrollAncestor(labelTarget, root), false);
});

test('bindTabSwipe switches tabs on mobile touch swipe, skips desktop fine pointer, and cleans up without duplicates', () => {
  const { AA, windowObj, bodyClasses } = loadCoreWithDom(390, false);
  const listeners = {};
  const classes = new Set();
  const panelEl = {
    classList: {
      add: (...a) => a.forEach((c) => classes.add(c)),
      remove: (...a) => a.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    offsetWidth: 360,
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    },
  };
  const cleanups = [];
  const tabs = [{ id: 'students' }, { id: 'staff' }, { id: 'assignments' }, { id: 'promotion' }];
  let active = 'students';
  const calls = [];
  const opts = {
    el: panelEl,
    tabs,
    getActive: () => active,
    onSelect: (id, dir) => { active = id; calls.push({ id, dir }); },
    ctx: { onCleanup: (fn) => cleanups.push(fn) },
  };

  // Call twice to prove no duplicate listeners accumulate
  AA.bindTabSwipe(opts);
  AA.bindTabSwipe(opts);
  assert.equal(listeners.touchstart.length, 1);

  const nonInteractive = { closest: () => null, nodeType: 1, scrollWidth: 320, clientWidth: 320, parentElement: panelEl };
  listeners.touchstart[0]({ touches: [{ identifier: 1, clientX: 280, clientY: 220 }], target: nonInteractive });
  listeners.touchmove[0]({ touches: [{ identifier: 1, clientX: 190, clientY: 225 }] });
  listeners.touchend[0]({ changedTouches: [{ identifier: 1, clientX: 185, clientY: 226 }] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, 'staff');
  assert.equal(calls[0].dir, 1);

  // Modal open suppresses swipe
  bodyClasses.add('modal-open');
  listeners.touchstart[0]({ touches: [{ identifier: 2, clientX: 280, clientY: 220 }], target: nonInteractive });
  listeners.touchend[0]({ changedTouches: [{ identifier: 2, clientX: 160, clientY: 220 }] });
  assert.equal(calls.length, 1);
  bodyClasses.delete('modal-open');

  // Desktop viewport (> 991.98 and fine pointer) disables swipe
  windowObj.innerWidth = 1440;
  listeners.touchstart[0]({ touches: [{ identifier: 3, clientX: 280, clientY: 220 }], target: nonInteractive });
  listeners.touchend[0]({ changedTouches: [{ identifier: 3, clientX: 160, clientY: 220 }] });
  assert.equal(calls.length, 1);

  // Cleanup removes listeners
  cleanups[cleanups.length - 1]();
  assert.equal(listeners.touchstart.length, 0);
});
