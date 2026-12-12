<?php
$wordCount   = 4;
$delimiter   = 'symbol';
$customDelim = '';
$caseMode    = 'random';
$appendNum   = false;
$appendSym   = false;
$quantity    = 5;

$delimOptions = [
    'symbol' => 'Random symbol  —  word!word',
    '-'      => 'Dash  —  word-word',
    '_'      => 'Underscore  —  word_word',
    '.'      => 'Dot  —  word.word',
    ' '      => 'Space  —  word word',
    ''       => 'None  —  wordword',
    'number' => 'Digit between  —  word3word',
    'custom' => 'Custom…',
];

include 'includes/header.php';
?>

<div class="grid grid-cols-1 lg:grid-cols-5 gap-5">

    <form id="phraseForm" class="lg:col-span-2 space-y-3" onsubmit="event.preventDefault();">
        <div class="panel p-5 space-y-5">

            <div class="eyebrow">Options</div>

            <div>
                <div class="flex justify-between mb-2">
                    <label for="wordCount" class="text-sm text-muted">Word count</label>
                    <span id="wcLabel" class="text-sm font-mono text-accent"><?= $wordCount ?></span>
                </div>
                <input type="range" id="wordCount" name="word_count" min="2" max="10" value="<?= $wordCount ?>"
                       oninput="document.getElementById('wcLabel').textContent = this.value"
                       class="w-full">
            </div>

            <div>
                <label for="delimSelect" class="block text-sm text-muted mb-2">Delimiter</label>
                <select name="delimiter" id="delimSelect" onchange="toggleCustom(this.value)"
                        class="input">
                    <?php foreach ($delimOptions as $val => $label): ?>
                        <option value="<?= htmlspecialchars($val) ?>" <?= $delimiter === $val ? 'selected' : '' ?>>
                            <?= htmlspecialchars($label) ?>
                        </option>
                    <?php endforeach; ?>
                </select>
                <input type="text" name="custom_delim" id="customDelimInput"
                       value="<?= htmlspecialchars($customDelim) ?>"
                       placeholder="e.g.  ::  or  ~" aria-label="Custom delimiter"
                       class="mt-2 input <?= $delimiter === 'custom' ? '' : 'hidden' ?>">
            </div>

            <div>
                <label class="block text-sm text-muted mb-2">Capitalisation</label>
                <div class="grid grid-cols-2 gap-y-2 gap-x-4">
                    <?php foreach (['random' => 'Random caps', 'lower' => 'all lowercase', 'upper' => 'ALL UPPERCASE', 'title' => 'Title Case', 'camel' => 'camelCase'] as $val => $label): ?>
                        <label class="flex items-center gap-2 cursor-pointer">
                            <input type="radio" name="case_mode" value="<?= $val ?>" <?= $caseMode === $val ? 'checked' : '' ?>
                                   class="accent-accent-strong">
                            <span class="text-sm text-ink-dim font-mono"><?= htmlspecialchars($label) ?></span>
                        </label>
                    <?php endforeach; ?>
                </div>
            </div>

            <div>
                <label class="block text-sm text-muted mb-2">Append</label>
                <div class="space-y-2">
                    <label class="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" name="append_num" <?= $appendNum ? 'checked' : '' ?> class="accent-accent-strong">
                        <span class="text-sm text-ink-dim">Random 2-digit number</span>
                    </label>
                    <label class="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" name="append_sym" <?= $appendSym ? 'checked' : '' ?> class="accent-accent-strong">
                        <span class="text-sm text-ink-dim">Random symbol  ( ! @ # $ … )</span>
                    </label>
                </div>
            </div>

            <div>
                <label for="quantity" class="block text-sm text-muted mb-2">How many</label>
                <input type="number" id="quantity" name="quantity" min="1" max="20" value="<?= $quantity ?>"
                       class="input">
            </div>
        </div>

        <button type="button" id="rerollBtn" disabled
                class="w-full py-3.5 btn-cta text-lg disabled:opacity-50 disabled:cursor-not-allowed">
            Re-roll
        </button>
    </form>

    <div class="lg:col-span-3 order-first lg:order-none">
        <div id="phraseError" class="hidden panel px-4 py-3 mb-2 text-sm text-yellow-600" role="alert"></div>
        <div id="phraseList" class="space-y-2"></div>
        <div class="mt-3 text-xs text-subtle font-mono flex flex-wrap gap-x-4 gap-y-1">
            <span id="poolSize">pool: loading…</span>
            <span id="entropySummary"></span>
            <span>click a passphrase to select all</span>
        </div>
    </div>
</div>

<script>
let WORDS     = [];
const SYMBOLS = ['!','@','#','$','%','^','&','*'];

function getSettings() {
    const f = document.getElementById('phraseForm');
    return {
        count:       Math.max(2, Math.min(10, parseInt(f.word_count.value, 10) || 4)),
        delimiter:   f.delimiter.value,
        customDelim: f.custom_delim.value,
        caseMode:    f.case_mode.value,
        appendNum:   f.append_num.checked,
        appendSym:   f.append_sym.checked,
        quantity:    Math.max(1, Math.min(20, parseInt(f.quantity.value, 10) || 5)),
    };
}

function applyCase(word, mode, isFirst) {
    if (mode === 'upper') return word.toUpperCase();
    const lower = word.toLowerCase();
    if (mode === 'title')  return lower.charAt(0).toUpperCase() + lower.slice(1);
    if (mode === 'camel')  return isFirst ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    if (mode === 'random') return randInt(2) ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    return lower;
}

function buildPhrase(s) {
    const want = Math.min(s.count, WORDS.length);
    const picked = [];
    const used = new Set();
    while (picked.length < want) {
        const i = randInt(WORDS.length);
        if (used.has(i)) continue;
        used.add(i);
        picked.push(applyCase(WORDS[i], s.caseMode, picked.length === 0));
    }

    let phrase;
    if (s.delimiter === 'symbol' || s.delimiter === 'number') {
        const parts = [];
        const sep = s.delimiter === 'symbol'
            ? () => SYMBOLS[randInt(SYMBOLS.length)]
            : () => String(randInt(10));
        picked.forEach((w, j) => {
            parts.push(w);
            if (j < picked.length - 1) parts.push(sep());
        });
        phrase = parts.join('');
    } else {
        phrase = picked.join(s.delimiter === 'custom' ? s.customDelim : s.delimiter);
    }

    if (s.appendNum) phrase += String(10 + randInt(90));
    if (s.appendSym) phrase += SYMBOLS[randInt(SYMBOLS.length)];

    return phrase;
}

function entropyBits(s) {
    let bits = s.count * Math.log2(WORDS.length);
    if (s.delimiter === 'number') bits += (s.count - 1) * Math.log2(10);
    if (s.delimiter === 'symbol') bits += (s.count - 1) * Math.log2(SYMBOLS.length);
    if (s.caseMode === 'random')  bits += s.count;
    if (s.appendNum) bits += Math.log2(90);
    if (s.appendSym) bits += Math.log2(SYMBOLS.length);
    return Math.round(bits);
}

function strengthLabel(bits) {
    if (bits < 40) return { label: 'weak',      cls: 'text-yellow-600' };
    if (bits < 60) return { label: 'okay',      cls: 'text-muted'   };
    if (bits < 80) return { label: 'strong',    cls: 'text-emerald-500'};
    return            { label: 'excellent', cls: 'text-emerald-400'};
}

function render() {
    if (!WORDS.length) return;
    const s = getSettings();
    const list = document.getElementById('phraseList');
    const phrases = [];
    for (let i = 0; i < s.quantity; i++) phrases.push(buildPhrase(s));

    list.innerHTML = phrases.map(p => `
        <div class="panel px-4 py-3 flex items-center gap-3">
            <code class="flex-1 font-mono text-sm text-ink break-all select-all tracking-wide">${escHtml(p)}</code>
            <button type="button" data-phrase="${escHtml(p)}"
                    class="phrase-copy shrink-0 px-3 py-1 btn-secondary text-xs text-subtle hover:text-ink-dim transition-colors font-mono">
                copy
            </button>
        </div>
    `).join('');

    const bits = entropyBits(s);
    const st = strengthLabel(bits);
    document.getElementById('entropySummary').innerHTML =
        `~${bits} bits <span class="${st.cls}">${st.label}</span>`;
}

function toggleCustom(val) {
    const el = document.getElementById('customDelimInput');
    el.classList.toggle('hidden', val !== 'custom');
    if (val === 'custom') el.focus();
}

const SETTINGS_KEY = 'randomizer_passphrase_v1';
const FIELDS = ['word_count', 'delimiter', 'custom_delim', 'case_mode', 'quantity'];

function saveSettings() {
    const f = document.getElementById('phraseForm');
    const data = { append_num: f.append_num.checked, append_sym: f.append_sym.checked };
    FIELDS.forEach(k => { data[k] = f[k].value; });
    saveJSON(SETTINGS_KEY, data);
}

function restoreSettings() {
    const f = document.getElementById('phraseForm');
    const data = loadJSON(SETTINGS_KEY, p => p && typeof p === 'object', () => null);
    if (!data) return;
    FIELDS.forEach(k => { if (data[k] !== undefined) f[k].value = data[k]; });
    // "None" is a real option with value "", so only fall back when the saved value no longer exists.
    if (![...f.delimiter.options].some(o => o.value === data.delimiter)) f.delimiter.value = 'symbol';
    f.append_num.checked = !!data.append_num;
    f.append_sym.checked = !!data.append_sym;
    document.getElementById('wcLabel').textContent = f.word_count.value;
    document.getElementById('customDelimInput').classList.toggle('hidden', f.delimiter.value !== 'custom');
}

document.getElementById('phraseList').addEventListener('click', e => {
    const btn = e.target.closest('.phrase-copy');
    if (btn) copyText(btn, btn.dataset.phrase);
});
document.getElementById('phraseForm').addEventListener('input', () => { saveSettings(); render(); });
document.getElementById('rerollBtn').addEventListener('click', render);

restoreSettings();

// The word list is a static file (built from includes/words.php), so the browser can cache it between visits.
fetch('/assets/words.json?v=<?= rawurlencode($appVersion) ?>')
    .then(r => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    })
    .then(list => {
        if (!Array.isArray(list) || !list.length) throw new Error('empty word list');
        WORDS = list;
        document.getElementById('poolSize').textContent = `pool: ${WORDS.length} words`;
        document.getElementById('rerollBtn').disabled = false;
        render();
    })
    .catch(() => {
        document.getElementById('poolSize').textContent = 'pool: unavailable';
        const err = document.getElementById('phraseError');
        err.textContent = 'Could not load the word list. Check your connection and reload the page.';
        err.classList.remove('hidden');
    });
</script>

<?php include 'includes/footer.php'; ?>
