// Copy-to-clipboard helpers.
//
// Only copying is offered, not a "paste from clipboard" button: Firefox blocks
// navigator.clipboard.readText() for page scripts, so such a button would be
// dead there. Ctrl/Cmd+V already works and editor.js normalises what lands.

const DONE_MS = 1400;

async function write(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or a denied permission prompt.
    return legacyWrite(text);
  }
}

function legacyWrite(text) {
  const scratch = document.createElement('textarea');
  scratch.value = text;
  scratch.setAttribute('readonly', '');
  scratch.style.position = 'fixed';
  scratch.style.top = '-1000px';
  document.body.appendChild(scratch);
  scratch.select();

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }

  scratch.remove();
  return copied;
}

// `getText` may return a string or a promise of one, so a button can fetch
// what it copies (the markdown view holds rendered HTML, not the source).
export function attachCopy(button, getText) {
  if (!button) return;

  const original = button.textContent;
  let resetting;

  button.addEventListener('click', async () => {
    let ok = false;
    try {
      const text = await getText();
      ok = typeof text === 'string' && text.length > 0 && await write(text);
    } catch {
      ok = false;
    }

    button.textContent = ok ? 'copied' : 'failed';
    button.classList.toggle('is-done', ok);
    clearTimeout(resetting);
    resetting = setTimeout(() => {
      button.textContent = original;
      button.classList.remove('is-done');
    }, DONE_MS);
  });
}
