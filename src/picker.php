<?php
include 'includes/header.php';
?>

<div class="grid grid-cols-1 lg:grid-cols-5 gap-5">

    <!-- Left: option management -->
    <div class="lg:col-span-3 space-y-3">

        <!-- Set selector -->
        <div class="rounded-xl p-4 border border-zinc-800 bg-zinc-925">
            <div class="flex flex-wrap items-center gap-2">
                <span class="text-xs text-zinc-500 font-medium uppercase tracking-widest">Set</span>
                <select id="setSelect" aria-label="Set"
                        class="flex-1 min-w-0 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm text-zinc-100 focus:outline-none focus:ring-1 focus:ring-copper-600">
                </select>
                <button onclick="promptNewSet()"
                        class="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg text-sm text-zinc-300 transition-colors">
                    New
                </button>
                <button onclick="renameCurrentSet()"
                        class="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg text-sm text-zinc-300 transition-colors">
                    Rename
                </button>
                <button onclick="deleteCurrentSet()"
                        class="px-3 py-1.5 bg-transparent hover:bg-red-950/40 border border-zinc-800 hover:border-red-900 rounded-lg text-sm text-red-700 hover:text-red-500 transition-colors">
                    Delete
                </button>
                <button onclick="resetToDefaults()"
                        class="px-3 py-1.5 bg-transparent border border-zinc-800 rounded-lg text-xs text-zinc-500 hover:text-zinc-400 transition-colors">
                    Defaults
                </button>
            </div>
        </div>

        <!-- Options list -->
        <div class="rounded-xl border border-zinc-800 overflow-hidden bg-zinc-925">
            <div class="flex items-center gap-2 px-4 py-2.5 border-b border-zinc-800 text-xs text-zinc-500 font-medium uppercase tracking-widest">
                <span class="flex-1">Option</span>
                <span class="w-20 text-center">Weight</span>
                <span class="w-12 text-right">Chance</span>
                <span class="w-8"></span>
                <span class="w-8"></span>
            </div>
            <div id="optionList" class="divide-y divide-zinc-800/60"></div>
            <!-- Add row -->
            <div class="flex items-center gap-2 px-4 py-3 border-t border-zinc-800">
                <input id="newName" type="text" placeholder="Add an option..." aria-label="New option name"
                       class="flex-1 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-copper-600">
                <input id="newWeight" type="number" min="1" value="1" aria-label="New option weight"
                       class="w-20 bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-100 text-center focus:outline-none focus:ring-1 focus:ring-copper-600">
                <button onclick="addOption()" aria-label="Add option"
                        class="w-8 h-8 flex items-center justify-center bg-copper-700 hover:bg-copper-600 rounded-lg text-white text-xl font-bold leading-none transition-colors">
                    +
                </button>
            </div>
        </div>

        <!-- Import / Export -->
        <div class="flex flex-wrap gap-2">
            <button onclick="exportSet()"
                    class="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg text-xs text-zinc-400 transition-colors">
                Export JSON
            </button>
            <label class="cursor-pointer px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg text-xs text-zinc-400 transition-colors">
                Import JSON
                <input type="file" accept=".json,application/json" class="hidden" onchange="importSet(event)">
            </label>
            <button onclick="clearHistory()"
                    class="px-3 py-1.5 bg-transparent border border-zinc-800 rounded-lg text-xs text-zinc-500 hover:text-zinc-400 transition-colors">
                Clear history
            </button>
        </div>
    </div>

    <!-- Right: pick + result -->
    <div class="lg:col-span-2 space-y-3">

        <div class="rounded-xl p-5 border border-zinc-800 text-center space-y-5 bg-zinc-925">
            <button id="pickBtn" onclick="doPick()"
                    class="w-full py-4 bg-copper-700 hover:bg-copper-600 active:scale-95 rounded-xl text-white font-bold text-xl tracking-tight transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100">
                Pick
            </button>
            <div id="result" class="min-h-[72px] flex items-center justify-center">
                <span class="text-zinc-500 text-sm">Press Pick to choose</span>
            </div>
            <div id="weightNote" class="text-xs text-zinc-500 hidden"></div>
            <div id="pickStatus" class="sr-only" aria-live="polite"></div>
            <label class="flex items-center justify-center gap-2 text-xs text-zinc-500 cursor-pointer">
                <input type="checkbox" id="avoidLast" class="accent-copper-600">
                Don't repeat the last pick
            </label>
        </div>

        <div class="rounded-xl border border-zinc-800 overflow-hidden bg-zinc-925">
            <div class="px-4 py-2.5 border-b border-zinc-800 text-xs text-zinc-500 font-medium uppercase tracking-widest">
                Recent picks
            </div>
            <div id="historyList" class="divide-y divide-zinc-800/60 max-h-64 overflow-y-auto">
                <div class="px-4 py-3 text-zinc-500 text-sm">No picks yet</div>
            </div>
        </div>
    </div>
