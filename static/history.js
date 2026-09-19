// Paste visit history — stored in localStorage as a JSON array of paste IDs,
// newest first.  Each entry is a string like "aB3xZ" or "aB3xZ.md".
// The dropdown fetches raw text for each ID on demand (lazily, when the
// select is about to open) so we never hammer the server on page load.

const STORAGE_KEY = 'pasters_history';
const MAX_HISTORY = 50;
const BASE_URL    = window.location.origin; // e.g. https://pasters.io

// ── Storage helpers ──────────────────────────────────────────────────────────

export function getHistory() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}

export function recordPaste(id) {
  if (!id) return;
  let list = getHistory().filter(x => x !== id);
  list.unshift(id);
  if (list.length > MAX_HISTORY) list = list.slice(0, MAX_HISTORY);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch {}
}

// ── Text fetching (with simple in-memory cache) ──────────────────────────────

const _cache = new Map(); // id → preview string (already minified)

async function fetchPreview(id) {
  if (_cache.has(id)) return _cache.get(id);
  try {
    const baseId = id.indexOf('.') === -1 ? id : id.slice(0, id.indexOf('.'));
    const res = await fetch(`${BASE_URL}/${baseId}`, {
      headers: { 'Accept': 'text/plain' },
      cache: 'force-cache',
    });
    if (!res.ok) throw new Error(res.status);
    const text = await res.text();
    // Crude minify: collapse all whitespace runs (including newlines) to a
    // single space, then trim.
    const preview = text.replace(/\s+/g, ' ').trim();
    _cache.set(id, preview);
    return preview;
  } catch {
    _cache.set(id, '');
    return '';
  }
}

// ── Dropdown builder ─────────────────────────────────────────────────────────

// Populate the <select> from the current history list.
// Called once on page load with empty option text, then again after fetch.
function buildOptions(select, history, previews) {
  const prev = select.value; // preserve selection across rebuilds
  // Keep the placeholder as first option
  select.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '— history —';
  select.appendChild(placeholder);

  for (const id of history) {
    const opt = document.createElement('option');
    opt.value = `${BASE_URL}/${id}`;
    const preview = previews.get(id);
    opt.textContent = preview
      ? `${id}  ${preview}`
      : id;
    select.appendChild(opt);
  }

  // Restore selection if still valid
  if (prev) select.value = prev;
}

// ── Main init ────────────────────────────────────────────────────────────────

export function initHistoryDropdown(select) {
  if (!select) return;

  const history = getHistory();

  // Immediately render IDs (no text yet)
  const previews = new Map();
  buildOptions(select, history, previews);

  // Navigate when the user picks an entry
  select.addEventListener('change', () => {
    const url = select.value;
    if (url) window.location.href = url;
  });

  if (history.length === 0) return;

  // Fetch previews lazily — start on first mousedown/focus so they're ready
  // by the time the dropdown opens, but don't block page load.
  let fetched = false;
  async function loadPreviews() {
    if (fetched) return;
    fetched = true;
    // Fetch all in parallel
    await Promise.all(history.map(async id => {
      const preview = await fetchPreview(id);
      previews.set(id, preview);
    }));
    buildOptions(select, history, previews);
  }

  select.addEventListener('mousedown', loadPreviews, { once: false });
  select.addEventListener('focus',     loadPreviews, { once: false });

  // Also kick off in the background after a short idle so repeat openers
  // already have text.
  if ('requestIdleCallback' in window) {
    requestIdleCallback(loadPreviews, { timeout: 2000 });
  } else {
    setTimeout(loadPreviews, 1500);
  }
}
