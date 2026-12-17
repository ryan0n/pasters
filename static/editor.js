// Progressive enhancement for the "create paste" form: turns the plain
// <textarea> into a CodeJar editor with highlight.js syntax highlighting,
// best-guess language detection, and IDE-style keys (Tab / Shift+Tab to
// indent/unindent, auto-indent, bracket closing, undo/redo).
//
// Phase 1: purely cosmetic. Detection only colors the editor; it does NOT
// touch the `ext` <select> or the backend. The form still POSTs the same
// `content` field, so server behavior is unchanged. If the CDN or JS fails,
// the original textarea is left in place (graceful degradation).
//
// Phase 2: when the `ext` <select> is set to "auto", lang-detect.js makes a
// best-guess at the language on form submit, which is then
// resolved to a file extension and swapped in before the POST so the backend
// always receives a concrete extension value.
import { CodeJar } from "https://cdn.jsdelivr.net/npm/codejar@4.3.0/dist/codejar.min.js";
import { initHistoryDropdown, recordDeleteToken, restoreExpiryChoice } from './history.js';
import { detectLanguage, extForLanguage } from './lang-detect.js';
import { initLangPicker } from './lang-picker.js';
import { initPreview } from './markdown-preview.js';

// Init history dropdown on index page
initHistoryDropdown(document.getElementById('history-select'));
restoreExpiryChoice(document.getElementById('expires'));
initLangPicker(document.getElementById('ext'));

const textarea = document.querySelector('.form-container textarea[name="content"]');

