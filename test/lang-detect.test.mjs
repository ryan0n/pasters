import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage } from '../static/lang-detect.js';

test('a huge single line is cut before it reaches the highlighter', () => {
  let longest = 0;
  const hljs = {
    highlight: (code) => {
      longest = Math.max(longest, code.length);
      return { relevance: 0 };
    },
  };

  detectLanguage(hljs, 'a=1;'.repeat(500_000));
  assert.ok(longest > 0 && longest <= 20_000, `highlighted ${longest} characters`);
});
