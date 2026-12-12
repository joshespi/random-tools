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

            <p class="text-xs text-subtle">Your text is sent to the server to be narrated. Generated MP3s are deleted after <span id="ttlText">24 hours</span>.</p>

            <div class="space-y-2">
                <button type="button" id="generateBtn" disabled class="w-full py-3 btn-cta text-lg">Generate narration</button>
                <button type="button" id="previewBtn" disabled class="w-full py-2 btn-secondary text-sm text-ink-dim disabled:opacity-50 disabled:cursor-not-allowed">Try the opening first</button>
                <p class="text-xs text-subtle text-center">Preview reads the first ~<?= $previewChars ?> characters.</p>
            </div>

            <div id="statusBox" role="status" class="hidden flex items-center justify-between gap-3 rounded-lg border border-edge-strong bg-sunken px-3 py-2">
                <span id="status" class="text-sm text-ink-soft"></span>
                <button type="button" id="cancelBtn" class="btn-ghost">Cancel</button>
            </div>
        </div>

        <div class="panel overflow-hidden">
            <div class="panel-head">Listening room</div>
            <div class="p-4 space-y-3">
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

<script>
const API = '/storyvoice/api';
// MP3s are served beside the API; /api/jobs/:id returns just the file name.
const AUDIO = '/storyvoice/audio/';
const DRAFT_KEY = 'storyvoice-draft';
const MAX_TITLE = <?= $maxTitle ?>, PREVIEW_CHARS = <?= $previewChars ?>, MAX_IMPORT_BYTES = <?= $maxImportBytes ?>;
const SAMPLE = 'The last light in the valley belonged to a house that nobody remembered building.\n\nMara stopped at the gate. In her pocket, the brass key had begun to warm. Somewhere beyond the dark windows, a piano played three uncertain notes, then waited.\n\nShe had walked this road a hundred times. Tonight, for the first time, it seemed to be waiting for her.';
const $ = id => document.getElementById(id);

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
    const ok = !working && voices.length > 0 && text.trim().length > 0;
    $('generateBtn').disabled = !ok || (chars ?? charCount(text)) > maxChars;
    $('previewBtn').disabled = !ok;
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
