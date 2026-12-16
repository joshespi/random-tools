<?php
$maxTitle = 150;        // the title only labels the result here; it isn't sent to the server
$previewChars = 500;    // "Try the opening first" reads about this much
$maxImportBytes = 400000;
include 'includes/header.php';
?>

<div class="grid grid-cols-1 lg:grid-cols-5 gap-5">

    <!-- Left: story -->
    <div class="lg:col-span-3 space-y-3">
        <div class="panel p-5 space-y-3">
            <div class="flex items-center justify-between">
                <div class="eyebrow">Your story</div>
                <button type="button" id="importBtn" class="btn-ghost">Import .txt</button>
                <input type="file" id="fileInput" accept=".txt,text/plain" class="hidden">
            </div>
            <div>
                <label for="title" class="block text-sm text-muted mb-2">Chapter title</label>
                <input id="title" type="text" maxlength="<?= $maxTitle ?>" placeholder="Give this chapter a title…"
                       class="input">
            </div>
            <div>
                <label for="story" class="block text-sm text-muted mb-2">Story text</label>
                <textarea id="story" rows="14" placeholder="Paste your story or chapter here."
                          class="input"></textarea>
            </div>
            <div class="flex items-center justify-between gap-3">
                <span id="count" class="text-xs font-mono text-subtle"></span>
                <div class="flex gap-2">
                    <button type="button" id="sampleBtn" class="btn-ghost">Sample story</button>
                    <button type="button" id="saveBtn" class="btn-secondary px-3 py-1.5 text-xs text-ink-dim">Save draft</button>
                </div>
            </div>
        </div>
    </div>

    <!-- Right: settings + output -->
    <div class="lg:col-span-2 space-y-3">
        <div class="panel p-5 space-y-5">
            <div class="eyebrow">Narration</div>

            <div>
                <label for="voice" class="block text-sm text-muted mb-2">Narrator</label>
                <select id="voice" class="input">
                    <option>Loading voices…</option>
                </select>
                <p id="voiceDesc" class="text-xs text-subtle mt-1.5"></p>
            </div>

            <div>
                <div class="flex items-center justify-between mb-2">
                    <label for="speed" class="text-sm text-muted">Reading pace</label>
                    <output id="speedVal" for="speed" class="text-sm font-mono text-accent">1×</output>
                </div>
                <input id="speed" type="range" min="0.65" max="1.5" step="0.05" value="1" class="w-full">
            </div>

            <div>
                <div class="flex items-center justify-between mb-2">
                    <label for="pause" class="text-sm text-muted">Pause between sentences</label>
                    <output id="pauseVal" for="pause" class="text-sm font-mono text-accent">0.3s</output>
                </div>
                <input id="pause" type="range" min="0" max="2" step="0.1" value="0.3" class="w-full">
            </div>

            <p class="text-xs text-subtle">Read aloud stays on this device. Generate narration sends your text to the server; MP3s are deleted after <span id="ttlText">24 hours</span>.</p>

            <div class="space-y-2">
                <button type="button" id="generateBtn" disabled class="w-full py-3 btn-cta text-lg">Generate narration</button>
                <button type="button" id="previewBtn" disabled class="w-full py-2 btn-secondary text-sm text-ink-dim disabled:opacity-50 disabled:cursor-not-allowed">Try the opening first</button>
                <p class="text-xs text-subtle text-center">Preview reads the first ~<?= $previewChars ?> characters.</p>
            </div>

            <div id="readAloudBox" class="hidden space-y-2">
                <label for="deviceVoice" class="block text-sm text-muted">Read aloud on this device</label>
                <select id="deviceVoice" class="input" aria-label="Device voice"></select>
                <button type="button" id="readBtn" disabled class="w-full py-2 btn-secondary text-sm text-ink-dim disabled:opacity-50 disabled:cursor-not-allowed">Read aloud</button>
                <div id="readControls" class="hidden flex gap-2">
                    <button type="button" id="pauseReadBtn" class="flex-1 py-2 btn-secondary text-sm text-ink-dim">Pause</button>
                    <button type="button" id="stopReadBtn" class="flex-1 py-2 btn-secondary text-sm text-ink-dim">Stop</button>
                </div>
            </div>
            <p id="readAloudNone" class="hidden text-xs text-subtle">Read aloud isn't available in this browser.</p>

            <div id="statusBox" role="status" class="hidden flex items-center justify-between gap-3 rounded-lg border border-edge-strong bg-sunken px-3 py-2">
                <span id="status" class="text-sm text-ink-soft"></span>
                <button type="button" id="cancelBtn" class="btn-ghost">Cancel</button>
            </div>
        </div>

        <div class="panel overflow-hidden">
            <div class="panel-head">Listening room</div>
            <div class="p-4 space-y-3">
                <div id="nowReadingBox" class="hidden">
                    <div class="text-xs text-subtle">Now reading · <span id="nowCount"></span></div>
                    <p id="nowReading" aria-live="off" class="text-sm text-ink mt-1"></p>
                </div>
                <div>
                    <div id="audioTitle" class="text-sm text-ink">Nothing generated yet</div>
                    <div id="audioSub" class="text-xs text-subtle mt-0.5">Your narration will appear here.</div>
                </div>
                <audio id="audio" controls hidden class="w-full"></audio>
                <a id="downloadLink" class="hidden inline-block px-4 py-2 btn-secondary text-sm text-ink-dim">Download MP3</a>
            </div>
        </div>
    </div>
