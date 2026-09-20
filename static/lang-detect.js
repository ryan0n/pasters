// Paste language detection for the web editor. hljs auto-detection alone
// guesses poorly on pastes (see md/md/20260919_fix_lang_detection.md), so JSON
// and markdown are recognised structurally first, then hljs picks among
// AUTO_LANGUAGES, and implausible or prose-like results fall back to plain text.

// Left out on purpose: markdown (detected structurally), c (cpp covers it),
// and grammars that mostly win on text that isn't theirs: php-template (ties
// xml on all HTML), vbnet (English words are its keywords), shell (any "#" or
// ">" line is a prompt), less, objectivec, graphql, wasm.
export const AUTO_LANGUAGES = [
  'bash', 'cpp', 'csharp', 'css', 'diff', 'go', 'ini', 'java', 'javascript',
  'json', 'kotlin', 'lua', 'makefile', 'perl', 'php', 'python', 'python-repl',
  'r', 'ruby', 'rust', 'scss', 'sql', 'swift', 'typescript', 'xml', 'yaml',
];

export const LANG_TO_EXT = {
  bash: 'sh', cpp: 'cpp', csharp: 'cs', css: 'css', diff: 'diff', go: 'go',
  ini: 'ini', java: 'java', javascript: 'js', json: 'json', kotlin: 'kt',
  lua: 'lua', makefile: 'mk', markdown: 'md', perl: 'pl', php: 'php',
  plaintext: 'txt', python: 'py', 'python-repl': 'py', r: 'r', ruby: 'rb',
  rust: 'rs', scss: 'scss', sql: 'sql', swift: 'swift', typescript: 'ts',
  xml: 'xml', yaml: 'yml',
  // Remaining languages in the hljs common bundle, so the picker can offer
  // a sensible extension for every one of them.
  c: 'c', graphql: 'graphql', less: 'less', objectivec: 'm',
  'php-template': 'php', shell: 'sh', vbnet: 'vb', wasm: 'wat',
};

