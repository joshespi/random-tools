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

<script>
const STORAGE_KEY = 'randomizer_picker_v1';
const DAY_NAMES   = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TODAY       = new Date().getDay();
const DAY_MS      = 86400000;
const CSV_DEFAULT_WEIGHT = 100;
const EARTH_MILES = 3958.8;
const COORDS_HINT = 'Enter two numbers like "40.2338, -111.6585".';
const DETAILS_ICON = `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M2 3.5a.5.5 0 0 1 .5-.5h2.55a2 2 0 0 1 3.9 0h4.55a.5.5 0 0 1 0 1H8.95a2 2 0 0 1-3.9 0H2.5a.5.5 0 0 1-.5-.5zm0 9a.5.5 0 0 1 .5-.5h6.55a2 2 0 0 1 3.9 0h.55a.5.5 0 0 1 0 1h-.55a2 2 0 0 1-3.9 0H2.5a.5.5 0 0 1-.5-.5zM7 2.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm4 9a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/></svg>`;

const expandedRows = new Set();

// Browser geolocation result; deliberately never persisted.
let myLocation = null;

function defaultSettings() {
    return {
        decay:    { on: false, strength: 0.6, halfLifeDays: 3 },
        distance: { on: false, halfMiles: 3, origin: 'me' },
        origins:  [],
    };
}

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
        settings: { 'Lunch': defaultSettings() },
        current: 'Lunch',
        history: []
    };
}

function saveState() {
    saveJSON(STORAGE_KEY, state);
}

let state = loadJSON(STORAGE_KEY, p => p && p.sets, defaultState);
if (!Array.isArray(state.history)) state.history = [];
state.settings = Object.fromEntries(Object.keys(state.sets).map(name =>
    [name, normalizeSettings(state.settings && state.settings[name])]));

