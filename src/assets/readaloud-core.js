// Read aloud logic: no DOM, no page state. Loaded as a plain script so functions are globals.
const RA_WORD_CHAR = '[\\p{L}\\p{N}_]';
const RA_SENTENCE_END = /(?<=[.!?…])\s+|(?<=[.!?…]["'”’)\]])\s+|\n\s*\n/gu;
const RA_SPEAKABLE = new RegExp(RA_WORD_CHAR, 'u');
// Lookbehinds stand in for \b and \w, which are ASCII-only in JS even with the u flag.
const RA_ABBREVIATION = new RegExp(
    '(?:(?<!' + RA_WORD_CHAR + ')(?:Mr|Mrs|Ms|Dr|Prof|St|Mt|Jr|Sr|vs|e\\.g|i\\.e)|(?<!' + RA_WORD_CHAR + ')[A-Z])\\.$',
    'u'
);

// Offsets of text.slice(from, to) with surrounding whitespace dropped, or null if blank.
function trimSpan(text, from, to) {
    const raw = text.slice(from, to);
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const start = from + raw.length - raw.trimStart().length;
    return { start, end: start + trimmed.length };
}

// Same rules as split_sentences in storyvoice/kokoro_tts.py: change both together.
function splitSentences(text) {
    const pieces = [];
    let pos = 0;
    const addPiece = (from, to) => {
        const span = trimSpan(text, from, to);
        if (!span) return;
        const last = pieces[pieces.length - 1];
        if (last && RA_ABBREVIATION.test(text.slice(last.start, last.end))) last.end = span.end;
        else pieces.push(span);
    };
    for (const m of text.matchAll(RA_SENTENCE_END)) {
        addPiece(pos, m.index);
        pos = m.index + m[0].length;
    }
    addPiece(pos, text.length);
    return pieces
        .map(s => ({ text: text.slice(s.start, s.end), start: s.start, end: s.end }))
        .filter(s => RA_SPEAKABLE.test(s.text));
}

function chunkLong(sentences, maxChars = 220) {
    const chunks = [];
    sentences.forEach((s, sentence) => {
        const body = s.text;
        const push = (from, to, isSentenceEnd) => {
            const span = trimSpan(body, from, to);
            if (!span) return;
            chunks.push({
                text: body.slice(span.start, span.end),
                start: s.start + span.start,
                end: s.start + span.end,
                isSentenceEnd,
                sentence,
            });
        };
        let pos = 0;
        while (body.length - pos > maxChars) {
            const span = body.slice(pos, pos + maxChars);
            let cut = -1;
            for (const sep of [', ', '; ', ': ']) {
                const i = span.lastIndexOf(sep);
                if (i > 0) cut = Math.max(cut, i + 1);
            }
            if (cut === -1) {
                const sp = span.lastIndexOf(' ');
                cut = sp > 0 ? sp : maxChars;
            }
            push(pos, pos + cut, false);
            pos += cut;
            while (pos < body.length && /\s/.test(body[pos])) pos++;
        }
        push(pos, body.length, true);
    });
    return chunks;
}

function isEnglishVoice(v) {
    return String(v.lang || '').toLowerCase().startsWith('en');
}

function localVoices(voices) {
    return Array.from(voices)
        .filter(v => v.localService === true)
        .sort((a, b) => {
            const ea = isEnglishVoice(a), eb = isEnglishVoice(b);
            if (ea !== eb) return ea ? -1 : 1;
            return String(a.name).localeCompare(String(b.name));
        });
}

const normLang = lang => String(lang || '').toLowerCase().replace('_', '-');

// The browser's own default first: alphabetical order puts macOS novelty voices (Albert, Bahh…) on top.
function defaultVoice(voices, userLang = '') {
    const list = Array.from(voices);
    if (!list.length) return null;
    const want = normLang(userLang);
    return list.find(v => v.default === true && isEnglishVoice(v))
        || (want.startsWith('en') && list.find(v => normLang(v.lang) === want))
        || list.find(isEnglishVoice)
        || list.find(v => v.default === true)
        || list[0];
}

// Reader state machine: speaks items (from chunkLong) one by one with a gap after sentence ends,
// with pause/resume and stop. Speech, timers, clock and UI are passed in so tests can fake them.
// speak({ text, voice, rate, onend, onerror }) speaks one piece; onerror gets an event with .error.
// cancel/pause/resume drive the engine. getRate() is read per piece, getPauseMs() per sentence gap.
// onStart() and onStop() bracket a run, onPiece(item, sentences) fires before each piece is spoken,
// onPause(paused) on each toggle, and onError(error) after a run stopped on a speech error.
function createReader({
    speak, cancel, pause, resume, setTimeout, clearTimeout, now, getRate, getPauseMs,
    onStart = () => {}, onPiece = () => {}, onPause = () => {}, onStop = () => {}, onError = () => {},
}) {
    let reading = null, run = 0;

    // Does nothing when idle, so it is safe to call without a speech engine.
    function stop() {
        if (!reading) return;
        run++;
        clearTimeout(reading.timer);
        reading = null;
        cancel();
        resume(); // Chrome stays paused after cancel(), which would mute the next run.
        onStop();
    }

    function speakItem(myRun) {
        const item = reading.items[reading.i];
        const onend = () => { if (myRun === run) nextItem(myRun); };
        const onerror = e => {
            // Pausing can surface as interrupted/canceled; outside interruptions stop the run instead of stalling it.
            if (myRun !== run || (reading.paused && (e.error === 'canceled' || e.error === 'interrupted'))) return;
            stop();
            onError(e.error);
        };
        const rate = getRate();
        onPiece(item, reading.sentences);
        speak({ text: item.text, voice: reading.voice, rate, onend, onerror });
    }

    function nextItem(myRun) {
        const item = reading.items[reading.i++];
        if (reading.i >= reading.items.length) { stop(); return; }
        const gap = item.isSentenceEnd ? getPauseMs() : 0;
        // Pause landed as the piece ended: park the gap so Resume continues from here.
        if (reading.paused) Object.assign(reading, { inGap: true, gapLeft: gap });
        else if (gap > 0) waitGap(myRun, gap);
        else speakItem(myRun);
    }

    function waitGap(myRun, ms) {
        clearTimeout(reading.timer);
        reading.inGap = true;
        reading.gapEnds = now() + ms;
        reading.timer = setTimeout(() => {
            if (myRun !== run) return;
            reading.inGap = false;
            reading.timer = null;
            speakItem(myRun);
        }, ms);
    }

    // Speaks the first piece synchronously: Safari only allows speech started by a user action.
    function start(items, sentences, voice) {
        // The engine is flushed before each start, even with nothing reading (stop() does nothing then).
        if (reading) stop();
        else cancel();
        reading = { sentences, items, i: 0, voice, timer: null, inGap: false, gapEnds: 0, gapLeft: 0, paused: false };
        onStart();
        speakItem(run);
    }

    function togglePause() {
        if (!reading) return;
        reading.paused = !reading.paused;
        onPause(reading.paused);
        if (reading.paused) {
            if (reading.inGap) {
                clearTimeout(reading.timer);
                reading.timer = null;
                reading.gapLeft = Math.max(0, reading.gapEnds - now());
            } else pause();
        } else {
            resume();
            if (reading.inGap) waitGap(run, reading.gapLeft);
        }
    }

    return { start, togglePause, stop };
}

if (typeof module !== 'undefined') module.exports = { splitSentences, chunkLong, localVoices, defaultVoice, createReader };
