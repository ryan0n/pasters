// Live markdown preview beside the editor.
//
// The HTML comes from the server's own comrak renderer via POST /preview, so
// the preview is exactly what the paste page will show. A JavaScript markdown
// library would be a second implementation to keep in sync, and none of them
// match the extensions we enable (footnotes, superscript, front matter...), so
// the preview would quietly disagree with the real thing.

const DEBOUNCE_MS = 300;

export function initPreview({ editor, toggle, getText }) {
  const noop = { setAvailable() {}, refresh() {} };
  if (!editor || !getText) return noop;

  const split = document.createElement('div');
  split.className = 'editor-split';
  editor.parentNode.insertBefore(split, editor);
  split.appendChild(editor);

  const pane = document.createElement('div');
  pane.className = 'markdown-preview markdown-body';
  split.appendChild(pane);

  let available = false;   // the paste is markdown
  let on = false;
  let chosen = false;      // the user worked the toggle; stop deciding for them
  let timer;
  let inflight;
  let rendered = null;     // text of the last successful render
  let line = null;         // caret line at the last edit we acted on

  async function render() {
    const text = getText();
    if (text === rendered) return;

    if (!text.trim()) {
      pane.innerHTML = '';
      rendered = text;
      return;
    }

    inflight?.abort();
    const controller = new AbortController();
    inflight = controller;

    try {
      const res = await fetch('/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: text,
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(res.status);
      pane.innerHTML = await res.text();
      rendered = text;
    } catch (e) {
      // A superseded request is normal; anything else leaves the last render
      // in place rather than blanking the pane.
      if (e.name !== 'AbortError') console.debug('preview failed:', e);
    }
  }

  function scheduleRender() {
    if (!on) return;
    clearTimeout(timer);
    timer = setTimeout(render, DEBOUNCE_MS);
  }

  function apply() {
    split.classList.toggle('is-split', on);
    if (toggle) {
      toggle.hidden = !available;
      toggle.setAttribute('aria-pressed', String(on));
      toggle.classList.toggle('is-on', on);
    }
    if (on) render();
  }

  toggle?.addEventListener('click', () => {
    chosen = true;
    on = !on;
    apply();
  });

  return {
    // Markdown turns the preview on by default; picking another language hides
    // it. Once the user has toggled it themselves, their choice sticks.
    setAvailable(isMarkdown) {
      const next = Boolean(isMarkdown);
      if (next === available) return;

      available = next;
      if (!available) on = false;
      else if (!chosen) on = true;
      apply();
    },

    refresh: scheduleRender,

    // Called on every edit with the caret's line number. Re-rendering on each
    // keystroke is too eager — a half-typed line is noise — so the preview
    // waits until the caret leaves the line it was working on. `refresh()` on
    // blur covers finishing a paste without moving off the line.
    noteEdit(caretLine) {
      const moved = line !== null && caretLine !== line;
      line = caretLine;
      if (moved) scheduleRender();
    },
  };
}
