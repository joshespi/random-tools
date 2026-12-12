<?php
include 'includes/header.php';
?>

<div class="grid grid-cols-1 lg:grid-cols-5 gap-5">

    <!-- Left: coin + flip -->
    <div class="lg:col-span-3 space-y-3">
        <div class="panel p-5 text-center space-y-5">
            <div class="coin-stage">
                <div class="coin-toss" id="coinToss">
                    <div class="coin" id="coin">
                        <div class="coin-face coin-front font-mono">H</div>
                        <div class="coin-face coin-back font-mono">T</div>
                    </div>
                </div>
            </div>

            <button id="flipBtn" onclick="doFlip()"
                    class="w-full py-4 btn-cta text-xl">
                Flip
            </button>
            <div id="flipResultLabel" class="text-xs text-subtle font-mono h-4" aria-live="polite"></div>
        </div>
    </div>

    <!-- Right: tally + history -->
    <div class="lg:col-span-2 space-y-3">
        <div class="panel p-4">
            <div class="eyebrow mb-3">Tally</div>
            <div class="grid grid-cols-3 gap-2 text-center">
                <div>
                    <div id="headsCount" class="text-2xl font-extrabold font-mono text-ink">0</div>
                    <div class="text-xs text-subtle mt-1">Heads</div>
                </div>
                <div>
                    <div id="tailsCount" class="text-2xl font-extrabold font-mono text-ink">0</div>
                    <div class="text-xs text-subtle mt-1">Tails</div>
                </div>
                <div>
                    <div id="streakCount" class="text-2xl font-extrabold font-mono text-accent">0</div>
                    <div id="streakLabel" class="text-xs text-subtle mt-1">Streak</div>
                </div>
            </div>
            <button onclick="resetTally()"
                    class="w-full mt-4 btn-ghost">
                Reset tally
            </button>
        </div>

        <div class="panel overflow-hidden">
            <div class="panel-head">
                Recent flips
            </div>
            <div id="flipHistory" class="flex flex-wrap gap-1.5 p-4 max-h-28 overflow-y-auto">
                <span class="text-subtle text-sm">No flips yet</span>
            </div>
        </div>
    </div>
</div>


<script>
const STORAGE_KEY = 'randomizer_coin_v1';
const FACE_NAME   = { H: 'Heads', T: 'Tails' };

function defaultState() {
    return { heads: 0, tails: 0, streak: { face: null, count: 0 }, history: [] };
}

function saveState() {
    saveJSON(STORAGE_KEY, state);
}

let state = loadJSON(STORAGE_KEY, p => p && typeof p.heads === 'number', defaultState);
{
    // Older or hand-edited storage may lack fields; fill them from defaults.
    const d = defaultState();
    state = { ...d, ...state };
    if (!state.streak || typeof state.streak !== 'object') state.streak = d.streak;
    if (!Array.isArray(state.history)) state.history = [];
}
let coinRotation = 0;

const flipBtn         = document.getElementById('flipBtn');
const coinEl          = document.getElementById('coin');
const tossEl          = document.getElementById('coinToss');
const flipResultLabelEl = document.getElementById('flipResultLabel');
const headsCountEl    = document.getElementById('headsCount');
const tailsCountEl    = document.getElementById('tailsCount');
const streakCountEl   = document.getElementById('streakCount');
const flipHistoryEl   = document.getElementById('flipHistory');
const streakLabelEl   = document.getElementById('streakLabel');

function doFlip() {
    flipBtn.disabled = true;

    const result = randInt(2) === 0 ? 'H' : 'T';

    const spins = 4 + Math.floor(Math.random() * 2);
    const mod = coinRotation % 360;
    const faceOffset = result === 'T' ? 180 : 0;
    const delta = spins * 360 + ((faceOffset - mod + 360) % 360);
    coinRotation += delta;

    coinEl.style.transform = `rotateY(${coinRotation}deg)`;

    tossEl.classList.remove('tossing');
    void tossEl.offsetWidth;
    tossEl.classList.add('tossing');

    const reduceMotion = prefersReducedMotion();
    setTimeout(() => finishFlip(result), reduceMotion ? 50 : 1100);
}

function finishFlip(result) {
    updateTally(result);
    pushFlipHistory(result);
    flipResultLabelEl.textContent = FACE_NAME[result];
    flipBtn.disabled = false;
}

function updateTally(result) {
    if (result === 'H') state.heads++; else state.tails++;
    if (state.streak.face === result) {
        state.streak.count++;
    } else {
        state.streak = { face: result, count: 1 };
    }
    saveState();
    renderTally();
}

function renderTally() {
    headsCountEl.textContent = state.heads;
    tailsCountEl.textContent = state.tails;
    streakCountEl.textContent = state.streak.count;
    streakLabelEl.textContent = state.streak.face ? 'Streak (' + FACE_NAME[state.streak.face].toLowerCase() + ')' : 'Streak';
}

function pushFlipHistory(face) {
    pushCapped(state.history, { face, ts: Date.now() }, 200);
    saveState();
    renderFlipHistory();
}

function renderFlipHistory() {
    renderCappedList(flipHistoryEl, state.history, 40, (h, idx) => {
        const isLatest = idx === 0;
        const isHeads = h.face === 'H';
        return `<span class="w-7 h-7 flex items-center justify-center rounded-full text-xs font-mono font-bold
                     ${isHeads ? 'bg-raised text-ink-soft border border-edge-strong' : 'bg-accent-wash/60 text-accent-pale border border-accent-deep'}
                     ${isLatest ? 'ring-1 ring-accent-strong' : ''}">${h.face}</span>`;
    }, '<span class="text-subtle text-sm">No flips yet</span>');
}

async function resetTally() {
    // A flip in progress would write its result into the fresh tally.
    if (flipBtn.disabled) return;
    if (!await confirmAction('Reset tally, streak, and history?', 'Reset')) return;
    if (flipBtn.disabled) return;
    state = defaultState();
    saveState();
    renderTally();
    renderFlipHistory();
    flipResultLabelEl.textContent = '';
}

function init() {
    const last = state.history[state.history.length - 1];
    if (last && last.face === 'T') {
        coinRotation = 180;
        coinEl.style.transition = 'none';
        coinEl.style.transform = 'rotateY(180deg)';
        void coinEl.offsetWidth;
        coinEl.style.transition = '';
    }
    if (last) flipResultLabelEl.textContent = FACE_NAME[last.face];
    renderTally();
    renderFlipHistory();
}

bindActionKey('flipBtn');
init();
</script>

<?php include 'includes/footer.php'; ?>