</div>

<script src="/assets/readaloud-core.js?v=<?= htmlspecialchars($appVersion) ?>"></script>
<script>
const API = '/storyvoice/api';
// MP3s are served beside the API; /api/jobs/:id returns just the file name.
const AUDIO = '/storyvoice/audio/';
const DRAFT_KEY = 'storyvoice-draft';
const MAX_TITLE = <?= $maxTitle ?>, PREVIEW_CHARS = <?= $previewChars ?>, MAX_IMPORT_BYTES = <?= $maxImportBytes ?>;
const SAMPLE = 'The last light in the valley belonged to a house that nobody remembered building.\n\nMara stopped at the gate. In her pocket, the brass key had begun to warm. Somewhere beyond the dark windows, a piano played three uncertain notes, then waited.\n\nShe had walked this road a hundred times. Tonight, for the first time, it seemed to be waiting for her.';
const $ = id => document.getElementById(id);

const hasSpeech = 'speechSynthesis' in window;
let deviceVoices = [], reading = null, readRun = 0;
let voices = [], maxChars = 20000, ttlHours = 24, job = null, poll = null, working = false, pollFails = 0, draftTimer = null;
// Set when Cancel is clicked before /generate has returned a job id.
let cancelPending = false;

// Code points, not UTF-16 units, to match the server's SV_MAX_CHARS check.
const charCount = text => [...text].length;

const ttlLabel = () => `${ttlHours} hour${ttlHours === 1 ? '' : 's'}`;

async function api(path, body) {
    const res = await fetch(API + path, body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : { method: 'GET' });
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) throw Object.assign(new Error(data.error || 'The request failed.'), { status: res.status });
    return data;
}

function updateControls(chars) {
    const text = $('story').value;
    const hasText = text.trim().length > 0;
    const ok = !working && voices.length > 0 && hasText;
    $('generateBtn').disabled = !ok || (chars ?? charCount(text)) > maxChars;
    $('previewBtn').disabled = !ok;
    $('readBtn').disabled = !hasText || !$('deviceVoice').value;
}

function updateStory() {
    const text = $('story').value;
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = charCount(text);
    const over = chars > maxChars;
    $('count').textContent = `${words.toLocaleString()} words · ${chars.toLocaleString()} / ${maxChars.toLocaleString()} characters`
        + (over ? ' · too long' : '');
    $('count').classList.toggle('text-red-400', over);
    $('count').classList.toggle('text-subtle', !over);
    updateControls(chars);
}