</div>

<script>
const STORAGE_KEY = 'randomizer_picker_v1';
const DAY_NAMES   = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TODAY       = new Date().getDay();
const CAL_ICON    = `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.5 0a.5.5 0 0 1 .5.5V1h8V.5a.5.5 0 0 1 1 0V1h1a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2h1V.5a.5.5 0 0 1 .5-.5zM1 4v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V4H1z"/></svg>`;

const expandedRows = new Set();

function defaultState() {
    return {
        sets: {
            'Lunch': [
                { name: "Freddy's",       weight: 1 },
                { name: 'JJs',            weight: 3 },
                { name: 'Mosidas',        weight: 1 },
                { name: 'Thai',           weight: 2 },
                { name: 'Great Steak',    weight: 3 },
                { name: 'Mcdonalds',      weight: 1 },
                { name: 'Taco Bell',      weight: 2 },
                { name: 'KFC',            weight: 1 },
                { name: 'Arbys',          weight: 1 },
                { name: 'Cafe Rio',       weight: 1 },
                { name: 'Little Ceasers', weight: 1 },
                { name: 'Betos',          weight: 1 },
                { name: "Cane's",         weight: 1 },
                { name: 'Burger King',    weight: 1 },
                { name: "Wendy's",        weight: 1 },
            ]
        },
        current: 'Lunch',
        history: []
    };
}

function saveState() {
    saveJSON(STORAGE_KEY, state);
}

let state = loadJSON(STORAGE_KEY, p => p && p.sets, defaultState);

function effectiveWeight(opt) {
    const bonus = (opt.days || {})[TODAY] || 0;
    return Math.max(0, Number(opt.weight) + Number(bonus));
}

function buildPairs(options, excludeName = null) {
    const pairs = [];
    let total = 0;
    for (const o of options) {
        if (o.name === excludeName) continue;
        const w = effectiveWeight(o);
        if (w > 0) { pairs.push([o, w]); total += w; }
    }
    return { pairs, total };
}

function weightedPick(pairs, total) {
    if (total <= 0) return null;
    let r = Math.random() * total;
    for (const pair of pairs) {
        r -= pair[1];
        if (r <= 0) return pair;
    }
    return pairs[pairs.length - 1];
}

function renderSetSelect() {
    const sel = document.getElementById('setSelect');
    sel.innerHTML = '';
    Object.keys(state.sets).forEach(name => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        if (name === state.current) opt.selected = true;
        sel.appendChild(opt);
    });
}

