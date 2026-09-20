// A searchable replacement for the extension <select>. The <select> stays the
// real form field — this only drives it — so the form still works unenhanced
// and the backend contract is unchanged.
//
// The list is read from highlight.js at runtime rather than hardcoded, so it
// tracks whichever build is loaded (36 languages in the common bundle, ~190 in
// the full one) with no changes here.
import { LANG_TO_EXT } from './lang-detect.js';
import { HLJS_VERSION, HLJS_LANGUAGES } from './hljs-languages.js';

const PINNED = ['auto', 'md'];
const CDN = `https://cdnjs.cloudflare.com/ajax/libs/highlight.js/${HLJS_VERSION}/languages/`;

const extFor = name => LANG_TO_EXT[name] ?? name;

// ext or alias -> language name. Explicit extensions win, then language names,
// then aliases, so ".py" resolves to python rather than whatever claims it.
const LANGUAGE_BY_EXT = (() => {
  const map = new Map();
  // First wins throughout: the index is sorted, so python beats python-repl
  // for .py and bash beats shell for .sh.
  for (const { n } of HLJS_LANGUAGES) if (!map.has(extFor(n))) map.set(extFor(n), n);
  for (const { n } of HLJS_LANGUAGES) if (!map.has(n)) map.set(n, n);
  for (const { n, a } of HLJS_LANGUAGES) for (const alias of a) if (!map.has(alias)) map.set(alias, n);
  return map;
})();

/// The language an extension should be highlighted as, if any.
export function languageForExt(ext) {
  return ext ? LANGUAGE_BY_EXT.get(ext.toLowerCase()) ?? null : null;
}

// Grammars are fetched only when something actually needs one; the 36 in the
// common bundle never hit the network. Resolves false if it could not load, so
// callers fall back to plaintext rather than throwing.
const loading = new Map();
export function ensureLanguage(name) {
  if (!name || window.hljs?.getLanguage(name)) return Promise.resolve(Boolean(name));
  if (loading.has(name)) return loading.get(name);

  const pending = new Promise(resolve => {
    const script = document.createElement('script');
    script.src = `${CDN}${encodeURIComponent(name)}.min.js`;
    script.onload = () => resolve(Boolean(window.hljs?.getLanguage(name)));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });

  loading.set(name, pending);
  return pending;
}

// One entry per extension: several languages can share one (python and
// python-repl are both .py), so they merge, and the extras become search terms.
function languageEntries() {
  const byExt = new Map();
  for (const { n: name, a: aliases } of HLJS_LANGUAGES) {
    const ext = extFor(name);
    if (!/^[a-z0-9]+$/i.test(ext)) continue;

    const existing = byExt.get(ext);
    if (existing) {
      existing.terms.push(name, ...aliases);
    } else {
      byExt.set(ext, { value: ext, label: name, hint: `.${ext}`, terms: [name, ext, ...aliases] });
    }
  }

  return [...byExt.values()];
}

function entriesFor(select) {
  // Whatever the server rendered (auto, md) stays, pinned to the top.
  const pinned = [...select.options]
    .filter(o => PINNED.includes(o.value))
    .map(o => ({ value: o.value, label: o.textContent.trim(), hint: '', terms: [o.value] }));

  const taken = new Set(pinned.map(e => e.value));
  return [...pinned, ...languageEntries().filter(e => !taken.has(e.value))];
}

function matches(entry, query) {
  if (!query) return true;
  return entry.terms.some(t => t.toLowerCase().includes(query));
}

export function initLangPicker(select) {
  if (!select) return;

  const entries = entriesFor(select);
  if (entries.length <= select.options.length) return; // nothing to add

  // Mirror every entry into the real <select> so its value stays authoritative.
  const known = new Set([...select.options].map(o => o.value));
  for (const entry of entries) {
    if (known.has(entry.value)) continue;
    const opt = document.createElement('option');
    opt.value = entry.value;
    opt.textContent = entry.label;
    select.appendChild(opt);
  }

  const wrap = document.createElement('div');
  wrap.className = 'picker';
  wrap.innerHTML = `
    <button type="button" class="picker-toggle" aria-haspopup="listbox" aria-expanded="false"></button>
    <div class="picker-pop" hidden>
      <input type="text" class="picker-search" placeholder="search languages" aria-label="search languages" autocomplete="off" spellcheck="false">
      <ul class="picker-list" role="listbox"></ul>
    </div>`;

  select.parentNode.insertBefore(wrap, select.nextSibling);
  select.classList.add('picker-native');

  const toggle = wrap.querySelector('.picker-toggle');
  const pop    = wrap.querySelector('.picker-pop');
  const search = wrap.querySelector('.picker-search');
  const list   = wrap.querySelector('.picker-list');

  let shown = [];
  let active = 0;

  const labelFor = value =>
    entries.find(e => e.value === value)?.label ?? value;

  function syncToggle() {
    toggle.textContent = labelFor(select.value);
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    shown = entries.filter(e => matches(e, query));
    active = Math.max(0, shown.findIndex(e => e.value === select.value));

    list.innerHTML = '';
    if (!shown.length) {
      const li = document.createElement('li');
      li.className = 'picker-empty';
      li.textContent = 'no match';
      list.appendChild(li);
      return;
    }

    shown.forEach((entry, i) => {
      const li = document.createElement('li');
      li.id = `picker-opt-${i}`;
      li.className = 'picker-opt';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(entry.value === select.value));
      li.dataset.value = entry.value;
      li.innerHTML = `<span class="picker-name"></span><span class="picker-ext"></span>`;
      li.querySelector('.picker-name').textContent = entry.label;
      li.querySelector('.picker-ext').textContent = entry.hint;
      li.addEventListener('mousedown', e => { e.preventDefault(); choose(entry.value); });
      list.appendChild(li);
    });

    highlight();
  }

  function highlight() {
    [...list.children].forEach((li, i) => li.classList.toggle('is-active', i === active));
    const el = list.children[active];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    search.setAttribute('aria-activedescendant', el ? el.id : '');
  }

  function open() {
    pop.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    search.value = '';
    render();
    search.focus();
  }

  function close() {
    pop.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
  }

  function choose(value) {
    select.value = value;
    // The rest of the page (badge, submit) listens on the native element.
    select.dispatchEvent(new Event('change', { bubbles: true }));
    syncToggle();
    close();
    toggle.focus();
  }

  function move(delta) {
    if (!shown.length) return;
    active = (active + delta + shown.length) % shown.length;
    highlight();
  }

  toggle.addEventListener('click', () => (pop.hidden ? open() : close()));
  search.addEventListener('input', render);

  search.addEventListener('keydown', e => {
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(1); break;
      case 'ArrowUp':   e.preventDefault(); move(-1); break;
      case 'Home':      e.preventDefault(); active = 0; highlight(); break;
      case 'End':       e.preventDefault(); active = shown.length - 1; highlight(); break;
      case 'Enter':
        e.preventDefault();
        if (shown[active]) choose(shown[active].value);
        break;
      case 'Escape':
        e.preventDefault();
        close();
        toggle.focus();
        break;
    }
  });

  document.addEventListener('click', e => {
    if (!pop.hidden && !wrap.contains(e.target)) close();
  });

  select.addEventListener('change', syncToggle);
  syncToggle();
}
