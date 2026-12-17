import { CodeJar } from "https://cdn.jsdelivr.net/npm/codejar@4.3.0/dist/codejar.min.js";
import { initHistoryDropdown, recordPaste, initDeleteButton } from './history.js';
import { detectLanguage, extForLanguage, LANG_TO_EXT } from './lang-detect.js';
import { initLangPicker, languageForExt, ensureLanguage } from './lang-picker.js';
import { attachCopy } from './clipboard.js';

// An extension is only a rendering hint — every extension serves the same
// bytes — so switching one is a re-highlight plus a URL rewrite, not a reload.
const isMarkdown = ext => ext === 'md' || ext === 'mdown' || ext === 'markdown';

// Record this paste visit and init the history dropdown
{
  // The paste ID is the first path segment, e.g. /aB3xZ or /aB3xZ.md
  const match = window.location.pathname.match(/^\/([^/]+)$/);
  if (match) {
    recordPaste(match[1]);
    initDeleteButton(document.getElementById('delete-paste'), match[1]);
  }
}
initHistoryDropdown(document.getElementById('history-select'));
attachCopy(document.getElementById('copy-link'), () => window.location.href.split('#')[0]);

const textarea = document.getElementById('paste-content');
if (textarea && window.hljs) {
  attachCopy(document.getElementById('copy-text'), () => textarea.value);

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
  let language = languageForExt(ext) ?? detectLanguage(window.hljs, textarea.value).language;

  const highlight = (el) => {
    // Most grammars are fetched on demand, so one may not be registered yet;
    // render as plaintext until it arrives rather than throwing.
    const usable = window.hljs.getLanguage(language) ? language : 'plaintext';
    el.innerHTML = window.hljs.highlight(el.textContent || '', {
      language: usable,
      ignoreIllegals: true,
    }).value;
  };

  // Re-render once the grammar lands, if it wasn't already bundled.
  const applyLanguage = () => {
    highlight(editor);
    ensureLanguage(language).then(ready => ready && highlight(editor));
  };

  CodeJar(editor, highlight, {
    tab: '  ',
    catchTab: true,
    preserveIdent: true,
    addClosing: true,
    history: true,
    spellcheck: false,
  });

  applyLanguage();

  // The same picker as the create page, re-highlighting in place.
  const picker = document.getElementById('ext');
  if (picker) {
    initLangPicker(picker);

    const baseId = window.location.pathname.slice(1).split('.')[0];
    let programmatic = false;

    const select = (value) => {
      if (picker.value === value) return;
      programmatic = true;
      picker.value = value;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      programmatic = false;
    };

    // Reflect what is actually on screen, not just what the URL claimed.
    select(LANG_TO_EXT[language] ?? (picker.value || 'auto'));

    picker.addEventListener('change', () => {
      if (programmatic) return;

      const choice = picker.value;
      const current = window.location.pathname.match(/\.([^./]+)$/)?.[1] ?? '';
      if (choice === current) return;

      const resolved = choice === 'auto'
        ? extForLanguage(detectLanguage(window.hljs, textarea.value).language, textarea.value)
        : choice;

      // Markdown is rendered server-side, so crossing that line needs a load.
      if (isMarkdown(resolved) !== isMarkdown(current)) {
        window.location.href = `/${baseId}.${resolved}`;
        return;
      }

      language = languageForExt(resolved) ?? 'plaintext';
      applyLanguage();
      window.history.replaceState(null, '', `/${baseId}.${resolved}`);
      if (choice === 'auto') select(resolved);
    });
  }
}
