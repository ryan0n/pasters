import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, click, tick } from './support/dom.mjs';

const dom = setupDom('<button id="b">copy</button><button id="c">copy</button>');
let written = null, deny = false;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { clipboard: { writeText: async t => { if (deny) throw new Error('denied'); written = t; } } },
});
document.execCommand = () => { written = 'via-execCommand'; return true; };

const { attachCopy } = await import('../static/clipboard.js');

test('copies, confirms, then resets', async () => {
  const b = document.getElementById('b');
  attachCopy(b, () => 'hello world');

  click(dom, b); await tick(5);
  assert.equal(written, 'hello world');
  assert.equal(b.textContent, 'copied');
  assert.ok(b.classList.contains('is-done'));

  await tick(1500);
  assert.equal(b.textContent, 'copy', 'label restored');
  assert.ok(!b.classList.contains('is-done'));
});

test('falls back to execCommand when the clipboard API is denied', async () => {
  const b = document.getElementById('b');
  written = null; deny = true;
  click(dom, b); await tick(5);
  assert.equal(written, 'via-execCommand');
  deny = false;
});

test('empty content reports failure instead of silently succeeding', async () => {
  const c = document.getElementById('c');
  attachCopy(c, () => '');
  click(dom, c); await tick(5);
  assert.equal(c.textContent, 'failed');
});

test('a missing button is a no-op', () => {
  assert.doesNotThrow(() => attachCopy(null, () => 'x'));
});
