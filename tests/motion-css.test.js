'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const css = (file) => fs.readFileSync(path.join(__dirname, '..', 'web', 'assets', 'css', file), 'utf8');
const rule = (text, selector) => {
  const at = text.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `${selector} is styled`);
  return text.slice(at, text.indexOf('}', at));
};

// GSAP folds an element's CSS `translate` (and `rotate`, `scale`) into its own transform, in pixels measured once.
// Anything it animates must be placed another way, or it moves when the font or the window changes its size. The one
// thing it moves is the hero mask's model; the drift around it, which does use translate, is on a wrapper of its own.
test('elements GSAP animates (motion.js) are not placed with the CSS translate, rotate or scale properties', () => {
  assert.doesNotMatch(rule(css('sentinel.css'), '.m3'), /(^|[\s;{])(translate|rotate|scale)\s*:/);
  const home = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  assert.match(home, /data-hero-mask><span class="arc-drift"><span class="m3"/, 'the drift is not on what GSAP moves');
});

// A brace too many ends nothing and swallows the rule after it without a word: one in home.css took the first rule of the
// colour change with it (CI run 51211285116).
test('every stylesheet closes each block once', () => {
  for (const file of fs.readdirSync(path.join(__dirname, '..', 'web', 'assets', 'css')).filter((f) => f.endsWith('.css'))) {
    let depth = 0;
    for (const [c] of css(file).replace(/\/\*[^]*?\*\/|'[^'\n]*'|"[^"\n]*"/g, '').matchAll(/[{}]/g)) {
      depth += c === '{' ? 1 : -1;
      assert.ok(depth >= 0, `${file} closes a block that is not open`);
    }
    assert.equal(depth, 0, `${file} leaves a block open`);
  }
});
