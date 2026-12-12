<?php
include 'includes/header.php';
?>

<div class="grid grid-cols-1 lg:grid-cols-5 gap-5">

    <!-- Left: option management -->
    <div class="lg:col-span-3 space-y-3">

        <!-- Set selector -->
        <div class="panel p-4">
            <div class="flex flex-wrap items-center gap-2">
                <span class="eyebrow">Set</span>
                <select id="setSelect" aria-label="Set"
                        class="flex-1 min-w-0 field rounded-lg px-3 py-1.5 text-sm text-ink">
                </select>
                <button onclick="promptNewSet()"
                        class="px-3 py-1.5 btn-secondary text-sm text-ink-dim transition-colors">
                    New
                </button>
                <button onclick="renameCurrentSet()"
                        class="px-3 py-1.5 btn-secondary text-sm text-ink-dim transition-colors">
                    Rename
                </button>
                <button onclick="deleteCurrentSet()"
                        class="px-3 py-1.5 btn-danger text-sm">
                    Delete
                </button>
                <button onclick="resetToDefaults()"
                        class="px-3 py-1.5 btn-ghost">
                    Defaults
                </button>
            </div>
            <details class="mt-3">
                <summary class="cursor-pointer text-xs text-subtle">Settings <span id="settingsSummary"></span></summary>
                <div id="settingsBody" class="mt-3 space-y-3"></div>
            </details>
        </div>

        <!-- Options list -->
        <div class="panel overflow-hidden">
            <div class="flex items-center gap-2 panel-head">
                <span class="flex-1">Option</span>
                <span class="w-20 text-center">Weight</span>
                <span class="w-12 text-right">Chance</span>
                <span class="w-8"></span>
                <span class="w-8"></span>
            </div>
            <div id="optionList" class="divide-y divide-edge/60"></div>
            <!-- Add row -->
            <div class="flex items-center gap-2 px-4 py-3 border-t border-edge">
                <input id="newName" type="text" placeholder="Add an option..." aria-label="New option name"
                       class="flex-1 field rounded-lg px-3 py-1.5 text-sm text-ink placeholder-subtle">
                <input id="newWeight" type="number" min="0" value="1" aria-label="New option weight"
                       class="w-20 field rounded-lg px-2 py-1.5 text-sm text-ink text-center">
                <button onclick="addOption()" aria-label="Add option"
                        class="w-8 h-8 flex items-center justify-center bg-accent-solid hover:bg-accent-strong rounded-lg text-white text-xl font-bold leading-none transition-colors">
                    +
                </button>
            </div>
        </div>

        <!-- Import / Export -->
        <div class="flex flex-wrap gap-2">
            <button onclick="exportSet()"
                    class="px-3 py-1.5 btn-secondary text-xs text-muted transition-colors">
                Export JSON
            </button>
            <label class="cursor-pointer px-3 py-1.5 btn-secondary text-xs text-muted transition-colors">
                Import JSON
                <input type="file" accept=".json,application/json" class="hidden" onchange="importSet(event)">
            </label>
            <label class="cursor-pointer px-3 py-1.5 btn-secondary text-xs text-muted transition-colors">
                Import CSV
                <input type="file" accept=".csv,text/csv" class="hidden" onchange="importCsv(event)">
            </label>
            <button onclick="clearHistory()"
                    class="px-3 py-1.5 btn-ghost">
                Clear history
            </button>
        </div>
    </div>

    <!-- Right: pick + result -->
    <div class="lg:col-span-2 space-y-3">

        <div class="panel p-5 text-center space-y-5">
            <button id="pickBtn" onclick="doPick()"
                    class="w-full py-4 btn-cta text-xl">
                Pick
            </button>
            <div id="result" class="min-h-[72px] flex items-center justify-center">
                <span class="text-subtle text-sm">Press Pick to choose</span>
            </div>
            <div id="weightNote" class="text-xs text-subtle hidden"></div>
            <div id="pickStatus" class="sr-only" aria-live="polite"></div>
            <label class="flex items-center justify-center gap-2 text-xs text-subtle cursor-pointer">
                <input type="checkbox" id="avoidLast" class="accent-accent-strong">
                Don't repeat the last pick
            </label>
        </div>

        <div class="panel overflow-hidden">
            <div class="panel-head">
                Recent picks
            </div>
            <div id="historyList" class="divide-y divide-edge/60 max-h-64 overflow-y-auto">
                <div class="px-4 py-3 text-subtle text-sm">No picks yet</div>
            </div>
        </div>
    </div>
