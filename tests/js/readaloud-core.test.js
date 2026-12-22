const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { splitSentences, chunkLong, localVoices, defaultVoice } = require('../../src/assets/readaloud-core.js');

const split = text => splitSentences(text).map(s => s.text);

// Shared with storyvoice/test/test_kokoro_tts.py: both splitters must give the same sentence texts.
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, '../../storyvoice/test/sentence-cases.json'), 'utf8'));

test('splitSentences matches the cases shared with split_sentences', () => {
    assert.ok(cases.length > 0);
    for (const c of cases) assert.deepEqual(split(c.input), c.expected, c.name);
});

test('offsets index the original text across abbreviation join and blank-line break', () => {
    const input = '  Dr.  Smith left.\n\nShe stayed. Why?  ';
    const out = splitSentences(input);
    assert.equal(out.length, 3);
    for (const s of out) assert.equal(s.text, input.slice(s.start, s.end));
    assert.equal(out[0].text, 'Dr.  Smith left.');
    assert.equal(out[0].start, 2);
});
test('joined abbreviation pieces keep original internal whitespace unlike the python single space join', () => {
    assert.deepEqual(split('Mr.   Smith left.'), ['Mr.   Smith left.']);
});

const sent = text => ({ text, start: 0, end: text.length });

test('chunkLong passes short sentences through as sentence ends', () => {
    const s = splitSentences('One two. Three four.');
    assert.deepEqual(chunkLong(s), s.map((x, sentence) => ({ ...x, isSentenceEnd: true, sentence })));
});
test('chunkLong cuts after the last comma within the limit', () => {
    const chunks = chunkLong([sent('aaaa bbbb, cccc dddd eeee')], 15);
    assert.deepEqual(chunks.map(c => c.text), ['aaaa bbbb,', 'cccc dddd eeee']);
});
test('chunkLong cuts after semicolon and colon', () => {
    assert.deepEqual(chunkLong([sent('aaaa bbbb; cccc dddd eeee')], 15).map(c => c.text), ['aaaa bbbb;', 'cccc dddd eeee']);
    assert.deepEqual(chunkLong([sent('aaaa bbbb: cccc dddd eeee')], 15).map(c => c.text), ['aaaa bbbb:', 'cccc dddd eeee']);
});
test('chunkLong cuts at the last space when there is no punctuation', () => {
    const chunks = chunkLong([sent('aaaa bbbb cccc dddd eeee')], 12);
    assert.deepEqual(chunks.map(c => c.text), ['aaaa bbbb', 'cccc dddd', 'eeee']);
});
test('chunkLong hard cuts at maxChars when there is no space', () => {
    const chunks = chunkLong([sent('abcdefghijklmnopqrstuvwxy')], 10);
    assert.deepEqual(chunks.map(c => c.text), ['abcdefghij', 'klmnopqrst', 'uvwxy']);
});
test('chunkLong marks only the final chunk of a sentence as sentence end', () => {
    const chunks = chunkLong([sent('aaaa bbbb cccc dddd eeee'), sent('short.')], 12);
    assert.deepEqual(chunks.map(c => c.isSentenceEnd), [false, false, true, true]);
});
test('chunkLong tags every chunk of a split sentence with that sentence index', () => {
    const chunks = chunkLong([sent('short.'), sent('aaaa bbbb cccc dddd eeee'), sent('end.')], 12);
    assert.deepEqual(chunks.map(c => c.sentence), [0, 1, 1, 1, 2]);
});
test('chunkLong offsets index the original text', () => {
    const input = 'Intro. aaaa bbbb, cccc dddd eeee ffff gggg, hhhh iiii jjjj kkkk.';
    const chunks = chunkLong(splitSentences(input), 20);
    assert.ok(chunks.length > 2);
    for (const c of chunks) {
        assert.equal(c.text, input.slice(c.start, c.end));
        assert.ok(c.text.length <= 20);
    }
});

const v = (name, lang, localService, def = false) => ({ name, lang, localService, default: def });

test('localVoices keeps only local service voices', () => {
    const out = localVoices([v('A', 'en-US', true), v('B', 'en-US', false)]);
    assert.deepEqual(out.map(x => x.name), ['A']);
});
test('localVoices sorts english first then by name', () => {
    const out = localVoices([v('Zed', 'en-GB', true), v('Amelie', 'fr-FR', true), v('Alex', 'EN-us', true), v('Bruno', 'de-DE', true)]);
    assert.deepEqual(out.map(x => x.name), ['Alex', 'Zed', 'Amelie', 'Bruno']);
});
test('localVoices does not mutate its input', () => {
    const input = [v('B', 'fr', true), v('A', 'en', true), v('C', 'en', false)];
    const copy = input.map(x => ({ ...x }));
    localVoices(input);
    assert.deepEqual(input, copy);
});
test('localVoices accepts array-like input', () => {
    const out = localVoices({ 0: v('A', 'en', true), length: 1 });
    assert.equal(out.length, 1);
});

test('defaultVoice prefers the first english voice', () => {
    const list = [v('A', 'fr-FR', true, true), v('B', 'EN-GB', true), v('C', 'en-US', true)];
    assert.equal(defaultVoice(list).name, 'B');
});
test('defaultVoice prefers the browser default voice when it is english', () => {
    const list = [v('Albert', 'en-US', true), v('Samantha', 'en-US', true, true)];
    assert.equal(defaultVoice(list, 'en-US').name, 'Samantha');
});
test('defaultVoice skips a non-english browser default for a voice matching the user language', () => {
    const list = [v('Amelie', 'fr-FR', true, true), v('Daniel', 'en-GB', true), v('Fred', 'en-US', true)];
    assert.equal(defaultVoice(list, 'en-US').name, 'Fred');
});
test('defaultVoice matches the user language case-insensitively and with underscores', () => {
    const list = [v('Daniel', 'en-GB', true), v('Fred', 'en_US', true)];
    assert.equal(defaultVoice(list, 'EN-us').name, 'Fred');
});
test('defaultVoice uses the first english voice when no voice matches the user language', () => {
    const list = [v('Daniel', 'en-GB', true), v('Karen', 'en-AU', true)];
    assert.equal(defaultVoice(list, 'en-US').name, 'Daniel');
});
test('defaultVoice falls back to the voice flagged default', () => {
    const list = [v('A', 'fr-FR', true), v('B', 'de-DE', true, true)];
    assert.equal(defaultVoice(list).name, 'B');
});
test('defaultVoice falls back to the first voice', () => {
    assert.equal(defaultVoice([v('A', 'fr-FR', true), v('B', 'de-DE', true)]).name, 'A');
});
test('defaultVoice returns null for an empty list', () => {
    assert.equal(defaultVoice([]), null);
});