function updateSettings() {
    $('speedVal').textContent = Number($('speed').value) + '×';
    $('pauseVal').textContent = Number($('pause').value) + 's';
    $('voiceDesc').textContent = voices.find(v => v.id === $('voice').value)?.description || '';
}

function saveDraft(quiet) {
    clearTimeout(draftTimer);
    draftTimer = null;
    saveJSON(DRAFT_KEY, { text: $('story').value, title: $('title').value });
    if (!quiet) showToast('Draft saved');
}

// Typing saves the draft once input pauses, not on every keystroke.
function saveDraftSoon() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => saveDraft(true), 500);
}

function done() {
    clearTimeout(poll);
    job = null;
    working = false;
    $('statusBox').classList.add('hidden');
    updateControls();
}

function showResult(data, info) {
    $('audioTitle').textContent = info.title;
    $('audioSub').textContent = `${info.voice} · ${info.sample ? 'Opening sample' : 'Full passage'} · Deleted after ${ttlLabel()}`;
    const url = AUDIO + encodeURIComponent(data.audio);
    const audio = $('audio');
    audio.src = url;
    audio.hidden = false;
    audio.load();
    const dl = $('downloadLink');
    dl.href = url;
    dl.download = (info.title.replace(/[^a-z0-9 -]/gi, '').trim() || 'story') + (info.sample ? '-sample' : '') + '.mp3';
    dl.classList.remove('hidden');
}

async function check(id, info) {
    try {
        const data = await api('/jobs/' + encodeURIComponent(id));
        pollFails = 0;
        if (data.state === 'ready') { showResult(data, info); done(); return; }
        if (data.state === 'error' || data.state === 'cancelled') {
            done();
            if (data.state === 'error') showToast(data.error || 'Narration failed.', 'error');
            return;
        }
        $('status').textContent = data.phase + '… Longer chapters can take a few minutes.';
        poll = setTimeout(() => check(id, info), 1000);
    } catch (e) {
        if (++pollFails < 3) { poll = setTimeout(() => check(id, info), 2000); return; }
        done();
        showToast(e.message, 'error');
    }
}

// The first PREVIEW_CHARS characters, cut at a sentence end if one is far enough in, else at a word.
function openingOf(text) {
    const characters = [...text];
    if (characters.length <= PREVIEW_CHARS) return text;
    const opening = characters.slice(0, PREVIEW_CHARS).join('');
    const sentenceEnd = Math.max(opening.lastIndexOf('. '), opening.lastIndexOf('! '), opening.lastIndexOf('? '));
    if (sentenceEnd !== -1 && charCount(opening.slice(0, sentenceEnd)) > 150) return opening.slice(0, sentenceEnd + 1);
    const wordEnd = opening.lastIndexOf(' ');
    return wordEnd > 0 ? opening.slice(0, wordEnd) : opening;
}

async function generate(isSample) {
    working = true;
    cancelPending = false;
    pollFails = 0;
    updateControls();
    $('statusBox').classList.remove('hidden');
    $('status').textContent = 'Starting your narrator…';
    const info = {
        title: $('title').value.trim() || 'Untitled chapter',
        voice: voices.find(v => v.id === $('voice').value)?.name || 'Narrator',
        sample: isSample,
    };
    try {
        const story = $('story').value;
        const text = isSample ? openingOf(story) : story;
        const data = await api('/generate', {
            text, voice: $('voice').value,
            speed: Number($('speed').value), pause: Number($('pause').value),
        });
        job = data.id;
        if (cancelPending) api('/cancel', { id: job }).catch(() => {});
        check(job, info);
    } catch (e) {
        done();
        showToast(e.message, 'error');
    }
}

$('story').addEventListener('input', () => { updateStory(); saveDraftSoon(); });
$('title').addEventListener('input', saveDraftSoon);
for (const id of ['speed', 'pause', 'voice']) $(id).addEventListener('input', updateSettings);
$('saveBtn').onclick = () => saveDraft(false);
// Flush a pending debounced save if the tab closes mid-pause.
addEventListener('pagehide', () => { if (draftTimer) saveDraft(true); });