function renderOptions() {
    const list = document.getElementById('optionList');
    const options = state.sets[state.current] || [];

    if (options.length === 0) {
        list.innerHTML = '<div class="px-4 py-4 text-zinc-500 text-sm">No options yet — add one below.</div>';
        return;
    }

    const effs  = options.map(effectiveWeight);
    const total = effs.reduce((s, w) => s + w, 0);

    list.innerHTML = options.map((opt, i) => {
        const eff  = effs[i];
        const pct  = total > 0 ? Math.round((eff / total) * 100) : 0;
        const days = opt.days || {};
        const hasModifiers = Object.values(days).some(v => Number(v) !== 0);
        const expanded = expandedRows.has(opt);

        return `<div>
            <div class="flex items-center gap-2 px-4 py-2.5 hover:bg-zinc-800/30 transition-colors">
                <input type="text" aria-label="Option name"
                       value="${escHtml(opt.name)}"
                       onchange="updateOption(${i}, 'name', this.value)"
                       class="flex-1 bg-transparent border border-transparent hover:border-zinc-700 focus:border-copper-700 rounded px-2 py-1 text-sm text-zinc-200 focus:outline-none focus:bg-zinc-800">
                <input type="number" min="1" aria-label="Weight"
                       value="${Number(opt.weight)}"
                       onchange="updateOption(${i}, 'weight', this.value)"
                       class="w-16 bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-sm text-zinc-200 text-center focus:outline-none focus:ring-1 focus:ring-copper-600">
                <span class="w-10 text-right text-xs font-mono ${eff === 0 ? 'text-zinc-600' : 'text-zinc-500'}">${eff === 0 ? 'skip' : pct + '%'}</span>
                <button onclick="toggleDays(${i})"
                        title="Day-of-week bonuses" aria-label="Day-of-week bonuses" aria-expanded="${expanded}"
                        class="w-7 h-7 flex items-center justify-center rounded transition-colors ${hasModifiers || expanded ? 'text-copper-500' : 'text-zinc-500 hover:text-zinc-400'}">
                    ${CAL_ICON}
                </button>
                <button onclick="removeOption(${i})" aria-label="Remove option"
                        class="w-7 h-7 flex items-center justify-center text-zinc-500 hover:text-red-500 hover:bg-red-950/30 rounded transition-colors text-sm">
                    &#x2715;
                </button>
            </div>
            ${expanded ? `<div class="px-4 pb-3 pt-2 border-t border-zinc-800/50">
                <div class="flex justify-between gap-1">${renderDayEditor(days, i)}</div>
                <p class="text-xs text-zinc-500 mt-2 font-mono">Bonus added to base weight each day. Negative reduces chance; effective 0 or less = skipped today.</p>
            </div>` : ''}
        </div>`;
    }).join('');
}

function renderDayEditor(days, i) {
    return DAY_NAMES.map((d, di) => {
        const val     = Number(days[di] || 0);
        const isToday = di === TODAY;
        return `<div class="flex flex-col items-center gap-1">
            <span class="text-xs font-mono ${isToday ? 'text-copper-500' : 'text-zinc-500'}">${d}</span>
            <input type="number" value="${val}" aria-label="${d} bonus"
                   onchange="updateDayWeight(${i}, ${di}, this.value)"
                   class="w-10 bg-zinc-900 border ${isToday ? 'border-copper-900' : 'border-zinc-800'} rounded px-1 py-0.5 text-xs text-zinc-300 text-center focus:outline-none focus:ring-1 focus:ring-copper-600">
        </div>`;
    }).join('');
}

function formatWhen(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString()
        ? time
        : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + time;
}

function renderHistory() {
    renderCappedList(document.getElementById('historyList'), state.history, 30, h => `
        <div class="flex items-center gap-2 px-4 py-2.5">
            <span class="flex-1 text-sm text-zinc-300">${escHtml(h.pick)}</span>
            <span class="text-xs text-zinc-500">${escHtml(h.set)}</span>
            <span class="text-xs text-zinc-500 font-mono">${formatWhen(h.ts)}</span>
        </div>
    `, '<div class="px-4 py-3 text-zinc-500 text-sm">No picks yet</div>');
}

function render() {
    document.getElementById('avoidLast').checked = !!state.avoidLast;
    renderSetSelect();
    renderOptions();
    renderHistory();
}

function toggleDays(i) {
    const opt = state.sets[state.current][i];
    if (expandedRows.has(opt)) {
        expandedRows.delete(opt);
    } else {
        expandedRows.add(opt);
    }
    renderOptions();
}