</div>

<script src="/assets/picker-core.js?v=<?= htmlspecialchars($appVersion) ?>"></script>
<script>
const STORAGE_KEY = 'randomizer_picker_v2';
const LEGACY_KEY  = 'randomizer_picker_v1'; // read only, never written, so reverting the code still finds the old data
const DAY_NAMES   = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TODAY       = new Date().getDay();
const COORDS_HINT = 'Enter two numbers like "40.2338, -111.6585".';
const DETAILS_ICON = `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M2 3.5a.5.5 0 0 1 .5-.5h2.55a2 2 0 0 1 3.9 0h4.55a.5.5 0 0 1 0 1H8.95a2 2 0 0 1-3.9 0H2.5a.5.5 0 0 1-.5-.5zm0 9a.5.5 0 0 1 .5-.5h6.55a2 2 0 0 1 3.9 0h.55a.5.5 0 0 1 0 1h-.55a2 2 0 0 1-3.9 0H2.5a.5.5 0 0 1-.5-.5zM7 2.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm4 9a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/></svg>`;

const expandedRows = new Set();

// Browser geolocation result; deliberately never persisted.
let myLocation = null;

function defaultState() {
    const lunch = makeSet('Lunch', [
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
    ]);
    const sets = Object.create(null);
    sets[lunch.id] = lunch;
    return { version: 2, sets, current: lunch.id, history: [], avoidLast: false };
}

function saveState() {
    saveJSON(STORAGE_KEY, state);
}

function loadState() {
    const stored = normalizeState(loadJSON(STORAGE_KEY, p => p && p.sets, () => null));
    if (stored) return stored;
    const migrated = normalizeState(migrateV1State(loadJSON(LEGACY_KEY, p => p && p.sets, () => null)));
    if (!migrated) return defaultState();
    saveJSON(STORAGE_KEY, migrated);
    return migrated;
}

let state = loadState();

function currentSet() {
    return state.sets[state.current];
}

function resolveOrigin() {
    const set = currentSet();
    const origin = set.settings.distance.origin;
    if (origin === 'me') return myLocation;
    let loc = null;
    if (origin.startsWith('origin:')) loc = set.settings.origins.find(o => o.id === origin.slice(7))?.location;
    else if (origin.startsWith('opt:')) loc = set.options.find(o => o.id === origin.slice(4))?.location;
    return hasCoords(loc) ? loc : null;
}

function weightBreakdown(opt) {
    const s = currentSet().settings;
    return weightBreakdownFor(opt, s, {
        history: state.history,
        setId: state.current,
        now: Date.now(),
        weekday: TODAY,
        origin: s.distance.on && hasCoords(opt.location) ? resolveOrigin() : null,
    });
}

function buildPairs(options, excludeId = null) {
    const pairs = [];
    let total = 0;
    for (const o of options) {
        if (excludeId !== null && o.id === excludeId) continue;
        const w = weightBreakdown(o).eff;
        if (w > 0) { pairs.push([o, w]); total += w; }
    }
    return { pairs, total };
}

function renderSetSelect() {
    const sel = document.getElementById('setSelect');
    sel.innerHTML = '';
    Object.values(state.sets).forEach(set => {
        const opt = document.createElement('option');
        opt.value = set.id;
        opt.textContent = set.name;
        if (set.id === state.current) opt.selected = true;
        sel.appendChild(opt);
    });
}

function renderOriginOptions(s) {
    const options = currentSet().options.filter(o => hasCoords(o.location));
    const cur = s.distance.origin;
    const opt = (value, label) =>
        `<option value="${escHtml(value)}" ${value === cur ? 'selected' : ''}>${escHtml(label)}</option>`;
    let html = opt('me', myLocation ? 'My location' : 'My location (not located)');
    const known = ['me'];
    if (s.origins.length) {
        html += '<optgroup label="Saved origins">' + s.origins.map(o => {
            known.push('origin:' + o.id);
            return opt('origin:' + o.id, o.name);
        }).join('') + '</optgroup>';
    }
    if (options.length) {
        html += '<optgroup label="Options">' + options.map(o => {
            known.push('opt:' + o.id);
            return opt('opt:' + o.id, o.name);
        }).join('') + '</optgroup>';
    }
    if (!known.includes(cur)) html += opt(cur, '(missing origin)');
    return html;
}

