import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, tick } from './support/dom.mjs';

const dom = setupDom('<select id="h"></select><select id="e"><option value="1y" selected>1 year</option><option value="1m">1 month</option></select>');

let fetchLog = [];
let routes = {};
globalThis.fetch = async (url) => {
  const id = url.split('/').pop();
  fetchLog.push(id);
  const r = routes[id] ?? { status: 200, body: 'default body\n\n  with   whitespace' };
  if (r.throws) throw new Error('network');
  return { status: r.status, ok: r.status < 300, body: null, text: async () => r.body };
};

const h = await import('../static/history.js');

function makeSelect() {
  const listeners = {};
  return {
    value: '', children: [],
    set innerHTML(_) { this.children = []; },
    appendChild(o) { this.children.push(o); },
    addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
    async fire(ev) { for (const fn of listeners[ev] || []) await fn(); },
  };
}
const labels = sel => sel.children.map(c => c.textContent);

test('previews are fetched once, then served from localStorage', async () => {
  localStorage.setItem('pasters_history', JSON.stringify(['aaaaa', 'bbbbb.md', 'ccccc']));
  routes.ccccc = { status: 404 };
  fetchLog = [];

  let mod = await import('../static/history.js?v=1');
  let sel = makeSelect();
  mod.initHistoryDropdown(sel);
  await sel.fire('mousedown');

  assert.deepEqual(fetchLog, ['aaaaa', 'bbbbb', 'ccccc'], 'each unknown id fetched once');
  assert.equal(JSON.parse(localStorage.getItem('pasters_previews')).aaaaa, 'default body with whitespace');
  assert.equal(JSON.parse(localStorage.getItem('pasters_previews')).ccccc, null, '404 is tombstoned');
  assert.equal(labels(sel)[3], 'ccccc  (gone)');

  // A second page load must not touch the network at all.
  fetchLog = [];
  mod = await import('../static/history.js?v=2');
  sel = makeSelect();
  mod.initHistoryDropdown(sel);
  await sel.fire('mousedown');
  assert.deepEqual(fetchLog, [], 'warm cache does zero refetches');
  assert.equal(labels(sel)[1], 'aaaaa  default body with whitespace');
});

test('transient failures are retried, unlike 404s', async () => {
  routes.eeeee = { status: 503 };
  const mod = await import('../static/history.js?v=3');
  mod.recordPaste('eeeee');

  fetchLog = [];
  let sel = makeSelect();
  mod.initHistoryDropdown(sel);
  await sel.fire('mousedown');
  assert.ok(fetchLog.includes('eeeee'));
  assert.ok(!('eeeee' in JSON.parse(localStorage.getItem('pasters_previews'))), '5xx not cached');

  fetchLog = [];
  const mod2 = await import('../static/history.js?v=4');
  sel = makeSelect();
  mod2.initHistoryDropdown(sel);
  await sel.fire('mousedown');
  assert.ok(fetchLog.includes('eeeee'), 'retried on the next load');
});

test('history caps at 50 and previews are pruned to match', async () => {
  const mod = await import('../static/history.js?v=5');
  for (let i = 0; i < 60; i++) mod.recordPaste(`x${String(i).padStart(4, '0')}`);
  const hist = JSON.parse(localStorage.getItem('pasters_history'));
  assert.equal(hist.length, 50);
  for (const k of Object.keys(JSON.parse(localStorage.getItem('pasters_previews')))) {
    assert.ok(hist.includes(k), `${k} pruned with its history entry`);
  }
});

test('delete tokens survive all-digit ids and cap independently', async () => {
  const mod = await import('../static/history.js?v=6');
  mod.recordDeleteToken('12345', 'tok-digits');
  mod.recordDeleteToken('aB3xZ.md', 'tok-ext');
  assert.equal(mod.getDeleteToken('12345'), 'tok-digits', 'integer-like id keeps its token');
  assert.equal(mod.getDeleteToken('aB3xZ'), 'tok-ext', 'token is keyed on the bare id');
  assert.equal(mod.getDeleteToken('aB3xZ.py'), 'tok-ext', 'extension is ignored on lookup');
  assert.equal(mod.getDeleteToken('nope'), null);
});

test('forgetPaste clears history, preview and token together', async () => {
  const mod = await import('../static/history.js?v=7');
  mod.recordPaste('zzzzz');
  mod.recordDeleteToken('zzzzz', 'tok');
  mod.forgetPaste('zzzzz');
  assert.ok(!JSON.parse(localStorage.getItem('pasters_history')).includes('zzzzz'));
  assert.equal(mod.getDeleteToken('zzzzz'), null);
});

test('delete control becomes a permalink only when a token is held', async () => {
  const mod = await import('../static/history.js?v=8');
  const link = document.createElement('a');
  link.hidden = true;

  mod.initDeleteButton(link, 'unknown');
  assert.equal(link.hidden, true, 'stays hidden without a token');

  mod.recordDeleteToken('qqqqq', 'qqqqqTOKEN');
  mod.initDeleteButton(link, 'qqqqq.py');
  assert.equal(link.hidden, false);
  assert.equal(link.href, 'https://pasters.io/d/qqqqqTOKEN');
});

test('expiry choice is remembered, and a stale one falls back', async () => {
  const mod = await import('../static/history.js?v=9');
  const sel = document.getElementById('e');

  mod.restoreExpiryChoice(sel);
  assert.equal(sel.value, '1y', 'server default when nothing stored');

  sel.value = '1m';
  sel.dispatchEvent(new dom.window.Event('change'));
  assert.equal(localStorage.getItem('pasters_expiry'), '1m');

  const sel2 = document.getElementById('e');
  sel2.value = '1y';
  mod.restoreExpiryChoice(sel2);
  assert.equal(sel2.value, '1m', 'restored on the next load');

  localStorage.setItem('pasters_expiry', 'no-longer-offered');
  const sel3 = document.getElementById('e');
  sel3.value = '1y';
  mod.restoreExpiryChoice(sel3);
  assert.equal(sel3.value, '1y', 'unknown stored value ignored');
});
