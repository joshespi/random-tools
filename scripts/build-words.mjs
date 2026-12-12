// Generates src/assets/words.json from src/includes/words.php (the single source of truth).
// words.php is a flat PHP array of single-quoted strings; fail loudly if it stops looking like one.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../src/includes/words.php', import.meta.url));
const out = fileURLToPath(new URL('../src/assets/words.json', import.meta.url));

const php = readFileSync(src, 'utf8');
const body = php.match(/\$WORDS\s*=\s*\[([\s\S]*?)\];/);
if (!body) throw new Error('build-words: $WORDS array not found in words.php');

// Strip // line comments, then require every entry to be a plain 'word' with no escapes.
const list = body[1].replace(/^\s*\/\/.*$/gm, '');
const words = [];
const rest = list.replace(/'([^'\\]*)'/g, (_, w) => { words.push(w); return ''; });
if (/[^\s,]/.test(rest)) throw new Error('build-words: unexpected content in $WORDS (escapes or non-string entries?)');
if (!words.length) throw new Error('build-words: no words found');

writeFileSync(out, JSON.stringify(words));
console.log(`build-words: wrote ${words.length} words to src/assets/words.json`);
