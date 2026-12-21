const test = require('node:test');
const assert = require('node:assert/strict');
const { splitSentences, chunkLong, localVoices, defaultVoice } = require('../../src/assets/readaloud-core.js');

const split = text => splitSentences(text).map(s => s.text);

test('splits on period', () => {
    assert.deepEqual(split('One two. Three four.'), ['One two.', 'Three four.']);
});
test('splits on exclamation', () => {
    assert.deepEqual(split('Stop! Go now.'), ['Stop!', 'Go now.']);
});
test('splits on question mark', () => {
    assert.deepEqual(split('Why? Because.'), ['Why?', 'Because.']);
});
test('splits on ellipsis character', () => {
    assert.deepEqual(split('Well… maybe so.'), ['Well…', 'maybe so.']);
});
test('splits after closing double quote', () => {
    assert.deepEqual(split('He said "go." Then left.'), ['He said "go."', 'Then left.']);
});
test('splits after closing curly quote', () => {
    assert.deepEqual(split('She said “go.” Then left.'), ['She said “go.”', 'Then left.']);
});
test('splits after closing single quote', () => {
    assert.deepEqual(split("It was 'fine.' Then left."), ["It was 'fine.'", 'Then left.']);
});
test('splits after closing curly apostrophe', () => {
    assert.deepEqual(split('It was ‘fine.’ Then left.'), ['It was ‘fine.’', 'Then left.']);
});
test('splits after closing parenthesis', () => {
    assert.deepEqual(split('It ended (barely.) Then began.'), ['It ended (barely.)', 'Then began.']);
});
test('splits after closing bracket', () => {
    assert.deepEqual(split('It ended [barely!] Then began.'), ['It ended [barely!]', 'Then began.']);
});
test('splits on blank line paragraph break without punctuation', () => {
    assert.deepEqual(split('First paragraph\n\nSecond paragraph'), ['First paragraph', 'Second paragraph']);
});
test('blank line with whitespace is paragraph break', () => {
    assert.deepEqual(split('First\n  \nSecond'), ['First', 'Second']);
});
test('single newline is not a split', () => {
    assert.deepEqual(split('First line\nsecond line'), ['First line\nsecond line']);
});
test('no split without whitespace after punctuation', () => {
    assert.deepEqual(split('Version 3.14 is out.'), ['Version 3.14 is out.']);
});
test('does not split after Mr', () => {
    assert.deepEqual(split('Mr. Smith left.'), ['Mr. Smith left.']);
});
test('does not split after Mrs', () => {
    assert.deepEqual(split('Mrs. Smith left.'), ['Mrs. Smith left.']);
});
test('does not split after Dr', () => {
    assert.deepEqual(split('Dr. Smith left.'), ['Dr. Smith left.']);
});
test('does not split after St', () => {
    assert.deepEqual(split('St. Louis is big.'), ['St. Louis is big.']);
});
test('does not split after e.g.', () => {
    assert.deepEqual(split('Use fruit, e.g. apples.'), ['Use fruit, e.g. apples.']);
});
test('does not split after i.e.', () => {
    assert.deepEqual(split('Use fruit, i.e. apples.'), ['Use fruit, i.e. apples.']);
});
test('does not split after single initials', () => {
    assert.deepEqual(split('J. R. R. Tolkien wrote it.'), ['J. R. R. Tolkien wrote it.']);
});
test('splits after normal word ending in abbreviation letters', () => {
    assert.deepEqual(split('It was a bad Cadr. Next one.'), ['It was a bad Cadr.', 'Next one.']);
});
test('splits after normal word', () => {
    assert.deepEqual(split('He left. She stayed.'), ['He left.', 'She stayed.']);
});
test('splits after abbreviation then normal sentence end', () => {
    assert.deepEqual(split('Dr. Smith left. She stayed.'), ['Dr. Smith left.', 'She stayed.']);
});
test('drops ellipsis-only piece', () => {
    assert.deepEqual(split('Hello there. ... Next one.'), ['Hello there.', 'Next one.']);
});
test('drops dash-only piece', () => {
    assert.deepEqual(split('Hello there.\n\n—\n\nNext one.'), ['Hello there.', 'Next one.']);
});
test('input with no word characters gives no sentences', () => {
    assert.deepEqual(split('... — !!!'), []);
});
test('empty input gives no sentences', () => {
    assert.deepEqual(splitSentences(''), []);
});
test('whitespace-only input gives no sentences', () => {
    assert.deepEqual(splitSentences('  \n\n \t '), []);
});
test('non-ASCII letters count as word characters', () => {
    assert.deepEqual(split('Él llegó. Ñandú.'), ['Él llegó.', 'Ñandú.']);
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
