import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, click, mousedown, fire, key, tick } from './support/dom.mjs';
import { fakeHljs, interceptScriptLoads } from './support/hljs.mjs';

const dom = setupDom('<form><select name="ext" id="ext"><option value="auto" selected>auto</option><option value="md">md</option></select></form>');
const hljs = fakeHljs();
window.hljs = hljs;
const loaded = interceptScriptLoads(dom, hljs, { fail: ['not-a-language'] });

const { initLangPicker, languageForExt, ensureLanguage } = await import('../static/lang-picker.js');
const select = document.getElementById('ext');
initLangPicker(select);

const pop = document.querySelector('.picker-pop');
const toggle = document.querySelector('.picker-toggle');
const search = document.querySelector('.picker-search');
const list = document.querySelector('.picker-list');
const shown = () => [...list.querySelectorAll('.picker-opt')].map(li => li.dataset.value);
const filter = q => { search.value = q; fire(dom, search, 'input'); };

test('lists every language without loading any grammar', () => {
  const values = [...select.options].map(o => o.value);
  assert.ok(values.length > 180, `expected the full catalogue, got ${values.length}`);
  for (const l of ['nginx', 'apache', 'dockerfile', 'powershell', 'prolog']) {
    assert.ok(values.includes(l), `${l} should be pickable`);
  }
  assert.equal(loaded.length, 0, 'listing must not fetch grammars');
  assert.equal(hljs.listLanguages().length, 4, 'only the bundled set is registered');
});

test('auto and md stay pinned at the top, and extensions dedupe', () => {
  click(dom, toggle);
  assert.deepEqual(shown().slice(0, 2), ['auto', 'md']);
  assert.equal(shown().filter(v => v === 'py').length, 1, 'python and python-repl merge into one .py');
});

test('search matches name, extension and alias', () => {
  filter('pyth');  assert.ok(shown().includes('py'));
  filter('rb');    assert.ok(shown().includes('rb'));
  filter('golang');assert.ok(shown().includes('go'), 'alias match');
  filter('zzzz');  assert.equal(list.querySelector('.picker-empty').textContent, 'no match');
});

test('choosing writes through to the native select exactly once', () => {
  let changes = 0;
  select.addEventListener('change', () => changes++);
  filter('rust');
  mousedown(dom, list.querySelector('.picker-opt'));
  assert.equal(select.value, 'rs');
  assert.equal(changes, 1);
  assert.equal(toggle.textContent, 'rust');
  assert.equal(pop.hidden, true, 'closes after choosing');
});

test('keyboard drives the list', () => {
  click(dom, toggle);
  filter('');
  key(dom, search, 'ArrowDown');
  key(dom, search, 'Enter');
  assert.equal(pop.hidden, true);
  click(dom, toggle);
  key(dom, search, 'Escape');
  assert.equal(pop.hidden, true);
});

test('extensions resolve to the right language, first wins', () => {
  // python-repl expects >>> prompts; plain .py files must not get it.
  assert.equal(languageForExt('py'), 'python');
  assert.equal(languageForExt('sh'), 'bash', 'bash beats shell');
  assert.equal(languageForExt('rb'), 'ruby');
  assert.equal(languageForExt('ts'), 'typescript');
  assert.equal(languageForExt('md'), 'markdown');
  assert.equal(languageForExt('nginx'), 'nginx');
  assert.equal(languageForExt('ps1'), 'powershell', 'alias resolves');
  assert.equal(languageForExt('zzz'), null);
  assert.equal(languageForExt(undefined), null);
});

test('grammars load on demand, once, and failure is survivable', async () => {
  assert.equal(await ensureLanguage('python'), true);
  assert.equal(loaded.length, 0, 'bundled languages never fetch');

  assert.equal(await ensureLanguage('nginx'), true);
  assert.deepEqual(loaded, ['nginx']);
  assert.ok(hljs.getLanguage('nginx'));

  await ensureLanguage('nginx');
  assert.equal(loaded.length, 1, 'cached, not refetched');

  assert.equal(await ensureLanguage('not-a-language'), false, 'resolves false rather than throwing');
});