function renderSettings() {
    const s = currentSet().settings;
    const flags = [s.decay.on && 'decay', s.distance.on && 'distance'].filter(Boolean);
    document.getElementById('settingsSummary').textContent = flags.length ? '· ' + flags.join(', ') + ' on' : '';

    const originOk = !s.distance.on || resolveOrigin();
    const numCls = 'w-16 field rounded px-2 py-1 text-sm text-ink-soft text-center';
    const draftName   = document.getElementById('originName')?.value || '';
    const draftCoords = document.getElementById('originCoords')?.value || '';

    document.getElementById('settingsBody').innerHTML = `
        <div class="flex flex-wrap items-center gap-2 text-xs text-subtle">
            <label class="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                <input type="checkbox" class="accent-accent-strong" ${s.decay.on ? 'checked' : ''}
                       onchange="setSetting('decay', 'on', this.checked)">
                Decay recent picks
            </label>
            <label class="flex items-center gap-1">Strength %
                <input type="number" min="0" max="100" step="5" value="${Math.round(s.decay.strength * 100)}"
                       onchange="setSetting('decay', 'strength', this.value / 100)" class="${numCls}">
            </label>
            <label class="flex items-center gap-1">Half-life days
                <input type="number" min="0.1" step="0.5" value="${s.decay.halfLifeDays}"
                       onchange="setSetting('decay', 'halfLifeDays', this.value)" class="${numCls}">
            </label>
        </div>
        <div class="flex flex-wrap items-center gap-2 text-xs text-subtle">
            <label class="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                <input type="checkbox" class="accent-accent-strong" ${s.distance.on ? 'checked' : ''}
                       onchange="setSetting('distance', 'on', this.checked)">
                Prefer nearby
            </label>
            <label class="flex items-center gap-1">Half-weight miles
                <input type="number" min="0.1" step="0.5" value="${s.distance.halfMiles}"
                       onchange="setSetting('distance', 'halfMiles', this.value)" class="${numCls}">
            </label>
        </div>
        <div class="flex flex-wrap items-center gap-2 text-xs text-subtle">
            <span>From</span>
            <select aria-label="Origin" onchange="setOrigin(this.value)"
                    class="flex-1 min-w-0 field rounded-lg px-2 py-1 text-sm text-ink">${renderOriginOptions(s)}</select>
            <button onclick="useMyLocation()" class="px-3 py-1.5 btn-secondary text-xs text-muted transition-colors">
                Use my location
            </button>
        </div>
        ${originOk ? '' : '<p class="text-xs text-faint">Origin has no location yet, so distance is ignored.</p>'}
        <div class="space-y-2">
            <span class="eyebrow">Saved origins</span>
            ${s.origins.map((o, i) => `
                <div class="flex items-center gap-2 text-xs">
                    <span class="flex-1 min-w-0 text-ink-dim">${escHtml(o.name)}</span>
                    <span class="font-mono text-subtle">${escHtml(formatLatLng(o.location))}</span>
                    <button onclick="removeOrigin(${i})" aria-label="Remove origin ${escHtml(o.name)}"
                            class="w-7 h-7 flex items-center justify-center text-subtle hover:text-red-500 rounded transition-colors">&#x2715;</button>
                </div>`).join('')}
            <div class="flex items-center gap-2">
                <input id="originName" type="text" placeholder="Name (e.g. Office)" aria-label="Origin name" value="${escHtml(draftName)}"
                       class="flex-1 min-w-0 field rounded-lg px-2 py-1 text-sm text-ink placeholder-subtle">
                <input id="originCoords" type="text" placeholder="lat, lng" aria-label="Origin lat, lng" value="${escHtml(draftCoords)}"
                       class="flex-1 min-w-0 field rounded-lg px-2 py-1 text-sm text-ink placeholder-subtle font-mono">
                <button onclick="addOrigin()" class="px-3 py-1.5 btn-secondary text-xs text-muted transition-colors">Add</button>
            </div>
        </div>`;
}