$('sampleBtn').onclick = async () => {
    if ($('story').value && !await confirmAction('Replace your current text with a sample story?', 'Replace')) return;
    $('story').value = SAMPLE;
    $('title').value = 'The house at the end of the valley';
    updateStory();
    saveDraft(true);
};

$('importBtn').onclick = () => $('fileInput').click();
$('fileInput').onchange = async () => {
    const file = $('fileInput').files[0];
    if (!file) return;
    if ($('story').value && !await confirmAction('Replace your current text with this file?', 'Replace')) {
        $('fileInput').value = '';
        return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
        showToast(`Please choose a .txt file smaller than ${Math.round(MAX_IMPORT_BYTES / 1000)} KB.`, 'error');
    } else {
        try {
            $('story').value = await file.text();
            if (!$('title').value) $('title').value = file.name.replace(/\.txt$/i, '').slice(0, MAX_TITLE);
            updateStory();
            saveDraft(true);
        } catch { showToast('That text file could not be opened.', 'error'); }
    }
    $('fileInput').value = '';
};

$('generateBtn').onclick = () => generate(false);
$('previewBtn').onclick = () => generate(true);
$('cancelBtn').onclick = async () => {
    if (!job) {
        if (working) { cancelPending = true; $('status').textContent = 'Cancelling…'; }
        return;
    }
    try { await api('/cancel', { id: job }); $('status').textContent = 'Cancelling…'; }
    catch (e) { showToast(e.message, 'error'); }
};

const voiceKey = v => v.voiceURI || v.name;

function fillDeviceVoices(settled = false) {
    deviceVoices = hasSpeech ? localVoices(speechSynthesis.getVoices()) : [];
    const sel = $('deviceVoice');
    const keep = sel.value;
    sel.replaceChildren(...deviceVoices.map(v => new Option(`${v.name} (${v.lang})`, voiceKey(v))));
    const fallback = defaultVoice(deviceVoices, navigator.language);
    sel.value = deviceVoices.some(v => voiceKey(v) === keep) ? keep : (fallback ? voiceKey(fallback) : '');
    const available = deviceVoices.length > 0;
    $('readAloudBox').classList.toggle('hidden', !available);
    // getVoices() is often empty at first, so only claim "unavailable" once voices have had a chance to load.
    $('readAloudNone').classList.toggle('hidden', available || (hasSpeech && !settled));
    updateControls();
}

function setReadingUI(on) {
    $('readBtn').classList.toggle('hidden', on);
    $('readControls').classList.toggle('hidden', !on);
    $('pauseReadBtn').textContent = 'Pause';
    $('deviceVoice').disabled = on;
    if (!on) $('nowReadingBox').classList.add('hidden');
}

function showNowReading() {
    const { sentences, items, i } = reading;
    const n = items[i].sentence;
    $('nowReading').textContent = sentences[n].text;
    $('nowCount').textContent = `Sentence ${n + 1} of ${sentences.length}`;
    $('nowReadingBox').classList.remove('hidden');
}

function stopReading() {
    readRun++;
    if (reading) clearTimeout(reading.timer);
    reading = null;
    if (hasSpeech) {
        speechSynthesis.cancel();
        speechSynthesis.resume(); // Chrome stays paused after cancel(), which would mute the next run.
    }
    setReadingUI(false);
}

function speakItem(run) {
    const item = reading.items[reading.i];
    const u = new SpeechSynthesisUtterance(item.text);
    u.voice = reading.voice;
    u.lang = reading.voice.lang;
    u.rate = Number($('speed').value);
    u.onend = () => { if (run === readRun) nextItem(run); };
    u.onerror = e => {
        // Pausing can surface as interrupted/canceled; outside interruptions stop the run instead of stalling it.
        if (run !== readRun || (reading.paused && (e.error === 'canceled' || e.error === 'interrupted'))) return;
        stopReading();
        showToast(`Read aloud stopped (${e.error}).`, 'error');
    };
    showNowReading();
    speechSynthesis.speak(u);
}

