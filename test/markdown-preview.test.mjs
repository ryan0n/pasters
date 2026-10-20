import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, click, tick } from './support/dom.mjs';

const dom = setupDom('<div id="wrap"><div class="cj-editor"></div></div><button id="t" hidden>preview</button>');

let calls = [], bodies = [], failNext = false;
globalThis.fetch = async (url, opts) => {
  calls.push(url); bodies.push(opts.body);
  if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  if (failNext) throw new Error('boom');
  return { ok: true, text: async () => `<h1>${opts.body}</h1>` };
};

const { initPreview } = await import('../static/markdown-preview.js');
const editor = document.querySelector('.cj-editor');
const toggle = document.getElementById('t');
let text = '# hi';
const preview = initPreview({ editor, toggle, getText: () => text });
const split = document.querySelector('.editor-split');
const pane = document.querySelector('.markdown-preview');

test('wraps the editor and starts collapsed', () => {
  assert.ok(split.contains(editor));
  assert.ok(pane.classList.contains('markdown-body'), 'reuses the markdown view styling');
  assert.equal(split.classList.contains('is-split'), false);
  assert.equal(toggle.hidden, true);
});

test('markdown opens it by default and renders server-side HTML', async () => {
  preview.setAvailable(true);
  await tick(10);
  assert.ok(split.classList.contains('is-split'));
  assert.equal(toggle.hidden, false);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(calls.length, 1);
  assert.equal(pane.innerHTML, '<h1># hi</h1>');
});

test('waits for the caret to leave the line before re-rendering', async () => {
  calls = [];
  text = '# hi t';     preview.noteEdit(1); await tick(400);
  text = '# hi the';   preview.noteEdit(1); await tick(400);
  text = '# hi there'; preview.noteEdit(1); await tick(400);
  assert.equal(calls.length, 0, 'typing along one line never renders');

  text = '# hi there\nnext'; preview.noteEdit(2); await tick(400);
  assert.equal(calls.length, 1, 'moving to the next line renders once');
  assert.equal(bodies.at(-1), '# hi there\nnext');

  text = '# hi there\nnext2'; preview.noteEdit(2); await tick(400);
  assert.equal(calls.length, 1, 'typing on the new line is quiet again');
});

test('blur renders without a line change', async () => {
  calls = [];
  text = '# hi there\nnext3';
  preview.refresh();
  await tick(400);
  assert.equal(calls.length, 1);
});

test('the API survives destructuring', async () => {
  const { refresh, noteEdit } = preview;
  calls = [];
  text = 'destructured\nx';
  noteEdit(9);
  await tick(400);
  assert.equal(calls.length, 1, 'noteEdit must not depend on `this`');
});

test('keystrokes coalesce into one request', async () => {
  calls = [];
  text = 'a';  preview.noteEdit(1);
  text = 'ab'; preview.noteEdit(2);
  text = 'abc';preview.noteEdit(3);
  await tick(400);
  assert.equal(calls.length, 1);
  assert.equal(bodies.at(-1), 'abc', 'renders the final text');
});

test('unchanged text is not re-sent', async () => {
  calls = [];
  preview.refresh();
  await tick(400);
  assert.equal(calls.length, 0);
});

test('blank text clears the pane without a request', async () => {
  calls = [];
  text = '   ';
  preview.refresh();
  await tick(400);
  assert.equal(calls.length, 0);
  assert.equal(pane.innerHTML, '');
});

test('a failed render keeps the last good HTML', async () => {
  text = '# keep'; preview.refresh(); await tick(400);
  const good = pane.innerHTML;
  failNext = true;
  text = '# broken'; preview.refresh(); await tick(400);
  assert.equal(pane.innerHTML, good, 'pane is not blanked on failure');
  failNext = false;
});

test('a manual toggle outranks detection', async () => {
  click(dom, toggle);
  assert.equal(split.classList.contains('is-split'), false);

  preview.setAvailable(false);
  preview.setAvailable(true);
  await tick(10);
  assert.equal(split.classList.contains('is-split'), false, 'stays off after re-detecting markdown');
  assert.equal(toggle.hidden, false, 'but is still offered');
});

test('non-markdown hides it entirely', () => {
  preview.setAvailable(false);
  assert.equal(toggle.hidden, true);
  assert.equal(split.classList.contains('is-split'), false);
});
