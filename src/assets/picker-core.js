// Weighted Picker pure logic: no DOM, no globals beyond these declarations.
// Loaded as a plain script before picker.js; also require()-able from Node for tests.

const DAY_MS      = 86400000;
const CSV_DEFAULT_WEIGHT = 100;
const EARTH_MILES = 3958.8;
const PICKER_KEY_V1 = 'randomizer_picker_v1';
const PICKER_KEY_V2 = 'randomizer_picker_v2';

/*
 * v2 state shape (PICKER_KEY_V2):
 *   { version: 2, current: setId, avoidLast, history: [{ setId, optId, set, pick, ts }],
 *     sets: [{ id, name, options: [{ id, name, weight, days?, location?: { lat, lng }, area? }],
 *              settings: { decay, distance: { on, halfMiles, origin: 'me' | 'origin:<id>' | 'opt:<id>' },
 *                          origins: [{ id, name, location: { lat, lng } }] } }] }
 * History `set` / `pick` are the names at pick time, shown when the set or option no longer exists.
 */

function defaultSettings() {
    return {
        decay:    { on: false, strength: 0.6, halfLifeDays: 3 },
        distance: { on: false, halfMiles: 3, origin: 'me' },
        origins:  [],
    };
}

// crypto.randomUUID needs a secure context (and a recent browser); fall back to a random string.
function defaultNewId() {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function isId(v) {
    return typeof v === 'string' && v !== '';
}

// Keeps `id` unless it is missing or already in `seen`, then records the result in `seen`.
function freshId(id, seen, newId) {
    let v = isId(id) ? id : newId();
    while (seen.has(v)) v = newId();
    seen.add(v);
    return v;
}

function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

function findSet(state, setId) {
    return state.sets.find(s => s.id === setId) || null;
}

// Every set, option and saved origin id in a state; imports regenerate ids that collide with these.
function collectIds(state) {
    const ids = new Set();
    for (const set of state.sets) {
        ids.add(set.id);
        for (const o of set.options) ids.add(o.id);
        for (const o of set.settings.origins) ids.add(o.id);
    }
    return ids;
}

// Cleans a stored v2 state in place (and returns it). `defaults` is a factory returning a fresh default state.
function normalizeState(raw, defaults, newId = defaultNewId) {
    // An earlier v2 build keyed sets by id instead of storing an array.
    if (isObj(raw) && isObj(raw.sets)) raw = { ...raw, sets: Object.values(raw.sets) };
    let state = isObj(raw) && Array.isArray(raw.sets) ? raw : null;
    if (state) state.sets = state.sets.filter(isObj);
    if (!state || state.sets.length === 0) state = defaults();
    state.version = 2;
    if (!Array.isArray(state.history)) state.history = [];
    const setIds = new Set();
    for (const set of state.sets) {
        set.id = freshId(set.id, setIds, newId);
        set.name = String(set.name ?? '');
        set.options = Array.isArray(set.options) ? set.options.filter(isObj) : [];
        const optIds = new Set();
        for (const o of set.options) {
            o.id = freshId(o.id, optIds, newId);
            // Tolerate a flat lat/lng left on an option.
            if (!o.location) {
                const loc = toLocation(o);
                if (loc) o.location = loc;
            }
            delete o.lat;
            delete o.lng;
        }
        set.settings = normalizeSettings(set.settings, newId);
    }
    if (!state.sets.some(s => s.id === state.current)) state.current = state.sets[0].id;
    return state;
}

function readStoredJSON(storage, key) {
    try {
        const raw = storage && storage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch { return null; }
}

function savePickerState(storage, state) {
    try { if (storage) storage.setItem(PICKER_KEY_V2, JSON.stringify(state)); } catch {}
}

// Two-way migration: v2 wins; otherwise v1 is migrated and written to v2 at once. The v1 key is only
// ever read, never written or removed, so a code revert still finds the old data.
function loadPickerState(storage, defaults, newId = defaultNewId) {
    const v2 = readStoredJSON(storage, PICKER_KEY_V2);
    if (isObj(v2) && (Array.isArray(v2.sets) || isObj(v2.sets))) return normalizeState(v2, defaults, newId);
    const v1 = readStoredJSON(storage, PICKER_KEY_V1);
    if (isObj(v1) && isObj(v1.sets)) {
        const state = normalizeState(migrateV1(v1, newId), defaults, newId);
        savePickerState(storage, state);
        return state;
    }
    return normalizeState(null, defaults, newId);
}

// Converts a v1 option ({name, weight, days?, lat?, lng?, area?}) to v2 without touching other fields.
function v1OptionToV2(o, newId) {
    const src = isObj(o) ? o : {};
    const out = { id: newId() };
    for (const [k, v] of Object.entries(src)) {
        if (k === 'lat' || k === 'lng' || k === 'id') continue;
        out[k] = isObj(v) ? { ...v } : v;
    }
    const loc = toLocation(src);
    if (loc) out.location = loc;
    return out;
}

// v1 settings point at saved origins by index ("origin:<n>") and options by name ("opt:<name>").
// `options` are the set's v2 options. An unresolvable reference is kept as-is, so it still shows
// as a missing origin, the same as before.
function v1SettingsToV2(raw, options, newId) {
    const src = isObj(raw) ? raw : {};
    const dist = isObj(src.distance) ? src.distance : {};
    const s = normalizeSettings({ ...src, distance: { ...dist, origin: 'me' } }, newId);
    const ref = typeof dist.origin === 'string' ? dist.origin : 'me';
    let m;
    if ((m = /^origin:(\d+)$/.exec(ref))) {
        const o = s.origins[parseInt(m[1], 10)];
        s.distance.origin = o ? 'origin:' + o.id : ref;
    } else if ((m = /^opt:(.+)$/s.exec(ref))) {
        const o = options.find(x => x.name === m[1]);
        s.distance.origin = o ? 'opt:' + o.id : ref;
    }
    return s;
}

// Pure: builds a v2 state from a v1 one ({sets: {name: [options]}, settings: {name: {...}}, history,
// current, avoidLast}) without mutating it. History rows are matched to ids by their current names;
// rows whose set or option no longer exists keep their names with a null id and stop affecting decay.
function migrateV1(raw, newId = defaultNewId) {
    const src = isObj(raw) ? raw : {};
    const rawSets = isObj(src.sets) ? src.sets : {};
    const rawSettings = isObj(src.settings) ? src.settings : {};
    const byName = new Map();
    const sets = Object.keys(rawSets).map(name => {
        const options = (Array.isArray(rawSets[name]) ? rawSets[name] : []).map(o => v1OptionToV2(o, newId));
        const set = { id: newId(), name, options, settings: v1SettingsToV2(rawSettings[name], options, newId) };
        byName.set(name, set);
        return set;
    });
    const history = (Array.isArray(src.history) ? src.history : []).filter(isObj).map(h => {
        const set = byName.get(h.set);
        const opt = set ? set.options.find(o => o.name === h.pick) : null;
        return { setId: set ? set.id : null, optId: opt ? opt.id : null, set: h.set, pick: h.pick, ts: h.ts };
    });
    const current = byName.get(src.current);
    const out = { version: 2, sets, current: current ? current.id : (sets[0] ? sets[0].id : null), history };
    if ('avoidLast' in src) out.avoidLast = !!src.avoidLast;
    return out;
}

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

// `loc` is a location object { lat, lng } (opt.location, origin.location, or the browser location).
function hasCoords(loc) {
    return !!loc && isLatLng(loc.lat, loc.lng);
}

// Reads lat/lng off any object (a location, or a flat v1 option/origin). Returns a new {lat, lng} or null.
function toLocation(src) {
    if (!src || typeof src !== 'object') return null;
    const lat = toCoord(src.lat), lng = toCoord(src.lng);
    return isLatLng(lat, lng) ? { lat, lng } : null;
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

function formatLatLng(loc) {
    return hasCoords(loc) ? `${loc.lat}, ${loc.lng}` : '';
}

// Saved origins accept { id, name, location } or the flat v1 { name, lat, lng }; missing or
// duplicate ids are assigned.
function normalizeSettings(raw, newId = defaultNewId) {
    const d = defaultSettings();
    const s = (raw && typeof raw === 'object') ? raw : {};
    const decay = (s.decay && typeof s.decay === 'object') ? s.decay : {};
    const dist  = (s.distance && typeof s.distance === 'object') ? s.distance : {};
    const origin = typeof dist.origin === 'string' && /^(me|origin:.+|opt:.+)$/s.test(dist.origin)
        ? dist.origin : d.distance.origin;
    const originIds = new Set();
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
            .map(o => ({
                id:       o && o.id,
                name:     String((o && o.name) || '').trim(),
                location: toLocation(o && o.location) || toLocation(o),
            }))
            .filter(o => o.name && o.location)
            .map(o => ({ ...o, id: freshId(o.id, originIds, newId) })),
    };
}

// Removes a saved origin by id; if it was the selected origin, falls back to 'me'.
function removeSavedOrigin(settings, originId) {
    const i = settings.origins.findIndex(o => o.id === originId);
    if (i === -1) return;
    settings.origins.splice(i, 1);
    if (settings.distance.origin === 'origin:' + originId) settings.distance.origin = 'me';
}

function haversineMiles(a, b) {
    const rad = x => x * Math.PI / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Resolves a set's distance origin to a {lat, lng} location: `options` is the set's option list,
// `myLocation` the browser location or null. Saved origins and options are referenced by id.
function pickOrigin(settings, options, myLocation) {
    const origin = settings.distance.origin;
    if (origin === 'me') return myLocation;
    let o = null;
    if (origin.startsWith('origin:')) o = settings.origins.find(x => x.id === origin.slice(7));
    else if (origin.startsWith('opt:')) o = (options || []).find(x => x.id === origin.slice(4));
    return o && hasCoords(o.location) ? o.location : null;
}

// History is matched by set and option id, so renames keep their decay. An option deleted and then
// re-added under the same name gets a new id and deliberately does not inherit the old history.
function computeDecayFactor(history, optId, setId, decay, now) {
    const maxDays = decay.halfLifeDays * 5;
    let factor = 1;
    for (const h of history) {
        if (h.setId !== setId || h.optId !== optId || !isId(optId)) continue;
        const daysAgo = Math.max(0, (now - Number(h.ts)) / DAY_MS);
        if (!Number.isFinite(daysAgo) || daysAgo > maxDays) continue;
        factor *= 1 - decay.strength * 0.5 ** (daysAgo / decay.halfLifeDays);
    }
    return factor;
}

function distanceFactor(miles, halfMiles) {
    return 0.5 ** (miles / halfMiles);
}

// ctx: { history, setId, origin (resolved {lat, lng} or null), now (ms), today (0-6) }.
function computeWeightBreakdown(opt, s, ctx) {
    const base = Number(opt.weight) || 0;
    const day  = Number((opt.days || {})[ctx.today] || 0);
    const b = { base, day, decay: 1, distance: 1, miles: null, decayOn: s.decay.on, distanceOn: s.distance.on };
    if (s.decay.on) b.decay = computeDecayFactor(ctx.history, opt.id, ctx.setId, s.decay, ctx.now);
    if (s.distance.on && hasCoords(opt.location)) {
        const origin = ctx.origin;
        if (origin) {
            b.miles = haversineMiles(origin, opt.location);
            b.distance = distanceFactor(b.miles, s.distance.halfMiles);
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

// Weights are whole numbers; decimals round to the nearest (0.5 -> 1), negatives clamp to 0.
function parseWeight(value) {
    const n = parseFloat(value);
    return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 1;
}

// `sets` is the v2 set array.
function isSetNameTaken(sets, name) {
    // "__proto__" was unstorable as a v1 name-keyed set, so keep treating it as taken.
    return name === '__proto__' || sets.some(s => s.name === name);
}

// Keeps only weekday keys 0-6 with finite integer bonuses.
function normalizeDays(days) {
    const out = {};
    if (!days || typeof days !== 'object') return out;
    for (let d = 0; d < 7; d++) {
        const n = Number(days[d]);
        if (days[d] !== '' && days[d] !== null && Number.isFinite(n)) out[d] = Math.trunc(n);
    }
    return out;
}

// Accepts v2 options ({ id, location: { lat, lng } }) and the flat v1 / CSV shape (lat, lng at top level).
// A missing id is generated; normalizeImportedSet handles collisions.
function normalizeImportedOption(o, newId = defaultNewId) {
    const out = {
        id:     isId(o && o.id) ? o.id : newId(),
        name:   String((o && o.name) || '').trim(),
        weight: parseWeight(o && o.weight),
        days:   normalizeDays(o && o.days),
    };
    const loc = toLocation(o && o.location) || toLocation(o);
    if (loc) out.location = loc;
    // area is a free-form grouping label (CSV "./Area" rows), not part of the location.
    const area = String((o && o.area) || '').trim();
    if (area) out.area = area;
    return out;
}

// Cleans an imported set: a v2 export ({ version: 2, id, name, options, settings }) or a v1 export / CSV
// result ({ name, options, settings? } with flat coords and index/name origin refs). Ids that are
// missing or collide with `takenIds` (or each other) are regenerated, and the distance origin is
// remapped to follow them. Returns { id, name (trimmed, may be blank), options, settings }.
function normalizeImportedSet(data, takenIds = new Set(), newId = defaultNewId) {
    const src = isObj(data) ? data : {};
    // Earlier stable-ID exports included the set id but omitted the version.
    const isV2 = Number(src.version) >= 2 || (src.version == null && isId(src.id));
    const seen = new Set(takenIds);
    const optMap = new Map();
    const options = [];
    for (const raw of Array.isArray(src.options) ? src.options : []) {
        const o = normalizeImportedOption(isV2 ? raw : { ...(isObj(raw) ? raw : {}), id: undefined }, newId);
        if (!o.name) continue;
        const oldId = o.id;
        o.id = freshId(o.id, seen, newId);
        if (!optMap.has(oldId)) optMap.set(oldId, o.id);
        options.push(o);
    }
    let settings;
    if (isV2) {
        settings = normalizeSettings(src.settings, newId);
        const originMap = new Map();
        for (const o of settings.origins) {
            const oldId = o.id;
            o.id = freshId(o.id, seen, newId);
            if (!originMap.has(oldId)) originMap.set(oldId, o.id);
        }
        const ref = settings.distance.origin;
        if (ref.startsWith('opt:') && optMap.has(ref.slice(4))) settings.distance.origin = 'opt:' + optMap.get(ref.slice(4));
        else if (ref.startsWith('origin:') && originMap.has(ref.slice(7))) settings.distance.origin = 'origin:' + originMap.get(ref.slice(7));
    } else {
        settings = v1SettingsToV2(src.settings, options, newId);
        for (const o of settings.origins) {
            const oldId = o.id;
            o.id = freshId(o.id, seen, newId);
            if (settings.distance.origin === 'origin:' + oldId) settings.distance.origin = 'origin:' + o.id;
        }
    }
    return {
        id:   freshId(isV2 ? src.id : null, seen, newId),
        name: String(src.name || '').trim(),
        options,
        settings,
    };
}

// One set as an export file object (re-importable by normalizeImportedSet).
function buildSetExport(set) {
    return { version: 2, id: set.id, name: set.name, options: set.options, settings: set.settings };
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
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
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
        // Weights are whole numbers: decimals round, the same as parseWeight.
        const opt = { name, weight: Number.isFinite(weight) ? Math.max(0, Math.round(weight)) : CSV_DEFAULT_WEIGHT };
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

if (typeof module !== 'undefined') module.exports = {
    DAY_MS, CSV_DEFAULT_WEIGHT, EARTH_MILES, PICKER_KEY_V1, PICKER_KEY_V2,
    defaultSettings, defaultNewId, freshId, findSet, collectIds, normalizeState, loadPickerState, savePickerState,
    migrateV1, toNum, toCoord, isLatLng, hasCoords, toLocation, parseLatLng, formatLatLng,
    normalizeSettings, removeSavedOrigin, haversineMiles, pickOrigin, computeDecayFactor, distanceFactor,
    computeWeightBreakdown, round2, breakdownTitle, parseWeight, isSetNameTaken, normalizeDays,
    normalizeImportedOption, normalizeImportedSet, buildSetExport, parseCsvLine, parsePickerCsv,
};