// hljs relevance is an unbounded sum of keyword/pattern hits, not a confidence.
const MIN_RELEVANCE = 5;
const DETECT_LIMIT = 20000;
const SHORT_LINES = 5;

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^`]*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const MD_HEADING = /^ {0,3}#{1,6}[ \t]+\S/;
const MD_LIST = /^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+\S/;
const MD_TASK = /^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+\S/;
const MD_QUOTE = /^ {0,3}>[ \t]?\S/;
const MD_REF_DEF = /^ {0,3}\[[^\]\n]+\]:[ \t]+\S/;
const MD_TABLE_SEP = /^ {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/;
const MD_LINK = /!?\[[^\]\n]+\]\((?:https?:\/\/|mailto:|\.{0,2}\/|#)[^)\s]*(?:[ \t]+"[^"\n]*")?\)/g;
const MD_BOLD = /(?:^|[\s(])\*\*(?=\S)[^*\n]*?\S\*\*(?=$|[\s).,:;!?])/;
const MD_CODE_SPAN = /(?:^|[^`\w])`[^`\n]+`(?![`\w])/;
const KEY_VALUE = /^\s*(?:- )?[\w.-]+:(?:\s|$)/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*|--|#|;|<!--)/;
const PROSE_WORD = /\b(?:the|a|an|and|to|of|in|is|are|was|for|on|with|it|that|this|you|we|be|if|or|at|as|by|from|but|not|can|will|have|has|your|our|my|i)\b/i;
const CODE_LINE = [
  /[;{}([]\s*$/,
  /^\s*(?:[})\]]|<\/)/,
  /==|!=|=>|->|::|&&|\|\||\+=|-=|\+\+|:=/,
  /[A-Za-z_$][\w$.]*\((?!\s)/,
  /^\s*[A-Za-z_$][\w$.[\]'"]*\s*=\s*\S/,
  /^\s*(?:def|class|import|from|return|if|elif|else|for|while|function|const|let|var|fn|pub|use|package|func|public|private|protected|static|struct|impl|enum|interface|module|require|my|sub|local|echo|export|fi|done|then|do|end|try|except|catch|finally|switch|case|#include|#define|#!)\b/,
];

const isCodeLine = line => CODE_LINE.some(re => re.test(line.replace(MD_LINK, 'x')));

function isProse(line) {
  if (COMMENT.test(line)) return false;
  const words = line.match(/[A-Za-z][A-Za-z'-]*/g) || [];
  const chars = line.replace(/\s/g, '').length;
  if (words.length < 5 || words.join('').length / chars <= 0.7) return false;
  return PROSE_WORD.test(line) || /[.!?]["')]?\s*$/.test(line);
}

// A lone title-like "# ..." line is a heading; runs of them, or sentences,
// are code comments.
function isTitleLike(line) {
  const text = line.replace(/^ {0,3}#{1,6}[ \t]+/, '').trim();
  return text.split(/\s+/).length <= 12 && !/[.,;]$/.test(text);
}

// Tallies markdown constructs, code-like, prose and key:value lines outside
// fenced code blocks (and outside a leading front matter block).
export function textFeatures(text) {
  const f = { fences: 0, nonEmpty: 0, codeLines: 0, keyLines: 0, proseLines: 0, headings: 0, kinds: new Set() };
  let lines = text.split('\n');
  const frontMatterEnd = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  if (frontMatterEnd > 0 && frontMatterEnd <= 30) lines = lines.slice(frontMatterEnd + 1);

  const outside = [];
  let fence = null;
  for (const line of lines) {
    if (fence) {
      const close = line.match(FENCE_CLOSE);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        f.fences++;
        fence = null;
      }
      outside.push('');
      continue;
    }
    const open = line.match(FENCE_OPEN);
    if (open && !(open[1][0] === '~' && open[2].includes('~'))) {
      fence = open[1];
      outside.push('');
      continue;
    }
    outside.push(line);
  }
  if (f.fences) f.kinds.add('fence');

  const joined = outside.join('\n');
  const blockComments = joined.includes('/*') && joined.includes('*/');
  const hashy = outside.map(l => MD_HEADING.test(l));
  for (let i = 0; i < outside.length; i++) {
    const line = outside[i];
    if (!line.trim()) continue;
    f.nonEmpty++;
    if (hashy[i]) {
      if (!hashy[i - 1] && !hashy[i + 1] && isTitleLike(line)) {
        f.headings++;
        f.kinds.add('heading');
      }
      continue;
    }
    if (KEY_VALUE.test(line)) f.keyLines++;
    if (blockComments && /^\s*\*/.test(line)) continue;
    if (isProse(line)) f.proseLines++;
    if (isCodeLine(line)) f.codeLines++;
    if (MD_TABLE_SEP.test(line) && line.includes('|') && i > 0 && outside[i - 1].includes('|')) f.kinds.add('table');
    if (MD_TASK.test(line)) f.kinds.add('task');
    else if (MD_REF_DEF.test(line)) f.kinds.add('ref');
    else if (MD_LIST.test(line)) f.kinds.add('list');
    else if (MD_QUOTE.test(line)) f.kinds.add('quote');
    if (line.replace(MD_LINK, '') !== line) f.kinds.add('link');
    if (MD_BOLD.test(line)) f.kinds.add('bold');
    if (MD_CODE_SPAN.test(line)) f.kinds.add('codespan');
  }
  return f;
}

const ratio = (n, f) => n / Math.max(1, f.nonEmpty);

export function looksLikeMarkdown(f) {
  const code = ratio(f.codeLines, f);
  if (f.fences) return code < 0.5;
  if (ratio(f.keyLines, f) >= 0.3) return false;
  if (f.kinds.has('table') || f.kinds.has('task') || f.kinds.size >= 3) return code < 0.3;
  if (f.kinds.size === 2) return code < 0.2;
  // Too short to show two kinds: a heading over prose is already markdown.
  if (f.nonEmpty <= SHORT_LINES) return f.headings >= 1 && f.proseLines >= 1 && code === 0;
  return f.headings >= 2 && f.proseLines >= 2 && code < 0.1;
}

const JSON_STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const JSON_KEY_LINE = new RegExp(String.raw`^\s*${JSON_STRING}\s*:\s*\S`);
const JSON_VALUE_LINE = new RegExp(String.raw`^\s*(?:[\[\]{}]+|${JSON_STRING}|-?\d[\d.eE+-]*|true|false|null)\s*,?\s*$`);

// Whole documents and JSON Lines via JSON.parse; fragments by line shape.
export function isJson(text) {
  const t = text.trim();
  if (/^[[{]/.test(t)) {
    try { JSON.parse(t); return true; } catch { /* not a whole document */ }
  }
  const lines = t.split('\n').filter(l => l.trim());
  const jsonLines = lines.length > 1 && lines.every(l => {
    try { return /^[[{]/.test(l.trim()) && JSON.parse(l) !== undefined; } catch { return false; }
  });
  if (jsonLines) return true;
  const keys = lines.filter(l => JSON_KEY_LINE.test(l)).length;
  const shaped = lines.filter(l => JSON_KEY_LINE.test(l) || JSON_VALUE_LINE.test(l)).length;
  return lines.length >= 3 && keys >= 2 && shaped / lines.length >= 0.9;
}

// A first line that names the language settles it, the way syntect's
// first_line_match does server-side.
const DECLARATIONS = [
  [/^#!.*\bpython[\d.]*\b/, 'python'],
  [/^#!.*\bnode\b/, 'javascript'],
  [/^#!.*\bruby\b/, 'ruby'],
  [/^#!.*\bperl\b/, 'perl'],
  [/^#!.*\blua\b/, 'lua'],
  [/^#!.*\bphp\b/, 'php'],
  [/^#!.*\bRscript\b/, 'r'],
  [/^#!/, 'bash'],
  [/^\s*<\?(?:php|=)/, 'php'],
  [/^\s*<\?xml\b/, 'xml'],
  [/^\s*<!DOCTYPE\s+html\b/i, 'xml'],
  [/^\s*(?:diff --git |--- \S+\n\+\+\+ )/, 'diff'],
];

export function declaredLanguage(text) {
  const head = text.slice(0, 300);
  for (const [re, language] of DECLARATIONS) {
    if (re.test(head)) return language;
  }
  return null;
}

// Distinctive constructs, worth a bonus only for pastes too short for hljs
// relevance to mean much. Command names need a flag, path or pipe so that
// prose like "find the attached file" doesn't read as shell.
const SIGNATURES = {
  bash: /^\s*(?:sudo\s+)?(?:docker(?:-compose)?|kubectl|helm|git|npm|npx|yarn|pnpm|pip3?|cargo|go|node|python3?|systemctl|journalctl|service|apt(?:-get)?|yum|dnf|brew|curl|wget|ssh|scp|rsync|tar|zip|unzip|chmod|chown|mkdir|rm|cp|mv|ln|ls|cat|head|tail|grep|sed|awk|jq|find|xargs|ps|kill|pkill|df|du|free|zfs|zpool|ip|ping|dig|crontab|make|source|cd)\s+(?:[\w.:=-]+\s+)*(?:-{1,2}[\w-]+|[~.]?\/\S*|\S+\.\w{1,4}\b|[|>])|\$\{?\w+\}?|^\s*(?:if|for|while)\b.*;\s*(?:then|do)\b|\becho\s+["'$]/m,
  python: /^\s*(?:from\s+[\w.]+\s+)?import\s+\w|^\s*def\s+\w+\s*\(|^\s*class\s+\w+[^;{]*:\s*$|\bself\.\w|\bprint\((?!.*;\s*$)/m,
  javascript: /\bconsole\.\w+\(|^\s*(?:const|let|var)\s+\w+\s*=|=>|\brequire\(['"]|\bdocument\.\w|\bfunction\s*\w*\s*\(/m,
  typescript: /:\s*(?:string|number|boolean|void|any|unknown)\b|^\s*interface\s+\w+\s*\{|^\s*(?:export\s+)?type\s+\w+\s*=/m,
  php: /<\?(?:php|=)|->\w+\s*\(|\$\w+\s*=\s*\S/,
  sql: /\b(?:select\b[\s\S]*?\bfrom|insert\s+into|update\s+\w+\s+set|delete\s+from|create\s+(?:table|index|view|database)|alter\s+table|drop\s+(?:table|index|view))\b/i,
  css: /\{[^}]*[\w-]+\s*:\s*[^};]+;?/,
  go: /^\s*package\s+\w+|\bfunc\s+\w+\s*\(|:=/m,
  rust: /^\s*(?:pub\s+)?fn\s+\w+|\blet\s+(?:mut\s+)?\w+\s*[:=]|\bprintln!|^\s*use\s+\w+::/m,
  java: /\bpublic\s+(?:static\s+)?(?:class|void|final)\b|\bSystem\.out\./,
  csharp: /\busing\s+System\b|\bConsole\.Write|^\s*namespace\s+\w/m,
  cpp: /^\s*#include\s*[<"]|\bstd::/m,
  ruby: /^\s*(?:require|puts)\s+\S|\bdo\s*\|\w|^\s*end\s*$/m,
  lua: /\blocal\s+\w+\s*=|\bfunction\s+[\w.:]*\s*\(|^\s*end\s*$/m,
  perl: /\bmy\s*[$@%(]|\buse\s+(?:strict|warnings)\b|\bsub\s+\w|=~/,
  yaml: /^\s*[\w.-]+:[ \t]*$\n[ \t]+\S|^\s*-\s+[\w.-]+: (?! )|^\s*[\w.-]+: (?! )\S.*\n[ \t]+[\w.-]+: (?! )/m,
  ini: /^\s*\[[\w.-]+\]\s*$|^\s*[\w.-]+\s*=\s*\S/m,
  makefile: /^[\w.-]+:\s*(?:\S.*)?$\n\t\S/m,
  diff: /^@@ |^\s*diff --git |^[+-]{3}\s\S/m,
  xml: /<\/\w+>|<\w+[^>]*\/>|<\?xml/,
  json: /^\s*[[{]/,
};

// hljs winners that must show a telltale construct, else the runner-up is tried.
const PLAUSIBLE = {
  php: /<\?(?:php|=)|\$[A-Za-z_]\w*\s*(?:=|->|\[)/,
  kotlin: /\b(?:fun|val)\s+[\w<]/,
  swift: /\bfunc\s+\w+\s*[(<]|\bguard\s+let\b|\bimport\s+(?:Foundation|UIKit|SwiftUI)\b/,
  perl: /\bmy\s*[$@%(]|\buse\s+(?:strict|warnings)\b|\bsub\s+\w|=~|\$[\w{]+\s*(?:=[^=>]|->)/,
  csharp: /;[ \t]*$/m,
  java: /;[ \t]*$/m,
  css: /[{};]/,
  scss: /[{};]/,
  sql: /\b(?:select\b[\s\S]*?\bfrom|insert\s+into|update\s+\w+\s+set|delete\s+from|create\s+(?:table|index|view|database|schema|or\s+replace)|alter\s+table|drop\s+(?:table|index|view))\b/i,
};

function plausible(result, text, f) {
  if (!result?.language || result.relevance < MIN_RELEVANCE) return false;
  if (result.language === 'yaml') return ratio(f.keyLines, f) >= 0.3;
  return !PLAUSIBLE[result.language] || PLAUSIBLE[result.language].test(text);
}

// Trusted even when few lines look like code.
const STRUCTURED = new Set(['yaml', 'xml', 'ini', 'diff', 'makefile', 'css', 'scss', 'json']);

// Returns an hljs language name ('plaintext' when unsure) and a debug reason.
export function detectLanguage(hljs, code) {
  if (!code.trim()) return { language: 'plaintext', why: 'empty' };
  if (isJson(code)) return { language: 'json', why: 'json' };

  const cut = code.length > DETECT_LIMIT ? code.lastIndexOf('\n', DETECT_LIMIT) : -1;
  const text = cut > 0 ? code.slice(0, cut) : code;
  const declared = declaredLanguage(text);
  if (declared) return { language: declared, why: 'declared by first line' };

  const f = textFeatures(text);
  if (looksLikeMarkdown(f)) return { language: 'markdown', why: `markdown: ${[...f.kinds]}` };

  // Too few lines for relevance and line ratios to mean much, so a single
  // distinctive construct counts for as much as the relevance floor.
  const short = f.nonEmpty <= SHORT_LINES;

  // Same scoring as hljs.highlightAuto(), but fully ranked so the best
  // plausible language can win even when it isn't in the top two.
  const ranked = AUTO_LANGUAGES
    .map(language => {
      const { relevance } = hljs.highlight(text, { language, ignoreIllegals: false });
      const bonus = short && SIGNATURES[language]?.test(text) ? MIN_RELEVANCE : 0;
      return { language, relevance: relevance + bonus };
    })
    .sort((a, b) => b.relevance - a.relevance);
  const auto = ranked.find(r => r.relevance >= ranked[0].relevance / 2 && plausible(r, text, f)) ?? ranked[0];
  const codeRatio = ratio(f.codeLines, f), proseRatio = ratio(f.proseLines, f);
  const signature = SIGNATURES[auto.language]?.test(text) ?? false;
  const why = `${auto.language}:${auto.relevance} code=${codeRatio.toFixed(2)} prose=${proseRatio.toFixed(2)}${short ? ' short' : ''}${signature ? ' sig' : ''}`;
  if (!plausible(auto, text, f)) return { language: 'plaintext', why };
  // A distinctive construct is evidence enough for a paste too short to judge
  // by line ratios; without one, short text goes through the same gate.
  if (short && signature) return { language: auto.language, why };
  if (!STRUCTURED.has(auto.language) && (codeRatio < 0.05 || (codeRatio < 0.2 && proseRatio >= 0.1))) {
    return { language: 'plaintext', why };
  }
  return { language: auto.language, why };
}

const HTML_TAG = /<(?:!doctype\s+html|html|head|body|div|span|p|a|script|style|table|ul|li|h[1-6]|br|img|form|input)[\s/>]/i;

export function extForLanguage(language, code = '') {
  if (language === 'xml' && !/^\s*<\?xml/.test(code) && HTML_TAG.test(code)) return 'html';
  return LANG_TO_EXT[language] ?? 'txt';
}
