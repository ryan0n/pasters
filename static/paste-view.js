import { CodeJar } from "https://cdn.jsdelivr.net/npm/codejar@4.3.0/dist/codejar.min.js";
import { initHistoryDropdown, recordPaste } from './history.js';

const MIN_RELEVANCE = 3;

// Record this paste visit and init the history dropdown
{
  // The paste ID is the first path segment, e.g. /aB3xZ or /aB3xZ.md
  const match = window.location.pathname.match(/^\/([^/]+)$/);
  if (match) recordPaste(match[1]);
}
initHistoryDropdown(document.getElementById('history-select'));

const textarea = document.getElementById('paste-content');
if (textarea && window.hljs) {
  const badge = document.getElementById('lang-badge');

  const editor = document.createElement('div');
  editor.className = 'cj-editor hljs';
  editor.setAttribute('spellcheck', 'false');
  editor.setAttribute('autocapitalize', 'off');
  editor.setAttribute('autocorrect', 'off');
  editor.textContent = textarea.value;
  textarea.style.display = 'none';
  textarea.parentNode.insertBefore(editor, textarea);

  const highlight = (el) => {
    const result = window.hljs.highlightAuto(el.textContent || '');
    el.innerHTML = result.value;
    if (badge) {
      if (result.language && result.relevance >= MIN_RELEVANCE) {
        badge.innerHTML =
          `<span class="lang-name">${result.language}</span> ` +
          `<span class="lang-conf">(${Math.round(result.relevance)})</span>`;
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }
  };

  CodeJar(editor, highlight, {
    tab: '  ',
    catchTab: true,
    preserveIdent: true,
    addClosing: true,
    history: true,
    spellcheck: false,
  });

  highlight(editor);
}
