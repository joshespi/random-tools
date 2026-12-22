const test = require('node:test');
const assert = require('node:assert/strict');
const { createReader } = require('../../src/assets/readaloud-core.js');

// Fake speech engine, timers and clock. `log` records engine calls and UI hooks in order.
function setup() {
    const env = { rate: 1, pauseMs: 500, time: 0 };
    const log = [];
    const spoken = [];
    const timers = new Map();
    let nextTimer = 1;
    const reader = createReader({
        speak: u => { spoken.push(u); log.push('speak ' + u.text); },
        cancel: () => log.push('cancel'),
        pause: () => log.push('pause'),
        resume: () => log.push('resume'),
        setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: env.time + ms }); return id; },
        clearTimeout: id => { timers.delete(id); },
        now: () => env.time,
        getRate: () => env.rate,
        getPauseMs: () => { log.push('getPauseMs'); return env.pauseMs; },
        onStart: () => log.push('onStart'),
        onPiece: (item, sentences) => log.push(`onPiece ${item.text} / ${sentences[item.sentence].text}`),
        onPause: paused => log.push('onPause ' + paused),
        onStop: () => log.push('onStop'),
        onError: error => log.push('onError ' + error),
    });
    // Moves the fake clock forward, firing due timers in time order.
    const advance = ms => {
        const until = env.time + ms;
        for (;;) {
            const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            timers.delete(due[0]);
            env.time = due[1].at;
            due[1].fn();
        }
        env.time = until;
    };
    const last = () => spoken[spoken.length - 1];
    const end = () => last().onend();
    const fail = error => last().onerror({ error });
    const texts = () => spoken.map(u => u.text);
    const clearLog = () => log.splice(0);
    return { env, log, spoken, timers, reader, advance, last, end, fail, texts, clearLog };
}

const voice = { name: 'Test', lang: 'en-US' };
// Sentence 0 is one piece, sentence 1 is split in two, sentence 2 is one piece.
const sentences = [{ text: 'A.' }, { text: 'B one, B two.' }, { text: 'C.' }];
const items = [
    { text: 'A.', isSentenceEnd: true, sentence: 0 },
    { text: 'B one,', isSentenceEnd: false, sentence: 1 },
    { text: 'B two.', isSentenceEnd: true, sentence: 1 },
    { text: 'C.', isSentenceEnd: true, sentence: 2 },
];

test('start flushes the engine, then speaks the first piece synchronously', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    assert.deepEqual(r.log, ['cancel', 'onStart', 'onPiece A. / A.', 'speak A.']);
    assert.equal(r.timers.size, 0);
    assert.equal(r.last().voice, voice);
    assert.equal(r.last().rate, 1);
});

test('start during a run stops that run first', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.end();
    r.clearLog();
    r.reader.start(items, sentences, voice);
    assert.deepEqual(r.log, ['cancel', 'resume', 'onStop', 'onStart', 'onPiece A. / A.', 'speak A.']);
    assert.equal(r.timers.size, 0);
});

test('stop with nothing reading does nothing', () => {
    const r = setup();
    r.reader.stop();
    assert.deepEqual(r.log, []);
    r.reader.start(items, sentences, voice);
    r.reader.stop();
    r.clearLog();
    r.reader.stop();
    assert.deepEqual(r.log, []);
});

test('gap only after sentence-end pieces, and none after the last', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.clearLog();
    r.end();
    assert.deepEqual(r.texts(), ['A.']);
    assert.deepEqual(r.log, ['getPauseMs']);
    r.advance(499);
    assert.deepEqual(r.texts(), ['A.']);
    r.advance(1);
    assert.deepEqual(r.texts(), ['A.', 'B one,']);
    // Mid-sentence piece: next one follows at once, no timer and no pause lookup.
    r.clearLog();
    r.end();
    assert.deepEqual(r.texts(), ['A.', 'B one,', 'B two.']);
    assert.deepEqual(r.log, ['onPiece B two. / B one, B two.', 'speak B two.']);
    assert.equal(r.timers.size, 0);
    r.end();
    r.advance(500);
    assert.deepEqual(r.texts(), ['A.', 'B one,', 'B two.', 'C.']);
    // Last piece: run stops, no gap.
    r.clearLog();
    r.end();
    assert.deepEqual(r.log, ['cancel', 'resume', 'onStop']);
    assert.equal(r.timers.size, 0);
    r.advance(10000);
    assert.equal(r.spoken.length, 4);
});

test('a zero pause setting speaks the next sentence straight away', () => {
    const r = setup();
    r.env.pauseMs = 0;
    r.reader.start(items, sentences, voice);
    r.end();
    assert.deepEqual(r.texts(), ['A.', 'B one,']);
    assert.equal(r.timers.size, 0);
});

test('rate is read for each piece', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.env.rate = 1.5;
    r.end();
    r.advance(500);
    r.env.rate = 0.75;
    r.end();
    assert.deepEqual(r.spoken.map(u => u.rate), [1, 1.5, 0.75]);
});

