// A stand-in for the highlight.js bundle. The picker builds its language list
// from the committed hljs-languages.js index rather than from hljs itself, so
// the only thing tests need from hljs is which grammars are registered —
// exactly what lazy loading turns on. No network, no vendored bundle.
export function fakeHljs(registered = ['python', 'markdown', 'plaintext', 'bash']) {
  const langs = new Map(registered.map(n => [n, { name: n, aliases: [] }]));
  return {
    listLanguages: () => [...langs.keys()],
    getLanguage: n => langs.get(n),
    register: (n, def = { name: n, aliases: [] }) => langs.set(n, def),
    highlight: (code, { language }) => ({ value: `<${language}>${code}` }),
  };
}

// Stands in for the CDN: when lang-picker appends a <script>, register the
// language and fire onload, the way a real fetch would.
export function interceptScriptLoads(dom, hljs, { fail = [] } = {}) {
  const loaded = [];
  const original = dom.window.HTMLHeadElement.prototype.appendChild;

  dom.window.HTMLHeadElement.prototype.appendChild = function (node) {
    if (node.tagName !== 'SCRIPT' || !node.src) return original.call(this, node);

    const name = decodeURIComponent(node.src.split('/').pop().replace('.min.js', ''));
    loaded.push(name);
    setTimeout(() => (fail.includes(name) ? node.onerror() : (hljs.register(name), node.onload())), 0);
    return node;
  };

  return loaded;
}
