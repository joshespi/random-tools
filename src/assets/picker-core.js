// Weighted Picker pure logic: no DOM, no page state. Loaded as a plain script so functions are globals.
const DAY_MS      = 86400000;
const CSV_DEFAULT_WEIGHT = 100;
const EARTH_MILES = 3958.8;

function defaultSettings() {
    return {
        decay:    { on: false, strength: 0.6, halfLifeDays: 3 },
        distance: { on: false, halfMiles: 3, origin: 'me' },
        origins:  [],
    };
}

function newId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    // randomUUID needs a secure context, so plain-http intranet hosts land here.
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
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

function hasCoords(loc) {
    return !!loc && isLatLng(loc.lat, loc.lng);
}

// Reads { location: { lat, lng } } or the legacy flat { lat, lng }. Returns a clean location or null.
function readLocation(o) {
    if (!o || typeof o !== 'object') return null;
    const src = (o.location && typeof o.location === 'object') ? o.location : o;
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

function isUsableId(id) {
    return typeof id === 'string' && id.trim() !== '';
}

// Expects the v2 shape (origin:<id>, opt:<id>); use upgradeSettings for anything that may be legacy.
function normalizeSettings(raw, makeId = newId) {
    const d = defaultSettings();
    const s = (raw && typeof raw === 'object') ? raw : {};
    const decay = (s.decay && typeof s.decay === 'object') ? s.decay : {};
    const dist  = (s.distance && typeof s.distance === 'object') ? s.distance : {};
    const seen = new Set();
    const origins = (Array.isArray(s.origins) ? s.origins : [])
        .map(o => {
            let id = o && o.id;
            if (!isUsableId(id) || seen.has(id)) id = makeId();
            seen.add(id);
            return { id, name: String((o && o.name) || '').trim(), location: readLocation(o) };
        })
        .filter(o => o.name && o.location);
    const wanted = typeof dist.origin === 'string' ? dist.origin : '';
    const origin = wanted === 'me' || /^opt:.+$/s.test(wanted)
        || (wanted.startsWith('origin:') && origins.some(o => 'origin:' + o.id === wanted))
        ? wanted : d.distance.origin;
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
        origins,
    };
}

// Accepts v1 settings (origin:<index>, opt:<name>, flat lat/lng) or v2 settings. options must already have ids.
function upgradeSettings(raw, options = [], makeId = newId) {
    const s = (raw && typeof raw === 'object') ? raw : {};
    const origins = (Array.isArray(s.origins) ? s.origins : []).map(o => {
        const obj = (o && typeof o === 'object') ? o : {};
        return { ...obj, id: isUsableId(obj.id) ? obj.id : makeId() };
    });
    const dist = (s.distance && typeof s.distance === 'object') ? { ...s.distance } : {};
    const origin = typeof dist.origin === 'string' ? dist.origin : 'me';
    if (origin.startsWith('origin:')) {
        const key = origin.slice(7);
        if (!origins.some(o => o.id === key) && /^\d+$/.test(key) && origins[Number(key)]) {
            dist.origin = 'origin:' + origins[Number(key)].id;
        }
    } else if (origin.startsWith('opt:')) {
        const key = origin.slice(4);
        const byName = options.find(o => o.name === key);
        if (!options.some(o => o.id === key) && byName) dist.origin = 'opt:' + byName.id;
    }
    return normalizeSettings({ ...s, distance: dist, origins }, makeId);
}

