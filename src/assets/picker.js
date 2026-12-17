// Weighted Picker DOM, state and event handlers. Needs picker-core.js and the header.php helpers loaded first.
// Plain script: functions stay global so the inline onclick="..." handlers in picker.php keep working.

const DAY_NAMES   = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TODAY       = new Date().getDay();
const COORDS_HINT = 'Enter two numbers like "40.2338, -111.6585".';
const DETAILS_ICON = `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M2 3.5a.5.5 0 0 1 .5-.5h2.55a2 2 0 0 1 3.9 0h4.55a.5.5 0 0 1 0 1H8.95a2 2 0 0 1-3.9 0H2.5a.5.5 0 0 1-.5-.5zm0 9a.5.5 0 0 1 .5-.5h6.55a2 2 0 0 1 3.9 0h.55a.5.5 0 0 1 0 1h-.55a2 2 0 0 1-3.9 0H2.5a.5.5 0 0 1-.5-.5zM7 2.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm4 9a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/></svg>`;

const expandedRows = new Set();

// Browser geolocation result; deliberately never persisted.
let myLocation = null;

function defaultState() {
    const id = defaultNewId();
    return {
        version: 2,
        sets: [{
            id,
            name: 'Lunch',
            options: [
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
            ].map(o => ({ id: defaultNewId(), ...o })),
            settings: defaultSettings(),
        }],
        current: id,
        history: []
    };
}

// localStorage itself can throw (e.g. storage blocked); core treats a null storage as empty.
const storage = (() => { try { return localStorage; } catch { return null; } })();

function saveState() {
    savePickerState(storage, state);
}

// Reads randomizer_picker_v2, or migrates randomizer_picker_v1 (left untouched) into it.
let state = loadPickerState(storage, defaultState);
// Bumped by anything that should drop a pick still animating (reset, Clear history).
let pickEpoch = 0;

function currentSet() {
    return findSet(state, state.current);
}

function resolveOrigin(set) {
    return pickOrigin(set.settings, set.options, myLocation);
}

function weightBreakdown(opt, set) {
    const s = set.settings;
    // Only resolve the origin when distance weighting can use it.
    const origin = s.distance.on && hasCoords(opt.location) ? resolveOrigin(set) : null;
    return computeWeightBreakdown(opt, s, { history: state.history, setId: set.id, origin, now: Date.now(), today: TODAY });
}