function renderOptions() {
    const list = document.getElementById('optionList');
    const options = currentSet().options;

    if (options.length === 0) {
        list.innerHTML = '<div class="px-4 py-4 text-subtle text-sm">No options yet — add one below.</div>';
        return;
    }

    const breakdowns = options.map(o => weightBreakdown(o));
    const total = breakdowns.reduce((s, b) => s + b.eff, 0);

    list.innerHTML = options.map((opt, i) => {
        const b    = breakdowns[i];
        const eff  = b.eff;
        const pct  = total > 0 ? Math.round((eff / total) * 100) : 0;
        const days = opt.days || {};
        const hasDetails = Object.values(days).some(v => Number(v) !== 0) || hasCoords(opt.location) || !!opt.area;
        const expanded = expandedRows.has(opt);
        const noLoc = b.distanceOn && !hasCoords(opt.location);

        return `<div>
            <div class="flex items-center gap-2 px-4 py-2.5 hover:bg-raised/30 transition-colors">
                <input type="text" aria-label="Option name"
                       value="${escHtml(opt.name)}"
                       onchange="updateOption(${i}, 'name', this.value)"
                       class="flex-1 min-w-0 bg-transparent border border-transparent hover:border-edge-strong focus:border-accent-solid rounded px-2 py-1 text-sm text-ink-soft focus:outline-none focus:bg-raised">
                ${noLoc ? '<span class="text-xs text-faint" title="No lat, lng set: distance ignored">no location</span>' : ''}
                <input type="number" min="0" aria-label="Weight"
                       value="${Number(opt.weight)}"
                       onchange="updateOption(${i}, 'weight', this.value)"
                       class="w-16 field rounded px-2 py-1 text-sm text-ink-soft text-center">
                <span title="${escHtml(breakdownTitle(b))}" class="w-10 text-right text-xs font-mono ${eff === 0 ? 'text-faint' : 'text-subtle'}">${eff === 0 ? 'skip' : pct + '%'}</span>
                <button onclick="toggleDetails(${i})"
                        title="Details" aria-label="Details" aria-expanded="${expanded}"
                        class="w-7 h-7 flex items-center justify-center rounded transition-colors ${hasDetails || expanded ? 'text-accent' : 'text-subtle hover:text-muted'}">
                    ${DETAILS_ICON}
                </button>
                <button onclick="removeOption(${i})" aria-label="Remove option"
                        class="w-7 h-7 flex items-center justify-center text-subtle hover:text-red-500 hover:bg-red-950/30 rounded transition-colors text-sm">
                    &#x2715;
                </button>
            </div>
            ${expanded ? `<div class="px-4 pb-3 pt-2 border-t border-edge/50 space-y-2">
                <div class="flex justify-between gap-1">${renderDayEditor(days, i)}</div>
                <p class="text-xs text-subtle font-mono">Bonus added to base weight each day. Negative reduces chance; effective 0 or less = skipped today. Weight 0 = always skipped.</p>
                <div class="flex flex-wrap items-center gap-2">
                    <input type="text" placeholder="lat, lng" aria-label="Lat, lng"
                           value="${escHtml(formatLatLng(opt.location))}"
                           onchange="updateOptionCoords(${i}, this.value)"
                           class="flex-1 min-w-0 field rounded px-2 py-1 text-xs text-ink-soft font-mono">
                    <input type="text" placeholder="Area" aria-label="Area"
                           value="${escHtml(opt.area || '')}"
                           onchange="updateOptionArea(${i}, this.value)"
                           class="flex-1 min-w-0 field rounded px-2 py-1 text-xs text-ink-soft">
                </div>
                <p class="text-xs text-subtle font-mono">Paste coordinates from a Google Maps right-click. Blank clears.</p>
            </div>` : ''}
        </div>`;
    }).join('');
}

