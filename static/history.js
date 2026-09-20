// Paste visit history — stored in localStorage as a JSON array of paste IDs,
// newest first.  Each entry is a string like "aB3xZ" or "aB3xZ.md".
// Previews are cached next to them under `pasters_previews` as id → string,
// or id → null for an ID the server has confirmed gone.  Paste content is
// immutable, so a cached preview never needs revalidating: each ID is fetched
// at most once per browser, ever.

const STORAGE_KEY = 'pasters_history';
const PREVIEW_KEY = 'pasters_previews';
const DELETE_KEY  = 'pasters_delete';
const MAX_HISTORY = 50;
const MAX_DELETE  = 200;
const MAX_PREVIEW = 120;
const FETCH_LIMIT = 4;
const BASE_URL    = window.location.origin; // e.g. https://pasters.io

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// Delete tokens are keyed on the bare ID; the server derives them from the ID
// without its extension.
const baseId = id => (id.indexOf('.') === -1 ? id : id.slice(0, id.indexOf('.')));

// ── Storage helpers ──────────────────────────────────────────────────────────

export function getHistory() {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

let _previews = (() => {
  try {
    const map = JSON.parse(localStorage.getItem(PREVIEW_KEY) || '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch {
    return {};
  }
})();

function savePreviews() {
  try { localStorage.setItem(PREVIEW_KEY, JSON.stringify(_previews)); } catch {}
}

// Drop cached previews for IDs that have fallen off the history list.
function prunePreviews(history) {
  const keep = new Set(history);
  let dropped = false;
  for (const id of Object.keys(_previews)) {
    if (!keep.has(id)) { delete _previews[id]; dropped = true; }
  }
  if (dropped) savePreviews();
}

export function recordPaste(id) {
  if (!id) return;
  let list = getHistory().filter(x => x !== id);
  list.unshift(id);
  if (list.length > MAX_HISTORY) list = list.slice(0, MAX_HISTORY);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch {}
  prunePreviews(list);
}

// ── Delete tokens ────────────────────────────────────────────────────────────

// Stored as [id, token] pairs rather than an object: all-digit paste IDs are
// integer-like keys, which JS objects reorder, and we cap by recency.
function readTokens() {
  try {
    const list = JSON.parse(localStorage.getItem(DELETE_KEY) || '[]');
    return Array.isArray(list) ? list.filter(e => Array.isArray(e) && e.length === 2) : [];
  } catch {
    return [];
  }
}

export function recordDeleteToken(id, token) {
  if (!id || !token) return;
  const key = baseId(id);
  const list = readTokens().filter(([x]) => x !== key);
  list.unshift([key, token]);
  try {
    localStorage.setItem(DELETE_KEY, JSON.stringify(list.slice(0, MAX_DELETE)));
  } catch {}
}

export function getDeleteToken(id) {
  const key = baseId(id);
  return readTokens().find(([x]) => x === key)?.[1] ?? null;
}

// Forget a paste entirely: history entry, preview and delete token.
export function forgetPaste(id) {
  const key = baseId(id);
  const list = getHistory().filter(x => baseId(x) !== key);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch {}

  try {
    localStorage.setItem(DELETE_KEY,
      JSON.stringify(readTokens().filter(([x]) => x !== key)));
  } catch {}

  prunePreviews(list);
}

// ── Expiry choice ────────────────────────────────────────────────────────────

const EXPIRY_KEY = 'pasters_expiry';

// Preselect the last lifetime this browser chose, and remember each change.
// A stored value no longer offered falls back to the server's default.
export function restoreExpiryChoice(select) {
  if (!select) return;

  try {
    const saved = localStorage.getItem(EXPIRY_KEY);
    if (saved && [...select.options].some(o => o.value === saved)) {
      select.value = saved;
    }
  } catch {}

  select.addEventListener('change', () => {
    try { localStorage.setItem(EXPIRY_KEY, select.value); } catch {}
  });
}

// ── Text fetching ────────────────────────────────────────────────────────────

// Transient failures (network, 5xx) — retried on the next page load rather
// than cached, unlike a 404 which is recorded as a tombstone.
const _failed = new Set();

function clean(text) {
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_PREVIEW);
}

// Read only the head of the body and cancel the rest: a paste can be up to
// `paste_limit` (100 MiB) and we need ~120 characters of it.
async function readHead(res) {
  if (!res.body?.getReader) return clean(await res.text());

  const reader  = res.body.getReader();
  const decoder = new TextDecoder();
  const cap     = MAX_PREVIEW * 8;
  let text = '';
  try {
    while (text.length < cap) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // keep whatever arrived
  } finally {
    try { await reader.cancel(); } catch {}
  }
  return clean(text);
}

async function fetchPreview(id) {
  let res;
  try {
    res = await fetch(`${BASE_URL}/${baseId(id)}`, {
      headers: { 'Accept': 'text/plain' },
      cache: 'force-cache',
    });
  } catch {
    _failed.add(id);
    return;
  }

  if (res.status === 404) { _previews[id] = null; return; }
  if (!res.ok) { _failed.add(id); return; }

  try {
    _previews[id] = await readHead(res);
  } catch {
    _failed.add(id);
  }
}

// ── Dropdown builder ─────────────────────────────────────────────────────────

function label(id) {
  if (!has(_previews, id)) return id;
  const preview = _previews[id];
  return preview === null ? `${id}  (gone)` : `${id}  ${preview}`;
}

function buildOptions(select, history) {
  const prev = select.value; // preserve selection across rebuilds
  select.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '— history —';
  select.appendChild(placeholder);

  for (const id of history) {
    const opt = document.createElement('option');
    opt.value = `${BASE_URL}/${id}`;
    opt.textContent = label(id);
    select.appendChild(opt);
  }

  if (prev) select.value = prev;
}

// ── Delete button ────────────────────────────────────────────────────────────

// Shown only when this browser holds a delete token for the paste on screen.
// It's a plain link to the confirmation page, so it works without JS once
// rendered and can be right-click-copied as the delete permalink.
export function initDeleteButton(button, id) {
  if (!button || !id) return;

  const token = getDeleteToken(id);
  if (!token) return;

  button.href = `${BASE_URL}/d/${token}`;
  button.title = 'delete permalink — anyone with this link can delete the paste';
  button.hidden = false;
}

// ── Main init ────────────────────────────────────────────────────────────────

export function initHistoryDropdown(select) {
  if (!select) return;

  const history = getHistory();
  prunePreviews(history);
  buildOptions(select, history);

  select.addEventListener('change', () => {
    const url = select.value;
    if (url) window.location.href = url;
  });

  if (history.length === 0) return;

  // Only IDs we have never resolved cost a request; in steady state that is
  // one per newly created paste.
  let running = false;
  async function loadPreviews() {
    if (running) return;
    const queue = history.filter(id => !has(_previews, id) && !_failed.has(id));
    if (queue.length === 0) return;

    running = true;
    const workers = Array.from(
      { length: Math.min(FETCH_LIMIT, queue.length) },
      async () => { while (queue.length) await fetchPreview(queue.shift()); }
    );
    await Promise.all(workers);
    savePreviews();
    buildOptions(select, history);
    running = false;
  }

  select.addEventListener('mousedown', loadPreviews);
  select.addEventListener('focus',     loadPreviews);

  if ('requestIdleCallback' in window) {
    requestIdleCallback(loadPreviews, { timeout: 2000 });
  } else {
    setTimeout(loadPreviews, 1500);
  }
}