test('pause during speech calls pause(), resume calls resume() and speech carries on', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.clearLog();
    r.reader.togglePause();
    assert.deepEqual(r.log, ['onPause true', 'pause']);
    r.clearLog();
    r.reader.togglePause();
    assert.deepEqual(r.log, ['onPause false', 'resume']);
    assert.equal(r.timers.size, 0);
    r.end();
    r.advance(500);
    assert.deepEqual(r.texts(), ['A.', 'B one,']);
});

test('pause during the gap holds the remaining time and resume waits it out', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.end();
    r.advance(200);
    r.clearLog();
    r.reader.togglePause();
    // Engine is idle in a gap, so only the timer is stopped.
    assert.deepEqual(r.log, ['onPause true']);
    assert.equal(r.timers.size, 0);
    r.advance(10000);
    assert.deepEqual(r.texts(), ['A.']);
    r.clearLog();
    r.reader.togglePause();
    assert.deepEqual(r.log, ['onPause false', 'resume']);
    r.advance(299);
    assert.deepEqual(r.texts(), ['A.']);
    r.advance(1);
    assert.deepEqual(r.texts(), ['A.', 'B one,']);
});

test('pause landing as a piece ends parks the gap; resume continues once', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.reader.togglePause();
    r.end(); // engine reports the piece finished just as pause was pressed
    assert.equal(r.timers.size, 0);
    r.advance(10000);
    assert.deepEqual(r.texts(), ['A.']);
    r.clearLog();
    r.reader.togglePause();
    assert.deepEqual(r.log, ['onPause false', 'resume']);
    assert.equal(r.timers.size, 1);
    r.advance(499);
    assert.deepEqual(r.texts(), ['A.']);
    r.advance(1);
    assert.deepEqual(r.texts(), ['A.', 'B one,']);
    r.advance(10000);
    assert.deepEqual(r.texts(), ['A.', 'B one,']);
});

test('parked mid-sentence piece resumes on a zero timer, and pause/resume again in it speaks once', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.end();
    r.advance(500); // now speaking "B one,"
    r.reader.togglePause();
    r.end();
    r.reader.togglePause(); // resume: zero-length gap timer
    r.reader.togglePause(); // pause again before it fires
    r.reader.togglePause(); // resume
    assert.equal(r.timers.size, 1);
    r.advance(0);
    assert.deepEqual(r.texts(), ['A.', 'B one,', 'B two.']);
    r.advance(10000);
    assert.equal(r.spoken.length, 3);
});

test('stop makes old onend, onerror and timer callbacks no-ops', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.end();
    const [[, gapTimer]] = [...r.timers];
    const first = r.last();
    r.clearLog();
    r.reader.stop();
    assert.deepEqual(r.log, ['cancel', 'resume', 'onStop']);
    assert.equal(r.timers.size, 0);
    // A callback the browser had already queued still fires.
    gapTimer.fn();
    first.onend();
    first.onerror({ error: 'interrupted' });
    assert.deepEqual(r.texts(), ['A.']);
    assert.deepEqual(r.log, ['cancel', 'resume', 'onStop']);
    // Toggling with nothing reading does nothing.
    r.reader.togglePause();
    assert.deepEqual(r.log, ['cancel', 'resume', 'onStop']);
});

test('a new start makes the previous run\'s callbacks no-ops', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    const old = r.last();
    r.reader.start([{ text: 'X.', isSentenceEnd: true, sentence: 0 }, { text: 'Y.', isSentenceEnd: true, sentence: 1 }],
        [{ text: 'X.' }, { text: 'Y.' }], voice);
    r.clearLog();
    old.onend();
    old.onerror({ error: 'interrupted' });
    r.advance(10000);
    assert.deepEqual(r.log, []);
    assert.deepEqual(r.texts(), ['A.', 'X.']);
    r.end();
    r.advance(500);
    assert.deepEqual(r.texts(), ['A.', 'X.', 'Y.']);
});

test('interrupted or canceled while paused is ignored', () => {
    for (const error of ['interrupted', 'canceled']) {
        const r = setup();
        r.reader.start(items, sentences, voice);
        r.reader.togglePause();
        r.clearLog();
        r.fail(error);
        assert.deepEqual(r.log, [], error);
        r.reader.togglePause();
        r.end();
        r.advance(500);
        assert.deepEqual(r.texts(), ['A.', 'B one,'], error);
    }
});

test('interrupted while playing stops the run and reports the error', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.clearLog();
    r.fail('interrupted');
    assert.deepEqual(r.log, ['cancel', 'resume', 'onStop', 'onError interrupted']);
    r.end();
    r.advance(10000);
    assert.deepEqual(r.texts(), ['A.']);
});

test('other errors stop and report even while paused', () => {
    const r = setup();
    r.reader.start(items, sentences, voice);
    r.reader.togglePause();
    r.clearLog();
    r.fail('synthesis-failed');
    assert.deepEqual(r.log, ['cancel', 'resume', 'onStop', 'onError synthesis-failed']);
});