function updateDayWeight(i, day, value) {
    const opt = state.sets[state.current][i];
    if (!opt.days) opt.days = {};
    const v = parseInt(value, 10) || 0;
    if (v === 0) {
        delete opt.days[day];
    } else {
        opt.days[day] = v;
    }
    saveState();
    renderOptions();
}

function addOption() {
    const nameEl   = document.getElementById('newName');
    const weightEl = document.getElementById('newWeight');
    const name   = nameEl.value.trim();
    const weight = Math.max(1, parseInt(weightEl.value, 10) || 1);
    if (!name) { nameEl.focus(); return; }
    state.sets[state.current].push({ name, weight });
    saveState();
    nameEl.value = '';
    weightEl.value = '1';
    nameEl.focus();
    renderOptions();
}

document.getElementById('avoidLast').addEventListener('change', function () {
    state.avoidLast = this.checked;
    saveState();
});

document.getElementById('newName').addEventListener('keydown', e => {
    if (e.key === 'Enter') addOption();
});

function removeOption(i) {
    expandedRows.delete(state.sets[state.current][i]);
    state.sets[state.current].splice(i, 1);
    saveState();
    renderOptions();
}

function updateOption(i, field, value) {
    const opt = state.sets[state.current][i];
    if (field === 'weight') {
        opt.weight = Math.max(1, parseInt(value, 10) || 1);
    } else {
        const trimmed = value.trim();
        if (trimmed) opt.name = trimmed;
    }
    saveState();
    renderOptions();
}

document.getElementById('setSelect').addEventListener('change', function () {
    state.current = this.value;
    expandedRows.clear();
    saveState();
    render();
});

function isNameTaken(name) {
    return Object.prototype.hasOwnProperty.call(state.sets, name);
}

async function promptNewSet() {
    const name = await promptText('New set name:');
    if (!name || !name.trim()) return;
    const trimmed = name.trim();
    if (isNameTaken(trimmed)) { showToast('A set with that name already exists.', 'error'); return; }
    state.sets[trimmed] = [];
    state.current = trimmed;
    expandedRows.clear();
    saveState();
    render();
}

async function renameCurrentSet() {
    const name = await promptText('Rename set to:', state.current);
    if (!name || !name.trim() || name.trim() === state.current) return;
    const trimmed = name.trim();
    if (isNameTaken(trimmed)) { showToast('A set with that name already exists.', 'error'); return; }
    state.sets[trimmed] = state.sets[state.current];
    delete state.sets[state.current];
    state.current = trimmed;
    saveState();
    render();
}

async function deleteCurrentSet() {
    const keys = Object.keys(state.sets);
    if (keys.length <= 1) { showToast('Cannot delete the last set.', 'error'); return; }
    if (!await confirmAction(`Delete set "${state.current}"?`, 'Delete')) return;
    const deleted = state.current;
    delete state.sets[deleted];
    state.current = keys.find(k => k !== deleted);
    expandedRows.clear();
    saveState();
    render();
}

function lastPickFor(setName) {
    for (let i = state.history.length - 1; i >= 0; i--) {
        if (state.history[i].set === setName) return state.history[i].pick;
    }
    return null;
}