function toNum(v, fallback, min, max) {
    const n = Number(v);
    if (v === '' || v === null || !Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

// Number(null) and Number('') are 0, which would place a blank coordinate at 0,0.
function toCoord(v) {
    return v === null || v === undefined || v === '' ? NaN : Number(v);
}

function isLatLng(lat, lng) {
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

function hasCoords(o) {
    return !!o && isLatLng(o.lat, o.lng);
}

// Accepts "40.2338, -111.6585" (Google Maps right-click copy). Returns {lat, lng}, null for blank, undefined if invalid.
function parseLatLng(text) {
    const str = String(text || '').trim();
    if (!str) return null;
    const nums = str.match(/-?\d+(?:\.\d+)?/g);
    if (!nums || nums.length !== 2) return undefined;
    const lat = Number(nums[0]), lng = Number(nums[1]);
    return isLatLng(lat, lng) ? { lat, lng } : undefined;
}

function formatLatLng(o) {
    return hasCoords(o) ? `${o.lat}, ${o.lng}` : '';
}

function normalizeSettings(raw) {
    const d = defaultSettings();
    const s = (raw && typeof raw === 'object') ? raw : {};
    const decay = (s.decay && typeof s.decay === 'object') ? s.decay : {};
    const dist  = (s.distance && typeof s.distance === 'object') ? s.distance : {};
    const origin = typeof dist.origin === 'string' && /^(me|origin:\d+|opt:.+)$/s.test(dist.origin)
        ? dist.origin : d.distance.origin;
    return {
        decay: {
            on:           !!decay.on,
            strength:     toNum(decay.strength, d.decay.strength, 0, 1),
            halfLifeDays: toNum(decay.halfLifeDays, d.decay.halfLifeDays, 0.1, 365),
        },
        distance: {
            on:        !!dist.on,
            halfMiles: toNum(dist.halfMiles, d.distance.halfMiles, 0.1, 1000),
            origin,
        },
        origins: (Array.isArray(s.origins) ? s.origins : [])
            .map(o => ({ name: String((o && o.name) || '').trim(), lat: toCoord(o && o.lat), lng: toCoord(o && o.lng) }))
            .filter(o => o.name && isLatLng(o.lat, o.lng)),
    };
}

function settingsFor(setName) {
    return state.settings[setName];
}

function haversineMiles(a, b) {
    const rad = x => x * Math.PI / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

function resolveOrigin(setName) {
    const s = settingsFor(setName);
    const origin = s.distance.origin;
    if (origin === 'me') return myLocation;
    let o = null;
    if (origin.startsWith('origin:')) o = s.origins[parseInt(origin.slice(7), 10)];
    else if (origin.startsWith('opt:')) o = (state.sets[setName] || []).find(x => x.name === origin.slice(4));
    return hasCoords(o) ? o : null;
}

function decayFactor(optName, setName, decay) {
    const now = Date.now();
    const maxDays = decay.halfLifeDays * 5;
    let factor = 1;
    for (const h of state.history) {
        if (h.set !== setName || h.pick !== optName) continue;
        const daysAgo = Math.max(0, (now - Number(h.ts)) / DAY_MS);
        if (!Number.isFinite(daysAgo) || daysAgo > maxDays) continue;
        factor *= 1 - decay.strength * 0.5 ** (daysAgo / decay.halfLifeDays);
    }
    return factor;
}

function weightBreakdown(opt, setName = state.current) {
    const s    = settingsFor(setName);
    const base = Number(opt.weight) || 0;
    const day  = Number((opt.days || {})[TODAY] || 0);
    const b = { base, day, decay: 1, distance: 1, miles: null, decayOn: s.decay.on, distanceOn: s.distance.on };
    if (s.decay.on) b.decay = decayFactor(opt.name, setName, s.decay);
    if (s.distance.on && hasCoords(opt)) {
        const origin = resolveOrigin(setName);
        if (origin) {
            b.miles = haversineMiles(origin, opt);
            b.distance = 0.5 ** (b.miles / s.distance.halfMiles);
        }
    }
    // Base weight 0 means disabled, so a day bonus can't revive it.
    b.eff = base > 0 ? Math.max(0, base + day) * b.decay * b.distance : 0;
    return b;
}

function round2(n) {
    return Math.round(n * 100) / 100;
}

function breakdownTitle(b) {
    if (b.base <= 0) return 'Weight 0: skipped';
    let t = `Base ${b.base}`;
    if (b.day) t += ` ${b.day > 0 ? '+' : '-'} day ${Math.abs(b.day)}`;
    if (b.decayOn) t += ` × decay ${b.decay.toFixed(2)}`;
    if (b.distanceOn) {
        t += b.miles === null
            ? ' × distance 1 (no location or origin)'
            : ` × distance ${b.distance.toFixed(2)} (${b.miles.toFixed(1)} mi)`;
    }
    return t + ` = ${round2(b.eff)}`;
}

function buildPairs(options, excludeName = null) {
    const pairs = [];
    let total = 0;
    for (const o of options) {
        if (o.name === excludeName) continue;
        const w = weightBreakdown(o).eff;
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

function renderOriginOptions(s) {
    const options = (state.sets[state.current] || []).filter(hasCoords);
    const cur = s.distance.origin;
    const opt = (value, label) =>
        `<option value="${escHtml(value)}" ${value === cur ? 'selected' : ''}>${escHtml(label)}</option>`;
    let html = opt('me', myLocation ? 'My location' : 'My location (not located)');
    const known = ['me'];
    if (s.origins.length) {
        html += '<optgroup label="Saved origins">' + s.origins.map((o, i) => {
            known.push('origin:' + i);
            return opt('origin:' + i, o.name);
        }).join('') + '</optgroup>';
    }
    if (options.length) {
        html += '<optgroup label="Options">' + options.map(o => {
            known.push('opt:' + o.name);
            return opt('opt:' + o.name, o.name);
        }).join('') + '</optgroup>';
    }
    if (!known.includes(cur)) html += opt(cur, '(missing origin)');
    return html;
}

function renderSettings() {
    const s = settingsFor(state.current);
    const flags = [s.decay.on && 'decay', s.distance.on && 'distance'].filter(Boolean);
    document.getElementById('settingsSummary').textContent = flags.length ? '· ' + flags.join(', ') + ' on' : '';

    const originOk = !s.distance.on || resolveOrigin(state.current);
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
                    <span class="font-mono text-subtle">${escHtml(formatLatLng(o))}</span>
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
    const options = state.sets[state.current] || [];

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
        const hasDetails = Object.values(days).some(v => Number(v) !== 0) || hasCoords(opt) || !!opt.area;
        const expanded = expandedRows.has(opt);
        const noLoc = b.distanceOn && !hasCoords(opt);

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
                           value="${escHtml(formatLatLng(opt))}"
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
            <span class="text-xs text-subtle">${escHtml(h.set)}</span>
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
    const opt = state.sets[state.current][i];
    if (!expandedRows.delete(opt)) expandedRows.add(opt);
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

function parseWeight(value) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? Math.max(0, n) : 1;
}

function updateOptionCoords(i, value) {
    const opt = state.sets[state.current][i];
    const c = parseLatLng(value);
    if (c === undefined) { showToast(COORDS_HINT, 'error'); renderOptions(); return; }
    if (c) { opt.lat = c.lat; opt.lng = c.lng; } else { delete opt.lat; delete opt.lng; }
    saveState();
    renderWeights();
}

function updateOptionArea(i, value) {
    const opt = state.sets[state.current][i];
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
    renderWeights();
}

function updateOption(i, field, value) {
    const opt = state.sets[state.current][i];
    if (field === 'weight') {
        opt.weight = parseWeight(value);
    } else {
        const trimmed = value.trim();
        if (trimmed && trimmed !== opt.name) {
            if (state.sets[state.current].some(o => o !== opt && o.name === trimmed)) {
                showToast('Another option already has that name.', 'error');
                renderOptions();
                return;
            }
            const old = opt.name;
            opt.name = trimmed;
            // Carry decay history and an "opt:" origin over to the new name.
            state.history.forEach(h => { if (h.set === state.current && h.pick === old) h.pick = trimmed; });
            const s = settingsFor(state.current);
            if (s.distance.origin === 'opt:' + old) s.distance.origin = 'opt:' + trimmed;
        }
    }
    saveState();
    renderWeights();
}

function updateSettings(fn) {
    fn(settingsFor(state.current));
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
    updateSettings(s => { s.origins.push({ name, lat: c.lat, lng: c.lng }); });
}

function removeOrigin(i) {
    updateSettings(s => {
        s.origins.splice(i, 1);
        const m = /^origin:(\d+)$/.exec(s.distance.origin);
        if (m) {
            const j = parseInt(m[1], 10);
            if (j === i) s.distance.origin = 'me';
            else if (j > i) s.distance.origin = 'origin:' + (j - 1);
        }
    });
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
    state.settings[trimmed] = defaultSettings();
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
    const old = state.current;
    state.sets[trimmed] = state.sets[old];
    state.settings[trimmed] = settingsFor(old);
    delete state.sets[old];
    delete state.settings[old];
    // History is keyed by set name, so move it too or decay and "don't repeat" reset.
    state.history.forEach(h => { if (h.set === old) h.set = trimmed; });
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
    delete state.settings[deleted];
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
        if (total > 0) {
            const pct = Math.round((chosen[1] / total) * 100);
            noteEl.textContent = `${pct}% chance today`;
            noteEl.classList.remove('hidden');
        }

        document.getElementById('pickStatus').textContent = 'Picked ' + pick;
        pushCapped(state.history, { set: state.current, pick, ts: Date.now() }, 200);
        saveState();
        renderHistory();
        if (settingsFor(state.current).decay.on) renderOptions();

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
    renderOptions();
}

function exportSet() {
    const data = { name: state.current, options: state.sets[state.current], settings: settingsFor(state.current) };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    downloadBlob(blob, state.current.replace(/[^a-zA-Z0-9-_]+/g, '_') + '_options.json');
}

function normalizeImportedOption(o) {
    const out = {
        name:   String((o && o.name) || '').trim(),
        weight: parseWeight(o && o.weight),
        days:   (o && o.days && typeof o.days === 'object') ? o.days : {},
    };
    const lat = toCoord(o && o.lat), lng = toCoord(o && o.lng);
    if (isLatLng(lat, lng)) { out.lat = lat; out.lng = lng; }
    const area = String((o && o.area) || '').trim();
    if (area) out.area = area;
    return out;
}

// Shared by file importers: resolves name conflicts, cleans options/settings, switches to the new set.
async function addImportedSet(name, options, settings) {
    let finalName = String(name || 'Imported').trim() || 'Imported';
    if (isNameTaken(finalName)) {
        const choice = await promptText(`Set "${finalName}" already exists. New name:`, finalName + ' 2');
        if (!choice || !choice.trim()) return false;
        finalName = choice.trim();
        if (isNameTaken(finalName)) { showToast('A set with that name already exists.', 'error'); return false; }
    }
    state.sets[finalName] = options.map(normalizeImportedOption).filter(o => o.name);
    state.settings[finalName] = normalizeSettings(settings);
    state.current = finalName;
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
        await addImportedSet(data.name, data.options, data.settings);
    } catch {
        showToast('Could not import: invalid or unrecognised JSON format.', 'error');
    }
}

function parseCsvLine(line) {
    const cells = [];
    let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quoted) {
            if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
            else if (c === '"') quoted = false;
            else cur += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') { cells.push(cur); cur = ''; }
        else cur += c;
    }
    cells.push(cur);
    return cells;
}

function parsePickerCsv(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    const start = lines.findIndex(l => l.trim() !== '');
    if (start === -1) return [];
    const header = parseCsvLine(lines[start]).map(h => h.trim().toLowerCase());
    const col = (...names) => header.findIndex(h => names.includes(h));
    const iDest = col('destination'), iWeight = col('weight'), iArea = col('area');
    const iLat = col('lat'), iLng = col('lng', 'lon', 'long');
    if (iDest === -1) return [];

    const options = [];
    let currentArea = '';
    for (const line of lines.slice(start + 1)) {
        const cells = parseCsvLine(line).map(c => c.trim());
        if (cells.every(c => c === '')) continue;
        if (cells[0].startsWith('./')) { currentArea = cells[0].slice(2).trim(); continue; }
        const name = cells[iDest] || '';
        if (!name) continue;

        const rawWeight = iWeight === -1 ? '' : (cells[iWeight] || '');
        const weight = rawWeight === '' ? CSV_DEFAULT_WEIGHT : Number(rawWeight); // explicit 0 stays 0
        const opt = { name, weight: Number.isFinite(weight) ? weight : CSV_DEFAULT_WEIGHT };
        const area = (iArea !== -1 && cells[iArea]) || currentArea;
        if (area) opt.area = area;
        if (iLat !== -1 && iLng !== -1 && cells[iLat] && cells[iLng]) {
            opt.lat = cells[iLat];
            opt.lng = cells[iLng];
        }
        options.push(opt);
    }
    return options;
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
    await addImportedSet(file.name.replace(/\.[^.]+$/, ''), options);
}

bindActionKey('pickBtn');
render();
</script>

<?php include 'includes/footer.php'; ?>