function nextItem(run) {
    const item = reading.items[reading.i++];
    if (reading.i >= reading.items.length) { stopReading(); return; }
    const gap = item.isSentenceEnd ? Number($('pause').value) * 1000 : 0;
    // Pause landed as the piece ended: park the gap so Resume continues from here.
    if (reading.paused) Object.assign(reading, { inGap: true, gapLeft: gap });
    else if (gap > 0) waitGap(run, gap);
    else speakItem(run);
}

function waitGap(run, ms) {
    clearTimeout(reading.timer);
    reading.inGap = true;
    reading.gapEnds = Date.now() + ms;
    reading.timer = setTimeout(() => {
        if (run !== readRun) return;
        reading.inGap = false;
        reading.timer = null;
        speakItem(run);
    }, ms);
}

function startReading() {
    stopReading();
    const voice = deviceVoices.find(v => voiceKey(v) === $('deviceVoice').value);
    const sentences = splitSentences($('story').value);
    const items = chunkLong(sentences);
    if (!voice) return;
    if (!items.length) { showToast('There is nothing to read aloud.'); return; }
    reading = { sentences, items, i: 0, voice, timer: null, inGap: false, gapEnds: 0, gapLeft: 0, paused: false };
    setReadingUI(true);
    // Called straight from the click: Safari only allows speech started by a user action.
    speakItem(readRun);
}

function togglePause() {
    if (!reading) return;
    reading.paused = !reading.paused;
    $('pauseReadBtn').textContent = reading.paused ? 'Resume' : 'Pause';
    if (reading.paused) {
        if (reading.inGap) {
            clearTimeout(reading.timer);
            reading.timer = null;
            reading.gapLeft = Math.max(0, reading.gapEnds - Date.now());
        } else speechSynthesis.pause();
    } else {
        speechSynthesis.resume();
        if (reading.inGap) waitGap(readRun, reading.gapLeft);
    }
}

$('readBtn').onclick = startReading;
$('pauseReadBtn').onclick = togglePause;
$('stopReadBtn').onclick = stopReading;
$('deviceVoice').addEventListener('change', updateControls);
addEventListener('pagehide', stopReading);

if (hasSpeech) {
    speechSynthesis.addEventListener('voiceschanged', () => fillDeviceVoices(true));
    setTimeout(() => fillDeviceVoices(true), 1500);
}
fillDeviceVoices();

const draft = loadJSON(DRAFT_KEY, d => d && typeof d === 'object', () => null);
if (draft) {
    $('story').value = typeof draft.text === 'string' ? draft.text : '';
    $('title').value = typeof draft.title === 'string' ? draft.title.slice(0, MAX_TITLE) : '';
}

// The sidecar can be briefly down (deploy rebuild, restart), so retry before giving up.
async function loadStatus(attempt = 0) {
    try { return await api('/status'); }
    catch (e) {
        // Retry network failures and 5xx only; a 4xx won't fix itself.
        if (attempt >= 4 || (e.status && e.status < 500)) throw e;
        await new Promise(r => setTimeout(r, 1000 * 2 ** attempt)); // 1, 2, 4, 8s
        return loadStatus(attempt + 1);
    }
}

loadStatus().then(data => {
    voices = Array.isArray(data.voices) ? data.voices : [];
    if (Number.isFinite(data.maxChars) && data.maxChars > 0) maxChars = data.maxChars;
    if (Number.isFinite(data.ttlHours) && data.ttlHours > 0) ttlHours = data.ttlHours;
    $('ttlText').textContent = ttlLabel();
    $('voice').replaceChildren(...(voices.length ? voices.map(v => new Option(v.name, v.id)) : [new Option('No voices available', '')]));
    if (data.busy) showToast('Someone else is narrating right now. Please try again shortly.');
    updateStory();
    updateSettings();
}).catch(e => {
    $('voice').replaceChildren(new Option('Unavailable', ''));
    showToast(e.message || 'The narration service is not responding.', 'error');
});

updateStory();
updateSettings();
</script>

<?php include 'includes/footer.php'; ?>
