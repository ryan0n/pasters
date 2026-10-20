import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, fire } from './support/dom.mjs';
import { fakeHljs } from './support/hljs.mjs';

const dom = setupDom(`<div class="toolbar">
  <select id="history-select"><option value="">hist</option></select>
  <select id="ext"><option value="md" selected>md</option></select>
  <button id="copy-text">copy</button><button id="copy-link">link</button>
  <a id="delete-paste" hidden>delete</a></div>`, { url: 'https://pasters.io/abc12.md' });

globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => '' });

// jsdom's window.location is non-configurable, so swap in a plain window while
// keeping jsdom's real document.
let navigated = null;
globalThis.window = {
  hljs: fakeHljs(),
  addEventListener: () => {},
  location: {
    pathname: '/abc12.md',
    origin: 'https://pasters.io',
    set href(v) { navigated = v; },
    get href() { return navigated; },
  },
};

await import('../static/markdown-view.js');
const sel = document.getElementById('ext');

test('the picker is built on the markdown view too', () => {
  assert.ok(document.querySelector('.picker-toggle'));
  assert.ok(sel.options.length > 180);
});

test('no "auto" on markdown — there is no source to detect from', () => {
  assert.ok(![...sel.options].some(o => o.value === 'auto'));
});

test('switching language NAVIGATES, because markdown renders server-side', () => {
  sel.value = 'py';
  fire(dom, sel, 'change');
  assert.equal(navigated, '/abc12.py', 'must not try to re-highlight in place');

  navigated = null;
  sel.value = 'rs';
  fire(dom, sel, 'change');
  assert.equal(navigated, '/abc12.rs');
});