function buildPairs(set, excludeId = null) {
    const pairs = [];
    let total = 0;
    for (const o of set.options) {
        if (excludeId !== null && o.id === excludeId) continue;
        const w = weightBreakdown(o, set).eff;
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
    sel.replaceChildren(...state.sets.map(set => new Option(set.name, set.id, false, set.id === state.current)));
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

// Sets a control's value only when it differs, so an untouched field keeps its caret and selection.
function syncValue(id, value) {
    const el = document.getElementById(id);
    if (el.value !== String(value)) el.value = value;
}

// Syncs the static settings controls in picker.php to state. Replaces no buttons, so a click that
// follows an edit still lands. Saved origins are listed by renderOriginList.
function renderSettings() {
    const s = currentSet().settings;
    const flags = [s.decay.on && 'decay', s.distance.on && 'distance'].filter(Boolean);
    document.getElementById('settingsSummary').textContent = flags.length ? '· ' + flags.join(', ') + ' on' : '';

    document.getElementById('decayOn').checked = s.decay.on;
    document.getElementById('distanceOn').checked = s.distance.on;
    syncValue('decayStrength', Math.round(s.decay.strength * 100));
    syncValue('decayHalfLife', s.decay.halfLifeDays);
    syncValue('distanceHalfMiles', s.distance.halfMiles);

    // innerHTML on the select swaps its options but keeps the element itself.
    document.getElementById('originSelect').innerHTML = renderOriginOptions(s);
    const originOk = !s.distance.on || resolveOrigin(currentSet());
    document.getElementById('originWarn').classList.toggle('hidden', !!originOk);
}

function renderOriginList() {
    document.getElementById('originList').innerHTML = currentSet().settings.origins.map((o, i) => `
        <div class="flex items-center gap-2 text-xs">
            <span class="flex-1 min-w-0 text-ink-dim">${escHtml(o.name)}</span>
            <span class="font-mono text-subtle">${escHtml(formatLatLng(o.location))}</span>
            <button onclick="removeOrigin(${i})" aria-label="Remove origin ${escHtml(o.name)}"
                    class="w-7 h-7 flex items-center justify-center text-subtle hover:text-red-500 rounded transition-colors">&#x2715;</button>
        </div>`).join('');
}

function hasDetails(opt) {
    return Object.values(opt.days || {}).some(v => Number(v) !== 0) || hasCoords(opt.location) || !!opt.area;
}

function chanceTotal(breakdowns) {
    return breakdowns.reduce((s, b) => s + b.eff, 0);
}

function rowHtml(opt, i, b, total) {
    const eff  = b.eff;
    const pct  = total > 0 ? Math.round((eff / total) * 100) : 0;
    const days = opt.days || {};
    const expanded = expandedRows.has(opt);
    const noLoc = b.distanceOn && !hasCoords(opt.location);

    return `<div data-row="${i}">
        <div class="flex items-center gap-2 px-4 py-2.5 hover:bg-raised/30 transition-colors">
            <input type="text" aria-label="Option name" data-field="name"
                   value="${escHtml(opt.name)}"
                   onchange="updateOption(${i}, 'name', this.value)"
                   class="flex-1 min-w-0 bg-transparent border border-transparent hover:border-edge-strong focus:border-accent-solid rounded px-2 py-1 text-sm text-ink-soft focus:outline-none focus:bg-raised">
            <span data-noloc class="text-xs text-faint ${noLoc ? '' : 'hidden'}" title="No lat, lng set: distance ignored">no location</span>
            <input type="number" min="0" aria-label="Weight" data-field="weight"
                   value="${Number(opt.weight)}"
                   onchange="updateOption(${i}, 'weight', this.value)"
                   class="w-16 field rounded px-2 py-1 text-sm text-ink-soft text-center">
            <span data-chance title="${escHtml(breakdownTitle(b))}" class="w-10 text-right text-xs font-mono ${eff === 0 ? 'text-faint' : 'text-subtle'}">${eff === 0 ? 'skip' : pct + '%'}</span>
            <button onclick="toggleDetails(${i})" data-details
                    title="Details" aria-label="Details" aria-expanded="${expanded}"
                    class="w-7 h-7 flex items-center justify-center rounded transition-colors ${hasDetails(opt) || expanded ? 'text-accent' : 'text-subtle hover:text-muted'}">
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
                <input type="text" placeholder="lat, lng" aria-label="Lat, lng" data-field="coords"
                       value="${escHtml(formatLatLng(opt.location))}"
                       onchange="updateOptionCoords(${i}, this.value)"
                       class="flex-1 min-w-0 field rounded px-2 py-1 text-xs text-ink-soft font-mono">
                <input type="text" placeholder="Area" aria-label="Area" data-field="area"
                       value="${escHtml(opt.area || '')}"
                       onchange="updateOptionArea(${i}, this.value)"
                       class="flex-1 min-w-0 field rounded px-2 py-1 text-xs text-ink-soft">
            </div>
            <p class="text-xs text-subtle font-mono">Paste coordinates from a Google Maps right-click. Blank clears.</p>
        </div>` : ''}
    </div>`;
}

// Full rebuild of #optionList. Only for structural changes (add/remove option, set switch, import, reset).
function renderOptions() {
    const list = document.getElementById('optionList');
    const set = currentSet();
    const options = set.options;

    if (options.length === 0) {
        list.innerHTML = '<div class="px-4 py-4 text-subtle text-sm">No options yet — add one below.</div>';
        return;
    }

    const breakdowns = options.map(o => weightBreakdown(o, set));
    const total = chanceTotal(breakdowns);
    list.innerHTML = options.map((opt, i) => rowHtml(opt, i, breakdowns[i], total)).join('');
}

function rowEl(i) {
    return document.querySelector(`#optionList [data-row="${i}"]`);
}

// Updates each row's chance cell, "no location" badge and Details colour in place, without replacing
// any input or button, so an in-progress edit, focus and a pending click all survive.
function renderWeights() {
    const set = currentSet();
    const options = set.options;
    const rows = document.querySelectorAll('#optionList [data-row]');
    if (rows.length !== options.length) { renderOptions(); return; }

    const breakdowns = options.map(o => weightBreakdown(o, set));
    const total = chanceTotal(breakdowns);
    options.forEach((opt, i) => {
        const row = rows[i];
        const b   = breakdowns[i];
        const cell = row.querySelector('[data-chance]');
        cell.textContent = b.eff === 0 ? 'skip' : (total > 0 ? Math.round((b.eff / total) * 100) : 0) + '%';
        cell.title = breakdownTitle(b);
        cell.classList.toggle('text-faint', b.eff === 0);
        cell.classList.toggle('text-subtle', b.eff !== 0);
        row.querySelector('[data-noloc]').classList.toggle('hidden', !(b.distanceOn && !hasCoords(opt.location)));
        const lit = hasDetails(opt) || expandedRows.has(opt);
        const details = row.querySelector('[data-details]');
        details.classList.toggle('text-accent', lit);
        details.classList.toggle('text-subtle', !lit);
        details.classList.toggle('hover:text-muted', !lit);
    });
}

// Sets an option field input back to what state holds (after normalising or rejecting an edit).
function syncField(i, field, value) {
    const el = rowEl(i)?.querySelector(`[data-field="${field}"]`);
    if (el && el.value !== String(value)) el.value = value;
}

function renderDayEditor(days, i) {
    return DAY_NAMES.map((d, di) => {
        const val     = Number(days[di] || 0);
        const isToday = di === TODAY;
        return `<div class="flex flex-col items-center gap-1">
            <span class="text-xs font-mono ${isToday ? 'text-accent' : 'text-subtle'}">${d}</span>
            <input type="number" value="${val}" aria-label="${d} bonus" data-field="day${di}"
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

// History rows show the set's and option's current names; the stored names are a fallback once they're gone.
function historyNames(h) {
    const set = findSet(state, h.setId);
    const opt = set && h.optId ? set.options.find(o => o.id === h.optId) : null;
    return { set: set ? set.name : h.set, pick: opt ? opt.name : h.pick };
}

function renderHistory() {
    renderCappedList(document.getElementById('historyList'), state.history, 30, h => {
        const names = historyNames(h);
        return `
        <div class="flex items-center gap-2 px-4 py-2.5">
            <span class="flex-1 text-sm text-ink-dim">${escHtml(names.pick)}</span>
            <span class="text-xs text-subtle">${escHtml(names.set)}</span>
            <span class="text-xs text-subtle font-mono">${formatWhen(h.ts)}</span>
        </div>
    `;
    }, '<div class="px-4 py-3 text-subtle text-sm">No picks yet</div>');
}

function render() {
    document.getElementById('avoidLast').checked = !!state.avoidLast;
    renderSetSelect();
    renderSettings();
    renderOriginList();
    renderOptions();
    renderHistory();
}

// Rebuilds only row i, to open or close its details panel.
function toggleDetails(i) {
    const set = currentSet();
    const opts = set.options;
    const opt = opts[i];
    if (!expandedRows.delete(opt)) expandedRows.add(opt);
    const row = rowEl(i);
    if (!row) { renderOptions(); return; }
    const breakdowns = opts.map(o => weightBreakdown(o, set));
    row.outerHTML = rowHtml(opt, i, breakdowns[i], chanceTotal(breakdowns));
    rowEl(i).querySelector('[data-details]').focus();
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
    syncField(i, 'day' + day, v);
    renderWeights();
}


function updateOptionCoords(i, value) {
    const opt = currentSet().options[i];
    const c = parseLatLng(value);
    if (c === undefined) { showToast(COORDS_HINT, 'error'); syncField(i, 'coords', formatLatLng(opt.location)); return; }
    if (c) opt.location = { lat: c.lat, lng: c.lng }; else delete opt.location;
    saveState();
    syncField(i, 'coords', formatLatLng(opt.location));
    // Coords change the origin select's option list and whether the origin resolves.
    renderSettings();
    renderWeights();
}

function updateOptionArea(i, value) {
    const opt = currentSet().options[i];
    const area = value.trim();
    if (area) opt.area = area; else delete opt.area;
    saveState();
    syncField(i, 'area', opt.area || '');
    renderWeights();
}

function addOption() {
    const nameEl   = document.getElementById('newName');
    const weightEl = document.getElementById('newWeight');
    const name   = nameEl.value.trim();
    const weight = parseWeight(weightEl.value);
    if (!name) { nameEl.focus(); return; }
    // A fresh id: re-adding a deleted option's name does not bring back its decay history.
    currentSet().options.push({ id: defaultNewId(), name, weight });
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
    const options = currentSet().options;
    expandedRows.delete(options[i]);
    options.splice(i, 1);
    saveState();
    renderSettings();
    renderOptions();
}

// Patches in place: rows are not rebuilt, so a click on another row's button right after this
// change event still lands.
function updateOption(i, field, value) {
    const options = currentSet().options;
    const opt = options[i];
    if (field === 'weight') {
        opt.weight = parseWeight(value);
        syncField(i, 'weight', Number(opt.weight));
    } else {
        const trimmed = value.trim();
        if (trimmed && trimmed !== opt.name) {
            if (options.some(o => o !== opt && o.name === trimmed)) {
                showToast('Another option already has that name.', 'error');
                syncField(i, 'name', opt.name);
                return;
            }
            // History and an "opt:" origin reference the option id, so nothing else needs rewriting.
            opt.name = trimmed;
        }
        syncField(i, 'name', opt.name);
        // The origin select lists options by name.
        renderSettings();
    }
    saveState();
    renderWeights();
}

// Settings changes patch in place (renderSettings syncs the static controls), so a click on
// Add / Use my location / another control right after an edit still lands.
function updateSettings(fn) {
    fn(currentSet().settings);
    saveState();
    renderSettings();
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
    updateSettings(s => { s.origins.push({ id: defaultNewId(), name, location: { lat: c.lat, lng: c.lng } }); });
    renderOriginList();
}

function removeOrigin(i) {
    updateSettings(s => { if (s.origins[i]) removeSavedOrigin(s, s.origins[i].id); });
    renderOriginList();
}

document.getElementById('setSelect').addEventListener('change', function () {
    state.current = this.value;
    expandedRows.clear();
    saveState();
    render();
});

function isNameTaken(name) {
    return isSetNameTaken(state.sets, name);
}

// Prompts for a set name. Returns the trimmed name, or null when blank, unchanged from `current`, or taken.
async function askSetName(message, initial, current = null) {
    const name = ((await promptText(message, initial)) || '').trim();
    if (!name || name === current) return null;
    if (isNameTaken(name)) { showToast('A set with that name already exists.', 'error'); return null; }
    return name;
}

async function promptNewSet() {
    const trimmed = await askSetName('New set name:');
    if (!trimmed) return;
    const set = { id: defaultNewId(), name: trimmed, options: [], settings: defaultSettings() };
    state.sets.push(set);
    state.current = set.id;
    expandedRows.clear();
    saveState();
    render();
}

async function renameCurrentSet() {
    const set = currentSet();
    const trimmed = await askSetName('Rename set to:', set.name, set.name);
    if (!trimmed) return;
    // Settings live on the set and history references its id, so a rename is just the name.
    set.name = trimmed;
    saveState();
    render();
}

async function deleteCurrentSet() {
    if (state.sets.length <= 1) { showToast('Cannot delete the last set.', 'error'); return; }
    if (!await confirmAction(`Delete set "${currentSet().name}"?`, 'Delete')) return;
    const deleted = state.current;
    state.sets = state.sets.filter(s => s.id !== deleted);
    state.current = state.sets[0].id;
    expandedRows.clear();
    saveState();
    render();
}

// The option id of the set's latest pick (null if none, or if that row has no option id).
function lastPickFor(setId) {
    for (let i = state.history.length - 1; i >= 0; i--) {
        if (state.history[i].setId === setId) return state.history[i].optId;
    }
    return null;
}

function doPick() {
    // The set can change during the reel animation; log the pick under the set it came from.
    // A reset or Clear history during the reel drops the pick.
    const epoch = pickEpoch;
    const set      = currentSet();
    const { id: setId, name: setName } = set;
    const options  = set.options;
    let { pairs, total } = buildPairs(set);
    if (state.avoidLast && pairs.length > 1) {
        const rest = buildPairs(set, lastPickFor(set.id));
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

    const finish = () => {
        btn.disabled = false;
        if (pickEpoch !== epoch) return;
        if (total > 0) {
            const pct = Math.round((chosen[1] / total) * 100);
            noteEl.textContent = `${pct}% chance today`;
            noteEl.classList.remove('hidden');
        }

        document.getElementById('pickStatus').textContent = 'Picked ' + pick;
        pushCapped(state.history, { setId, optId: chosen[0].id, set: setName, pick, ts: Date.now() }, 200);
        saveState();
        renderHistory();
        // Chance cells only: a full list rebuild here would eat an in-progress edit.
        if (currentSet().settings.decay.on) renderWeights();

    };

    const ITEM_H   = 60;
    const REEL_LEN = 22;
    // Reduced motion: no reel, so the winner shows at once (the same final frame as the reel).
    const reduced  = prefersReducedMotion();
    const eligible = pairs.map(([o]) => o);
    const reel = [];
    for (let i = 0; i < (reduced ? 0 : REEL_LEN); i++) {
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

    if (reduced) { finish(); return; }

    requestAnimationFrame(() => {
        const reelEl = document.getElementById('pickerReel');
        reelEl.style.transition = 'transform 1.5s cubic-bezier(0.18, 0.9, 0.3, 1)';
        reelEl.style.transform  = `translateY(-${(reel.length - 1) * ITEM_H}px)`;
    });

    setTimeout(finish, 1550);
}

async function resetToDefaults() {
    if (!await confirmAction('Reset all sets and history to defaults?', 'Reset')) return;
    state = defaultState();
    pickEpoch++;
    expandedRows.clear();
    saveState();
    render();
}

async function clearHistory() {
    if (!await confirmAction('Clear pick history?', 'Clear')) return;
    state.history = [];
    pickEpoch++;
    saveState();
    renderHistory();
    renderWeights();
}

function exportSet() {
    const set = currentSet();
    const blob = new Blob([JSON.stringify(buildSetExport(set), null, 2)], { type: 'application/json' });
    downloadBlob(blob, set.name.replace(/[^a-zA-Z0-9-_]+/g, '_') + '_options.json');
}


// Shared by file importers: resolves name conflicts, cleans options/settings (v1 or v2 export, or
// CSV rows), regenerates missing or colliding ids, switches to the new set.
async function addImportedSet(data) {
    const set = normalizeImportedSet(data, collectIds(state));
    let finalName = set.name || 'Imported';
    if (isNameTaken(finalName)) {
        finalName = await askSetName(`Set "${finalName}" already exists. New name:`, finalName + ' 2');
        if (!finalName) return false;
    }
    set.name = finalName;
    state.sets.push(set);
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
