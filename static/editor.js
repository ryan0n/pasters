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
// Phase 2: when the `ext` <select> is set to "auto", hljs.highlightAuto()
// is used to make a best-guess at the language on form submit, which is then
// resolved to a file extension and swapped in before the POST so the backend
// always receives a concrete extension value.
import { CodeJar } from "https://cdn.jsdelivr.net/npm/codejar@4.3.0/dist/codejar.min.js";
import { initHistoryDropdown } from './history.js';

// Init history dropdown on index page
initHistoryDropdown(document.getElementById('history-select'));

const MIN_RELEVANCE = .5

// Map hljs internal language names → file extensions.
const HLJS_LANG_TO_EXT = {
  // A
  abnf:             'abnf',
  accesslog:        'log',
  actionscript:     'as',
  ada:              'adb',
  angelscript:      'as',
  apache:           'conf',
  applescript:      'applescript',
  arcade:           'arcade',
  arduino:          'ino',
  armasm:           'asm',
  asciidoc:         'adoc',
  aspectj:          'aj',
  autohotkey:       'ahk',
  autoit:           'au3',
  avrasm:           'asm',

  // B
  bash:             'sh',
  basic:            'bas',
  bnf:              'bnf',

  // C
  c:                'c',
  cal:              'cal',
  capnproto:        'capnp',
  ceylon:           'ceylon',
  clean:            'icl',
  clojure:          'clj',
  'clojure-repl':   'clj',
  cmake:            'cmake',
  coffeescript:     'coffee',
  coq:              'v',
  cos:              'cos',
  cpp:              'cpp',
  'c++':            'cpp',
  crmsh:            'crm',
  crystal:          'cr',
  csharp:           'cs',
  cs:               'cs',
  csp:              'csp',
  css:              'css',

  // D
  d:                'd',
  dart:             'dart',
  delphi:           'pas',
  diff:             'diff',
  django:           'html',
  dns:              'zone',
  dockerfile:       'dockerfile',
  dos:              'bat',
  dsconfig:         'dsconfig',
  dts:              'dts',
  dust:             'dust',

  // E
  ebnf:             'ebnf',
  elixir:           'ex',
  elm:              'elm',
  erb:              'erb',
  erlang:           'erl',
  'erlang-repl':    'erl',
  excel:            'xlsx',

  // F
  fix:              'fix',
  flix:             'flix',
  fortran:          'f90',
  fsharp:           'fs',

  // G
  gams:             'gms',
  gauss:            'gss',
  gcode:            'gco',
  gherkin:          'feature',
  glsl:             'glsl',
  gml:              'gml',
  go:               'go',
  golo:             'golo',
  gradle:           'gradle',
  groovy:           'groovy',

  // H
  haml:             'haml',
  handlebars:       'hbs',
  haskell:          'hs',
  haxe:             'hx',
  hsp:              'hsp',
  http:             'http',
  hy:               'hy',

  // I
  inform7:          'ni',
  ini:              'ini',
  irpf90:           'f90',
  isbl:             'isbl',

  // J
  java:             'java',
  javascript:       'js',
  'js':             'js',
  'jboss-cli':        'cli',
  json:             'json',
  julia:            'jl',
  'julia-repl':     'jl',

  // K
  kotlin:           'kt',

  // L
  lasso:            'lasso',
  latex:            'tex',
  ldif:             'ldif',
  leaf:             'leaf',
  less:             'less',
  lisp:             'lisp',
  livecodeserver:   'lc',
  livescript:       'ls',
  llvm:             'll',
  lsl:              'lsl',
  lua:              'lua',

  // M
  makefile:         'mk',
  markdown:         'md',
  mathematica:      'nb',
  matlab:           'matlab',
  maxima:           'mac',
  mel:              'mel',
  mercury:          'm',
  mipsasm:          'asm',
  mizar:            'miz',
  mojolicious:      'ep',
  monkey:           'monkey',
  moonscript:       'moon',

  // N
  n1ql:             'n1ql',
  nginx:            'conf',
  nim:              'nim',
  nix:              'nix',
  nsis:             'nsi',

  // O
  objectivec:       'm',
  objc:             'm',
  ocaml:            'ml',
  openscad:         'scad',
  oxygene:          'oxygene',

  // P
  parser3:          'p',
  perl:             'pl',
  pf:               'pf',
  pgsql:            'sql',
  php:              'php',
  'php-template':   'php',
  plaintext:        'txt',
  text:             'txt',
  pony:             'pony',
  powershell:       'ps1',
  processing:       'pde',
  profile:          'profile',
  prolog:           'pl',
  properties:       'properties',
  protobuf:         'proto',
  puppet:           'pp',
  purebasic:        'pb',
  python:           'py',
  'python-repl':    'py',

  // Q
  q:                'q',
  qml:              'qml',

  // R
  r:                'r',
  reasonml:         're',
  rib:              'rib',
  roboconf:         'graph',
  routeros:         'rsc',
  rsl:              'rsl',
  ruby:             'rb',
  ruleslanguage:    'rule',
  rust:             'rs',

  // S
  sas:              'sas',
  scala:            'scala',
  scheme:           'scm',
  scilab:           'sci',
  scss:             'scss',
  shell:            'sh',
  smali:            'smali',
  smalltalk:        'st',
  sml:              'sml',
  sqf:              'sqf',
  sql:              'sql',
  stan:             'stan',
  stata:            'do',
  step21:           'stp',
  stylus:           'styl',
  subunit:          'subunit',
  swift:            'swift',

  // T
  taggerscript:     'tag',
  tap:              'tap',
  tcl:              'tcl',
  tex:              'tex',
  thrift:           'thrift',
  tp:               'tp',
  twig:             'twig',
  typescript:       'ts',
  ts:               'ts',

  // V
  vala:             'vala',
  vbnet:            'vb',
  'vb.net':         'vb',
  vbscript:         'vbs',
  'vbscript-html':  'vbs',
  verilog:          'v',
  vhdl:             'vhd',
  vim:              'vim',

  // W
  wasm:             'wat',

  // X
  x86asm:           'asm',
  xl:               'xl',
  xml:              'xml',
  html:             'html',
  xquery:           'xq',

  // Y
  yaml:             'yml',
  yml:              'yml',

  // Z
  zephir:           'zep',
};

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


  
  // Re-highlight on every change. highlightAuto guesses across the bundled
  // languages (covers code + config/markup: json, yaml, ini, xml, bash, ...).
  const highlight = (el) => {
    el.innerHTML = window.hljs.highlightAuto(el.textContent || '').value;
  };

  const jar = CodeJar(editor, highlight, {
    tab: '  ',          // insert 2 spaces instead of a literal tab
    catchTab: true,     // Tab indents, Shift+Tab unindents the selection
    preserveIdent: true,
    addClosing: false,   // auto-close brackets/quotes
    history: true,      // Ctrl+Z / Ctrl+Y
    spellcheck: false,
    moveToNewLine: false,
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




  const langBadge = form?.querySelector('#lang-badge');

  // reusable updater
  const updateBadge = (code) => {
    if (!langBadge) return;

    // only show badge when ext is "auto" — otherwise it's irrelevant
    const extSelect = form?.querySelector('select[name="ext"]');
    if (extSelect && extSelect.value !== 'auto') {
      langBadge.hidden = true;
      return;
    }

    const result = window.hljs.highlightAuto(code);
    let lang = 'txt';
    let relevance = MIN_RELEVANCE - .1;
    if (result.language && result.relevance >= MIN_RELEVANCE) {
      lang = result.language;
      relevance = result.relevance;
    }
    langBadge.innerHTML =
      `<span class="lang-name">${lang}</span> ` +
      `<span class="lang-conf">(${Math.round(relevance)})</span>`;
    langBadge.hidden = false;

    console.log('hljs guess: ' + result?.language + ', relevance: ' + result?.relevance);
    if (result.secondBest) {
      console.log('hljs guess2: ' + result.secondBest?.language + ', relevance: ' + result.secondBest?.relevance);
    }    
  };


  // Keep the hidden textarea in sync so the existing form POST is unchanged.
  let t;
  jar.onUpdate((code) => { 
    textarea.value = code; 
    clearTimeout(t);
    t = setTimeout(() => updateBadge(code), 250);
  });



  // also refresh when the user toggles the ext dropdown
  form?.querySelector('select[name="ext"]')
    ?.addEventListener('change', () => updateBadge(editor.textContent || ''));

  // We dropped the HTML `required` attribute (a hidden required field throws
  // "not focusable" on submit), so guard empty pastes here instead.
  if (form) {
    form.addEventListener('submit', (e) => {
      textarea.value = editor.textContent || '';
      if (textarea.value.trim().length === 0) {
        e.preventDefault();
        editor.focus();
        return;
      }

      // If the user left the extension dropdown on "auto", detect the language
      // via hljs and POST the result in a separate field. The `ext` select
      // stays as "auto" so the backend knows the user's original intent; the
      // backend uses `auto_resolved_ext` only when `ext` is "auto".
      const extSelect = form.querySelector('select[name="ext"]');
      if (extSelect && extSelect.value === 'auto') {
        const code = textarea.value;
        const result = window.hljs.highlightAuto(code);

        let lang = 'txt';
        let relevance = MIN_RELEVANCE - .1;
        if (result.language && result.relevance >= MIN_RELEVANCE) {
          lang = result.language;
          relevance = result.relevance;
        }
        lang = lang.toLowerCase();

        const ext = HLJS_LANG_TO_EXT[lang] ?? lang;
        if (ext) {
          let hidden = form.querySelector('input[name="auto_resolved_ext"]');
          if (!hidden) {
            hidden = document.createElement('input');
            hidden.type = 'hidden';
            hidden.name = 'auto_resolved_ext';
            form.appendChild(hidden);
          }
          hidden.value = ext;
        }
      }
    });
  }
}