function doPick() {
    const options  = state.sets[state.current] || [];
    let { pairs, total } = buildPairs(options);
    if (state.avoidLast && pairs.length > 1) {
        const rest = buildPairs(options, lastPickFor(state.current));
        if (rest.pairs.length > 0) ({ pairs, total } = rest);
    }
    const chosen   = weightedPick(pairs, total);
    const resultEl = document.getElementById('result');
    const noteEl   = document.getElementById('weightNote');

    if (!chosen) {
        const msg = options.length > 0
            ? 'All options skipped today — check day bonuses.'
            : 'Add at least one option first.';
        resultEl.innerHTML = `<span class="text-yellow-600 text-sm">${msg}</span>`;
        document.getElementById('pickStatus').textContent = msg;
        noteEl.classList.add('hidden');
        return;
    }

    const pick = chosen[0].name;
    noteEl.classList.add('hidden');
    const btn = document.getElementById('pickBtn');
    btn.disabled = true;

    const ITEM_H   = 60;
    const REEL_LEN = 22;
    const eligible = pairs.map(([o]) => o);
    const reel = [];
    for (let i = 0; i < REEL_LEN; i++) {
        reel.push(eligible[Math.floor(Math.random() * eligible.length)].name);
    }
    reel.push(pick);

    const itemsHtml = reel.map((n, i) => {
        const isWinner = i === reel.length - 1;
        const cls = isWinner
            ? 'text-3xl font-extrabold text-zinc-100 tracking-tight'
            : 'text-2xl font-semibold text-zinc-500';
        return `<div style="height:${ITEM_H}px;" class="flex items-center justify-center ${cls}">${escHtml(n)}</div>`;
    }).join('');

    resultEl.innerHTML = `
        <div class="overflow-hidden w-full relative" style="height:${ITEM_H}px;">
            <div id="pickerReel" style="transform: translateY(0); will-change: transform;">
                ${itemsHtml}
            </div>
            <div class="pointer-events-none absolute inset-x-0 top-0 h-3" style="background:linear-gradient(to bottom,var(--panel),transparent);"></div>
            <div class="pointer-events-none absolute inset-x-0 bottom-0 h-3" style="background:linear-gradient(to top,var(--panel),transparent);"></div>
        </div>`;

    requestAnimationFrame(() => {
        const reelEl = document.getElementById('pickerReel');
        reelEl.style.transition = 'transform 1.5s cubic-bezier(0.18, 0.9, 0.3, 1)';
        reelEl.style.transform  = `translateY(-${(reel.length - 1) * ITEM_H}px)`;
    });

    setTimeout(() => {
        if (total > 0) {
            const pct = Math.round((chosen[1] / total) * 100);
            noteEl.textContent = `${pct}% chance today`;
            noteEl.classList.remove('hidden');
        }

        document.getElementById('pickStatus').textContent = 'Picked ' + pick;
        pushCapped(state.history, { set: state.current, pick, ts: Date.now() }, 200);
        saveState();
        renderHistory();

        btn.disabled = false;
    }, 1550);
}

async function resetToDefaults() {
    if (!await confirmAction('Reset all sets and history to defaults?', 'Reset')) return;
    state = defaultState();
    expandedRows.clear();
    saveState();
    render();
}

async function clearHistory() {
    if (!await confirmAction('Clear pick history?', 'Clear')) return;
    state.history = [];
    saveState();
    renderHistory();
}

function exportSet() {
    const data = { name: state.current, options: state.sets[state.current] };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    downloadBlob(blob, state.current.replace(/[^a-zA-Z0-9-_]+/g, '_') + '_options.json');
}

function importSet(event) {
    const file = event.target.files[0];
    event.target.value = ''; // allow re-importing the same file
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async e => {
        try {
            const data = JSON.parse(e.target.result);
            if (!Array.isArray(data.options)) throw new Error();
            let finalName = (data.name || 'Imported').trim();
            if (isNameTaken(finalName)) {
                const choice = await promptText(`Set "${finalName}" already exists. New name:`, finalName + ' 2');
                if (!choice || !choice.trim()) return;
                finalName = choice.trim();
                if (isNameTaken(finalName)) { showToast('A set with that name already exists.', 'error'); return; }
            }
            state.sets[finalName] = data.options.map(o => ({
                name:   String(o.name || '').trim(),
                weight: Math.max(1, parseInt(o.weight, 10) || 1),
                days:   (o.days && typeof o.days === 'object') ? o.days : {},
            })).filter(o => o.name);
            state.current = finalName;
            expandedRows.clear();
            saveState();
            render();
        } catch {
            showToast('Could not import: invalid or unrecognised JSON format.', 'error');
        }
    };
    reader.readAsText(file);
    event.target.value = '';
}

bindActionKey('pickBtn');
render();
</script>

<?php include 'includes/footer.php'; ?>
