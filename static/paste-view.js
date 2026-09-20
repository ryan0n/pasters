import { CodeJar } from "https://cdn.jsdelivr.net/npm/codejar@4.3.0/dist/codejar.min.js";
import { initHistoryDropdown, recordPaste } from './history.js';
import { detectLanguage } from './lang-detect.js';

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

  // The URL's extension wins when hljs knows it, so a wrong guess can be fixed
  // by editing the URL; otherwise detect once from the content.
  const ext = window.location.pathname.match(/\.([^./]+)$/)?.[1];
  const language = ext && window.hljs.getLanguage(ext)
    ? ext
    : detectLanguage(window.hljs, textarea.value).language;

  const highlight = (el) => {
    el.innerHTML = window.hljs.highlight(el.textContent || '', {
      language,
      ignoreIllegals: true,
    }).value;
  };

  if (badge) {
    badge.innerHTML = `<span class="lang-name">${window.hljs.getLanguage(language).name}</span>`;
    badge.hidden = false;
  }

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