if (textarea && window.hljs) {
  const form = textarea.closest('form');

  // Build the editor element where the textarea was, then hide the textarea.
  const editor = document.createElement('div');
  editor.className = 'cj-editor hljs';
  editor.setAttribute('spellcheck', 'false');
  editor.setAttribute('autocapitalize', 'off');
  editor.setAttribute('autocorrect', 'off');
  editor.textContent = textarea.value;
  textarea.style.display = 'none';
  textarea.parentNode.insertBefore(editor, textarea);


  
  // Detection runs debounced (see redetect below); keystrokes only re-highlight
  // with the last detected language.
  let detected = { language: 'plaintext' };
  const highlight = (el) => {
    el.innerHTML = window.hljs.highlight(el.textContent || '', {
      language: detected.language,
      ignoreIllegals: true,
    }).value;
  };

  const jar = CodeJar(editor, highlight, {
    tab: '  ',          // insert 2 spaces instead of a literal tab
    catchTab: true,     // Tab indents, Shift+Tab unindents the selection
    preserveIdent: true,
    addClosing: false,   // auto-close brackets/quotes
    history: true,      // Ctrl+Z / Ctrl+Y
    spellcheck: false,
    moveToNewLine: /(?!)/, // a pattern that never matches: CodeJar calls .test() on it
  });

  // Live markdown preview, rendered server-side so it matches the paste page.
  const preview = initPreview({
    editor,
    toggle: document.getElementById('preview-toggle'),
    getText: () => jar.toString(),
  });


  
  // Remove the common leading indentation from every line.
  // Handles tabs/spaces, ignores blank lines when computing the minimum.
  function dedent(text) {
    // Normalize newlines so the math is consistent.
    const lines = text.replace(/\r\n?/g, '\n').split('\n');

    let min = Infinity;
    for (const line of lines) {
      if (line.trim() === '') continue;        // skip blank lines
      const indent = line.match(/^[ \t]*/)[0].length;
      if (indent < min) min = indent;
      if (min === 0) break;                     // can't do better than 0
    }

    if (!isFinite(min) || min === 0) return text; // nothing to strip

    return lines
      .map(line => (line.trim() === '' ? '' : line.slice(min)))
      .join('\n');
  }

  function normalizePaste(text, tabWidth = 2) {
    text = text.replace(/\r\n?/g, '\n');

    // Expand leading tabs to spaces so dedent math is uniform.
    text = text.split('\n').map(line => {
      const lead = line.match(/^[ \t]*/)[0];
      const expanded = lead.replace(/\t/g, ' '.repeat(tabWidth));
      return expanded + line.slice(lead.length);
    }).join('\n');

    text = dedent(text);

    // Strip trailing whitespace on each line.
    return text.split('\n').map(l => l.replace(/[ \t]+$/, '')).join('\n');
  }


  editor.addEventListener('paste', (e) => {
    const pasted = e.clipboardData?.getData('text/plain');
    if (!pasted) return;

    const cleaned = normalizePaste(pasted);

    // Only intervene if we actually changed something.
    if (cleaned === pasted) return;

    e.preventDefault();
    e.stopImmediatePropagation();   // block CodeJar's own paste handler

    // Read current text + caret, splice the cleaned text in, then let
    // CodeJar re-render. This keeps newlines intact (execCommand mangles them).
    const current = jar.toString();              // CodeJar's source of truth
    const pos = jar.save();                       // { start, end } caret offsets

    const next =
      current.slice(0, pos.start) + cleaned + current.slice(pos.end);

    jar.updateCode(next);

    // Put the caret right after the inserted block.
    const caret = pos.start + cleaned.length;
    jar.restore({ start: caret, end: caret });
  }, true);  // capture = true so we run before CodeJar




  const extSelect = form?.querySelector('select[name="ext"]');
  const pickerToggle = form?.querySelector('.picker-toggle');

  // "auto" is a mode rather than a value: while it is on, detection selects
  // the language in the dropdown itself, so there is one place to look instead
  // of a separate badge. Choosing a language turns the mode off; choosing
  // "auto" again turns it back on.
  let autoMode = !extSelect || extSelect.value === 'auto';
  let programmatic = false;

  const hasOption = value => [...extSelect.options].some(o => o.value === value);

  const setExt = (value) => {
    if (!extSelect || extSelect.value === value) return;
    programmatic = true;
    extSelect.value = value;
    extSelect.dispatchEvent(new Event('change', { bubbles: true }));
    programmatic = false;
  };

  const reflectDetection = () => {
    if (!extSelect || !autoMode) return;

    const code = jar.toString();
    if (!code.trim()) {
      setExt('auto');
    } else {
      const ext = extForLanguage(detected.language, code);
      setExt(hasOption(ext) ? ext : 'auto');
    }

    if (pickerToggle) {
      pickerToggle.title = 'detected from the paste — choose a language to override';
    }
  };

  const redetect = () => {
    const previous = detected.language;
    detected = detectLanguage(window.hljs, jar.toString());
    console.debug(`lang-detect: ${detected.language} (${detected.why})`);
    if (detected.language !== previous) {
      const focused = document.activeElement === editor;
      const pos = focused && jar.save();
      highlight(editor);
      if (focused) jar.restore(pos);
    }
    reflectDetection();
  };

  // Keep the hidden textarea in sync so the existing form POST is unchanged.
  let t;
  // Which line the caret sits on, so the preview can hold off until it moves.
  const caretLine = () => {
    const at = jar.save().start;
    return jar.toString().slice(0, at).split('\n').length;
  };

  jar.onUpdate((code) => {
    textarea.value = code;
    preview.noteEdit(caretLine());
    clearTimeout(t);
    t = setTimeout(redetect, 250);
  });

  // Finishing on the line you started on still refreshes, on the way out.
  editor.addEventListener('blur', () => preview.refresh());

  // Runs for programmatic changes too, so auto-detecting markdown opens the
  // preview just as picking it by hand does.
  const syncPreview = () => preview.setAvailable(extSelect?.value === 'md');
  extSelect?.addEventListener('change', syncPreview);
  syncPreview();

  // A manual choice wins until the user switches back to "auto".
  extSelect?.addEventListener('change', () => {
    if (programmatic) return;
    autoMode = extSelect.value === 'auto';
    if (pickerToggle) pickerToggle.title = autoMode ? '' : 'chosen manually';
    if (autoMode) reflectDetection();
  });

  // We dropped the HTML `required` attribute (a hidden required field throws
  // "not focusable" on submit), so guard empty pastes here instead.
  if (form) {
    form.addEventListener('submit', async (e) => {
      textarea.value = editor.textContent || '';
      if (textarea.value.trim().length === 0) {
        e.preventDefault();
        editor.focus();
        return;
      }

      // If the user left the extension dropdown on "auto", detect the language
      // and POST the result in a separate field. The `ext` select stays as
      // "auto" so the backend knows the user's original intent; the backend
      // uses `auto_resolved_ext` only when `ext` is "auto".
      if (extSelect && extSelect.value === 'auto') {
        const code = textarea.value;
        const ext = extForLanguage(detectLanguage(window.hljs, code).language, code);
        let hidden = form.querySelector('input[name="auto_resolved_ext"]');
        if (!hidden) {
          hidden = document.createElement('input');
          hidden.type = 'hidden';
          hidden.name = 'auto_resolved_ext';
          form.appendChild(hidden);
        }
        hidden.value = ext;
      }

      // Submit over fetch so the delete token in the response can be stored
      // before navigating. `form.submit()` bypasses this listener, so any
      // failure falls back to the plain POST with no risk of looping.
      e.preventDefault();
      try {
        const body = new URLSearchParams(new FormData(form));
        const res = await fetch('/web?json=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        });
        if (!res.ok) throw new Error(res.status);
        const { path, delete_token } = await res.json();
        recordDeleteToken(path, delete_token);
        window.location.href = `/${path}`;
      } catch {
        form.submit();
      }
    });
  }
}