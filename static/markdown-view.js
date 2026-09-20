import { initHistoryDropdown, recordPaste, initDeleteButton } from './history.js';
import { initLangPicker } from './lang-picker.js';
import { attachCopy } from './clipboard.js';

// Record this paste visit (path is e.g. /abc123.md or /abc123)
const match = window.location.pathname.match(/^\/([^/]+)$/);
if (match) {
  recordPaste(match[1]);
  initDeleteButton(document.getElementById('delete-paste'), match[1]);
}

initHistoryDropdown(document.getElementById('history-select'));

const rawId = window.location.pathname.slice(1).split('.')[0];
attachCopy(document.getElementById('copy-link'), () => window.location.href.split('#')[0]);
attachCopy(document.getElementById('copy-text'), async () => {
  // The page shows rendered HTML; the markdown source lives at the raw URL.
  const res = await fetch(`${window.location.origin}/${rawId}`, {
    headers: { 'Accept': 'text/plain' },
  });
  return res.ok ? res.text() : '';
});

// Markdown is rendered server-side, so any change here is a navigation.
const picker = document.getElementById('ext');
if (picker) {
  initLangPicker(picker);
  const baseId = window.location.pathname.slice(1).split('.')[0];
  picker.addEventListener('change', () => {
    window.location.href = `/${baseId}.${picker.value}`;
  });
}