function renderDayEditor(days, i) {
    return DAY_NAMES.map((d, di) => {
        const val     = Number(days[di] || 0);
        const isToday = di === TODAY;
        return `<div class="flex flex-col items-center gap-1">
            <span class="text-xs font-mono ${isToday ? 'text-accent' : 'text-subtle'}">${d}</span>
            <input type="number" value="${val}" aria-label="${d} bonus"
                   onchange="updateDayWeight(${i}, ${di}, this.value)"
                   class="w-10 bg-sunken border ${isToday ? 'border-accent-deep' : 'border-edge'} rounded px-1 py-0.5 text-xs text-ink-dim text-center focus:outline-none focus:ring-1 focus:ring-accent-strong">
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
            <span class="flex-1 text-sm text-ink-dim">${escHtml(h.pick)}</span>
            <span class="text-xs text-subtle">${escHtml(state.sets[h.setId]?.name ?? h.set ?? '')}</span>
            <span class="text-xs text-subtle font-mono">${formatWhen(h.ts)}</span>
        </div>
    `, '<div class="px-4 py-3 text-subtle text-sm">No picks yet</div>');
}

function render() {
    document.getElementById('avoidLast').checked = !!state.avoidLast;
    renderSetSelect();
    renderWeights();
    renderHistory();
}

function renderWeights() {
    renderSettings();
    renderOptions();
}

function toggleDetails(i) {
    const opt = currentSet().options[i];
    if (!expandedRows.delete(opt)) expandedRows.add(opt);
    renderOptions();
}

function updateDayWeight(i, day, value) {
    const opt = currentSet().options[i];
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

function updateOptionCoords(i, value) {
    const opt = currentSet().options[i];
    const c = parseLatLng(value);
    if (c === undefined) { showToast(COORDS_HINT, 'error'); renderOptions(); return; }
    if (c) opt.location = c; else delete opt.location;
    saveState();
    renderWeights();
}

function updateOptionArea(i, value) {
    const opt = currentSet().options[i];
    const area = value.trim();
    if (area) opt.area = area; else delete opt.area;
    saveState();
    renderOptions();
}

function addOption() {
    const nameEl   = document.getElementById('newName');
    const weightEl = document.getElementById('newWeight');
    const name   = nameEl.value.trim();
    const weight = parseWeight(weightEl.value);
    if (!name) { nameEl.focus(); return; }
    currentSet().options.push({ id: newId(), name, weight, days: {} });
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
    expandedRows.delete(currentSet().options[i]);
    currentSet().options.splice(i, 1);
    saveState();
    renderWeights();
}

function updateOption(i, field, value) {
    const opt = currentSet().options[i];
    if (field === 'weight') {
        opt.weight = parseWeight(value);
    } else {
        const trimmed = value.trim();
        if (trimmed && trimmed !== opt.name) {
            if (currentSet().options.some(o => o !== opt && o.name === trimmed)) {
                showToast('Another option already has that name.', 'error');
                renderOptions();
                return;
            }
            opt.name = trimmed;
        }
    }
    saveState();
    renderWeights();
}

function updateSettings(fn) {
    fn(currentSet().settings);
    saveState();
    renderWeights();
}

function setSetting(group, key, value) {
    updateSettings(s => {
        s[group][key] = value;
        Object.assign(s, normalizeSettings(s));
    });
}

function setOrigin(value) {
    updateSettings(s => { s.distance.origin = value; });
}

function useMyLocation() {
    if (!navigator.geolocation) { showToast('This browser cannot share location.', 'error'); return; }
    navigator.geolocation.getCurrentPosition(pos => {
        myLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        updateSettings(s => { s.distance.origin = 'me'; });
        showToast('Using your location (not saved).');
    }, () => showToast('Could not get your location.', 'error'), { maximumAge: 300000, timeout: 15000 });
}

function addOrigin() {
    const nameEl = document.getElementById('originName');
    const coordsEl = document.getElementById('originCoords');
    const name = nameEl.value.trim();
    const c = parseLatLng(coordsEl.value);
    if (!name) { nameEl.focus(); return; }
    if (!c) { showToast(COORDS_HINT, 'error'); coordsEl.focus(); return; }
    nameEl.value = coordsEl.value = '';
    updateSettings(s => { s.origins.push({ id: newId(), name, location: c }); });
}

function removeOrigin(i) {
    updateSettings(s => {
        const [removed] = s.origins.splice(i, 1);
        if (removed && s.distance.origin === 'origin:' + removed.id) s.distance.origin = 'me';
    });
}

document.getElementById('setSelect').addEventListener('change', function () {
    state.current = this.value;
    expandedRows.clear();
    saveState();
    render();
});

function isNameTaken(name) {
    return Object.values(state.sets).some(set => set.name === name);
}

async function promptNewSet() {
    const name = await promptText('New set name:');
    if (!name || !name.trim()) return;
    const trimmed = name.trim();
    if (isNameTaken(trimmed)) { showToast('A set with that name already exists.', 'error'); return; }
    const set = makeSet(trimmed);
    state.sets[set.id] = set;
    state.current = set.id;
    expandedRows.clear();
    saveState();
    render();
}

async function renameCurrentSet() {
    const set = currentSet();
    const name = await promptText('Rename set to:', set.name);
    if (!name || !name.trim() || name.trim() === set.name) return;
    const trimmed = name.trim();
    if (isNameTaken(trimmed)) { showToast('A set with that name already exists.', 'error'); return; }
    set.name = trimmed;
    saveState();
    render();
}

async function deleteCurrentSet() {
    const keys = Object.keys(state.sets);
    if (keys.length <= 1) { showToast('Cannot delete the last set.', 'error'); return; }
    if (!await confirmAction(`Delete set "${currentSet().name}"?`, 'Delete')) return;
    const deleted = state.current;
    delete state.sets[deleted];
    state.current = keys.find(k => k !== deleted);
    expandedRows.clear();
    saveState();
    render();
}

function lastPickFor(setId) {
    for (let i = state.history.length - 1; i >= 0; i--) {
        if (state.history[i].setId === setId) return state.history[i].optId;
    }
    return null;
}

function doPick() {
    const pickState = state;
    const { id: setId, name: setName, options } = currentSet();
    let { pairs, total } = buildPairs(options);
    if (state.avoidLast && pairs.length > 1) {
        const rest = buildPairs(options, lastPickFor(setId));
        if (rest.pairs.length > 0) ({ pairs, total } = rest);
    }
    const chosen   = weightedPick(pairs, total);
    const resultEl = document.getElementById('result');
    const noteEl   = document.getElementById('weightNote');

    if (!chosen) {
        const msg = options.length > 0
            ? 'All options skipped today — check weights and day bonuses.'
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
            ? 'text-3xl font-extrabold text-ink tracking-tight'
            : 'text-2xl font-semibold text-subtle';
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
        btn.disabled = false;
        if (state !== pickState) return;
        if (total > 0) {
            const pct = Math.round((chosen[1] / total) * 100);
            noteEl.textContent = `${pct}% chance today`;
            noteEl.classList.remove('hidden');
        }

        document.getElementById('pickStatus').textContent = 'Picked ' + pick;
        pushCapped(state.history, { setId, optId: chosen[0].id, set: setName, pick, ts: Date.now() }, 200);
        saveState();
        renderHistory();
        if (currentSet().settings.decay.on) renderOptions();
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
    renderOptions();
}

function exportSet() {
    const set  = currentSet();
    const data = { id: set.id, name: set.name, options: set.options, settings: set.settings };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    downloadBlob(blob, set.name.replace(/[^a-zA-Z0-9-_]+/g, '_') + '_options.json');
}

function takenIds() {
    const ids = new Set(Object.keys(state.sets));
    Object.values(state.sets).forEach(set => set.options.forEach(o => ids.add(o.id)));
    return ids;
}

// Shared by file importers: resolves name conflicts, cleans options/settings (v1 or v2 shape), switches to the new set.
async function addImportedSet(data) {
    let finalName = String(data.name || 'Imported').trim() || 'Imported';
    if (isNameTaken(finalName)) {
        const choice = await promptText(`Set "${finalName}" already exists. New name:`, finalName + ' 2');
        if (!choice || !choice.trim()) return false;
        finalName = choice.trim();
        if (isNameTaken(finalName)) { showToast('A set with that name already exists.', 'error'); return false; }
    }
    const set = normalizeImportedSet({ ...data, name: finalName }, takenIds());
    state.sets[set.id] = set;
    state.current = set.id;
    expandedRows.clear();
    saveState();
    render();
    return true;
}

async function importSet(event) {
    const file = event.target.files[0];
    event.target.value = ''; // allow re-importing the same file
    if (!file) return;
    try {
        const data = JSON.parse(await file.text());
        if (!Array.isArray(data.options)) throw new Error();
        await addImportedSet(data);
    } catch {
        showToast('Could not import: invalid or unrecognised JSON format.', 'error');
    }
}

async function importCsv(event) {
    const file = event.target.files[0];
    event.target.value = ''; // allow re-importing the same file
    if (!file) return;
    const options = parsePickerCsv(await file.text());
    if (!options.length) {
        showToast('Could not import: no destinations found in CSV.', 'error');
        return;
    }
    await addImportedSet({ name: file.name.replace(/\.[^.]+$/, ''), options });
}

bindActionKey('pickBtn');
render();
</script>

<?php include 'includes/footer.php'; ?>