function haversineMiles(a, b) {
    const rad = x => x * Math.PI / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

function decayFactorFor(history, setId, optId, decay, now) {
    const maxDays = decay.halfLifeDays * 5;
    let factor = 1;
    for (const h of history) {
        if (h.setId !== setId || h.optId !== optId) continue;
        const daysAgo = Math.max(0, (now - Number(h.ts)) / DAY_MS);
        if (!Number.isFinite(daysAgo) || daysAgo > maxDays) continue;
        factor *= 1 - decay.strength * 0.5 ** (daysAgo / decay.halfLifeDays);
    }
    return factor;
}

// Returns { miles: null, factor: 1 } when either side has no coordinates.
function distanceFactor(optLocation, originLocation, halfMiles) {
    if (!hasCoords(optLocation) || !hasCoords(originLocation)) return { miles: null, factor: 1 };
    const miles = haversineMiles(originLocation, optLocation);
    return { miles, factor: 0.5 ** (miles / halfMiles) };
}

// ctx: { history, setId, now, weekday, origin } where origin is the resolved {lat, lng} or null.
function weightBreakdownFor(opt, settings, ctx) {
    const s    = settings;
    const base = Number(opt.weight) || 0;
    const day  = Number((opt.days || {})[ctx.weekday] || 0);
    const b = { base, day, decay: 1, distance: 1, miles: null, decayOn: s.decay.on, distanceOn: s.distance.on };
    if (s.decay.on) b.decay = decayFactorFor(ctx.history, ctx.setId, opt.id, s.decay, ctx.now);
    if (s.distance.on) {
        const d = distanceFactor(opt.location, ctx.origin, s.distance.halfMiles);
        b.miles = d.miles;
        b.distance = d.factor;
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

function weightedPick(pairs, total) {
    if (total <= 0) return null;
    let r = Math.random() * total;
    for (const pair of pairs) {
        r -= pair[1];
        if (r <= 0) return pair;
    }
    return pairs[pairs.length - 1];
}

function parseWeight(value) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? Math.max(0, n) : 1;
}

// Keeps an existing id; normalizeImportedSet resolves collisions.
function normalizeImportedOption(o, makeId = newId) {
    const out = {
        id:     isUsableId(o && o.id) ? o.id : makeId(),
        name:   String((o && o.name) || '').trim(),
        weight: parseWeight(o && o.weight),
        days:   (o && o.days && typeof o.days === 'object') ? { ...o.days } : {},
    };
    const location = readLocation(o);
    if (location) out.location = location;
    const area = String((o && o.area) || '').trim();
    if (area) out.area = area;
    return out;
}

// data: { id?, name, options, settings? } in v1 or v2 shape. taken: ids already in use; new ids are added to it.
function normalizeImportedSet(data, taken = new Set(), makeId = newId) {
    const d = (data && typeof data === 'object') ? data : {};
    const fresh = id => {
        let out = isUsableId(id) && !taken.has(id) ? id : makeId();
        while (taken.has(out)) out = makeId();
        taken.add(out);
        return out;
    };
    const options = (Array.isArray(d.options) ? d.options : [])
        .map(o => normalizeImportedOption(o, makeId))
        .filter(o => o.name);
    const settings = upgradeSettings(d.settings, options, makeId);
    const originOption = options.find(o => settings.distance.origin === 'opt:' + o.id);
    for (const o of options) {
        o.id = fresh(o.id);
    }
    if (originOption) settings.distance.origin = 'opt:' + originOption.id;
    return { id: fresh(d.id), name: String(d.name || '').trim(), options, settings };
}

function makeSet(name, options = [], makeId = newId) {
    return { id: makeId(), name, options: options.map(o => normalizeImportedOption(o, makeId)), settings: defaultSettings() };
}

// v1 history rows whose set or option no longer exists are kept with a null id: still listed, never matched by decay.
function migrateV1State(v1, makeId = newId) {
    const src = (v1 && typeof v1 === 'object') ? v1 : {};
    const rawSets = (src.sets && typeof src.sets === 'object') ? src.sets : {};
    const rawSettings = (src.settings && typeof src.settings === 'object') ? src.settings : {};
    const taken = new Set();
    const sets = Object.create(null), byName = Object.create(null);
    for (const [name, options] of Object.entries(rawSets)) {
        const set = normalizeImportedSet({ name, options, settings: rawSettings[name] }, taken, makeId);
        set.name = name;
        sets[set.id] = set;
        byName[name] = set;
    }
    const history = (Array.isArray(src.history) ? src.history : [])
        .filter(h => h && typeof h === 'object')
        .map(h => {
            const set = Object.prototype.hasOwnProperty.call(byName, h.set) ? byName[h.set] : null;
            const opt = set && set.options.find(o => o.name === h.pick);
            return { setId: set ? set.id : null, optId: opt ? opt.id : null, set: String(h.set || ''), pick: String(h.pick || ''), ts: h.ts };
        });
    const first = Object.keys(sets)[0] || null;
    const current = Object.prototype.hasOwnProperty.call(byName, src.current) ? byName[src.current].id : first;
    return { version: 2, sets, current, history, avoidLast: !!src.avoidLast };
}

// Cleans a stored v2 state. Returns null if it has no usable sets.
function normalizeState(raw, makeId = newId) {
    if (!raw || typeof raw !== 'object' || !raw.sets || typeof raw.sets !== 'object') return null;
    const sets = Object.create(null);
    for (const [id, set] of Object.entries(raw.sets)) {
        if (!set || typeof set !== 'object' || !Array.isArray(set.options)) continue;
        sets[id] = {
            id,
            name: String(set.name || id),
            options: set.options
                .filter(o => o && typeof o === 'object')
                .map(o => ({ ...o, id: isUsableId(o.id) ? o.id : makeId() })),
            settings: normalizeSettings(set.settings, makeId),
        };
    }
    const ids = Object.keys(sets);
    if (!ids.length) return null;
    return {
        version: 2,
        sets,
        current: ids.includes(raw.current) ? raw.current : ids[0],
        history: Array.isArray(raw.history) ? raw.history.filter(h => h && typeof h === 'object') : [],
        avoidLast: !!raw.avoidLast,
    };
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
        const location = iLat !== -1 && iLng !== -1 ? readLocation({ lat: cells[iLat], lng: cells[iLng] }) : null;
        if (location) opt.location = location;
        options.push(opt);
    }
    return options;
}

if (typeof module !== 'undefined') module.exports = {
    DAY_MS, CSV_DEFAULT_WEIGHT, EARTH_MILES,
    newId, defaultSettings, toNum, toCoord, isLatLng, hasCoords, readLocation, parseLatLng, formatLatLng,
    normalizeSettings, upgradeSettings, haversineMiles, decayFactorFor, distanceFactor, weightBreakdownFor,
    round2, breakdownTitle, weightedPick, parseWeight, normalizeImportedOption, normalizeImportedSet, makeSet,
    migrateV1State, normalizeState, parseCsvLine, parsePickerCsv,
};
