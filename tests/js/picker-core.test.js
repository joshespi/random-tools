'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../../src/assets/picker-core.js');
const {
    DAY_MS, CSV_DEFAULT_WEIGHT, defaultSettings, normalizeState, toNum, toCoord, isLatLng, parseLatLng,
    normalizeSettings, haversineMiles, pickOrigin, computeDecayFactor, distanceFactor, computeWeightBreakdown,
    isSetNameTaken, normalizeDays, normalizeImportedOption, parseCsvLine, parsePickerCsv, parseWeight,
    migrateV1, loadPickerState, savePickerState, normalizeImportedSet, buildSetExport, removeSavedOrigin, collectIds,
    PICKER_KEY_V1, PICKER_KEY_V2,
} = core;

// Deterministic id generator for tests.
const idGen = (prefix = 'id') => { let n = 0; return () => `${prefix}${++n}`; };

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} not within ${eps} of ${b}`);

test('loads earlier v2 storage keyed by id and keeps history attached', () => {
    const set = { id: 'lunch', name: 'Lunch', options: [{ id: 'soup', name: 'Soup', weight: 1 }] };
    const history = [{ setId: 'lunch', optId: 'soup', set: 'Lunch', pick: 'Soup', ts: 1 }];
    const storage = {
        getItem: key => key === PICKER_KEY_V2
            ? JSON.stringify({ version: 2, sets: { lunch: set }, current: 'lunch', history, avoidLast: true })
            : null,
    };
    const state = loadPickerState(storage, () => assert.fail('Existing sets should load'), idGen());
    assert.equal(state.current, 'lunch');
    assert.deepEqual(state.sets[0].options, set.options);
    assert.deepEqual(state.history, history);
    assert.equal(state.avoidLast, true);
});

test('imports an unversioned stable-ID export and follows the first duplicate option', () => {
    const set = normalizeImportedSet({
        id: 'lunch',
        name: 'Lunch',
        options: [{ id: 'same', name: 'Soup' }, { id: 'same', name: 'Salad' }],
        settings: { distance: { on: true, origin: 'opt:same' } },
    }, new Set(['lunch', 'same']), idGen());
    assert.notEqual(set.id, 'lunch');
    assert.notEqual(set.options[0].id, set.options[1].id);
    assert.equal(set.settings.distance.origin, 'opt:' + set.options[0].id);
});

test('toNum', () => {
    assert.equal(toNum('', 5, 0, 10), 5);
    assert.equal(toNum(null, 5, 0, 10), 5);
    assert.equal(toNum('abc', 5, 0, 10), 5);
    assert.equal(toNum(-3, 5, 0, 10), 0);
    assert.equal(toNum(99, 5, 0, 10), 10);
    assert.equal(toNum('7', 5, 0, 10), 7);
});

test('toCoord / isLatLng reject blanks and out-of-range', () => {
    for (const v of [null, undefined, '']) {
        assert.ok(Number.isNaN(toCoord(v)));
        assert.equal(isLatLng(toCoord(v), toCoord(v)), false);
    }
    assert.equal(isLatLng(0, 0), true);
    assert.equal(isLatLng(91, 0), false);
    assert.equal(isLatLng(0, 181), false);
    assert.equal(isLatLng(-91, 0), false);
    assert.equal(isLatLng(0, -181), false);
});

test('parseLatLng', () => {
    assert.deepEqual(parseLatLng('40.2338, -111.6585'), { lat: 40.2338, lng: -111.6585 });
    assert.equal(parseLatLng(''), null);
    assert.equal(parseLatLng('   '), null);
    assert.equal(parseLatLng('40.2'), undefined);
    assert.equal(parseLatLng('1, 2, 3'), undefined);
    assert.equal(parseLatLng('91, 0'), undefined);
    assert.equal(parseLatLng('0, 181'), undefined);
});

test('normalizeSettings', () => {
    assert.deepEqual(normalizeSettings('garbage', idGen()), defaultSettings());
    assert.deepEqual(normalizeSettings(null, idGen()), defaultSettings());
    const hi = normalizeSettings({ decay: { strength: 5, halfLifeDays: 9999 }, distance: { halfMiles: 99999 } });
    assert.equal(hi.decay.strength, 1);
    assert.equal(hi.decay.halfLifeDays, 365);
    assert.equal(hi.distance.halfMiles, 1000);
    const lo = normalizeSettings({ decay: { strength: -1, halfLifeDays: 0 }, distance: { halfMiles: 0 } });
    assert.equal(lo.decay.strength, 0);
    assert.equal(lo.decay.halfLifeDays, 0.1);
    assert.equal(lo.distance.halfMiles, 0.1);
    assert.equal(normalizeSettings({ distance: { origin: 'bogus' } }).distance.origin, 'me');
    assert.equal(normalizeSettings({ distance: { origin: 42 } }).distance.origin, 'me');
    assert.equal(normalizeSettings({ distance: { origin: 'origin:2' } }).distance.origin, 'origin:2');
    assert.equal(normalizeSettings({ distance: { origin: 'opt:Home' } }).distance.origin, 'opt:Home');
    const s = normalizeSettings({ origins: [
        { name: 'Ok', lat: 1, lng: 2 },
        { name: '', lat: 1, lng: 2 },
        { lat: 1, lng: 2 },
        { name: 'NoCoords' },
        { name: 'NullLat', lat: null, lng: 2 },
        { name: 'NullBoth', lat: null, lng: null },
        null,
    ] }, idGen('o'));
    assert.deepEqual(s.origins, [{ id: 'o1', name: 'Ok', location: { lat: 1, lng: 2 } }]);
    // v2 shape: location object, ids kept; a missing or duplicate id is assigned.
    const v2 = normalizeSettings({ origins: [
        { id: 'x', name: 'A', location: { lat: 1, lng: 2 } },
        { id: 'x', name: 'B', location: { lat: 3, lng: 4 } },
        { name: 'C', location: { lat: 5, lng: 6 } },
        { id: 'y', name: 'NoLoc', location: { lat: null, lng: 6 } },
    ] }, idGen('n'));
    assert.deepEqual(v2.origins, [
        { id: 'x',  name: 'A', location: { lat: 1, lng: 2 } },
        { id: 'n1', name: 'B', location: { lat: 3, lng: 4 } },
        { id: 'n2', name: 'C', location: { lat: 5, lng: 6 } },
    ]);
});

test('computeDecayFactor', () => {
    const now = 1_700_000_000_000;
    const decay = { strength: 0.6, halfLifeDays: 3 };
    assert.equal(computeDecayFactor([], 'A', 'S', decay, now), 1);
    near(computeDecayFactor([{ setId: 'S', optId: 'A', ts: now }], 'A', 'S', decay, now), 0.4);
    near(computeDecayFactor([{ setId: 'S', optId: 'A', ts: now - 3 * DAY_MS }], 'A', 'S', decay, now), 0.7);
    assert.equal(computeDecayFactor([{ setId: 'S', optId: 'A', ts: now - 16 * DAY_MS }], 'A', 'S', decay, now), 1);
    assert.equal(computeDecayFactor([{ setId: 'Other', optId: 'A', ts: now }], 'A', 'S', decay, now), 1);
    assert.equal(computeDecayFactor([{ setId: 'S', optId: 'B', ts: now }], 'A', 'S', decay, now), 1);
    // A migrated row whose option no longer existed has optId null and never matches.
    assert.equal(computeDecayFactor([{ setId: 'S', optId: null, pick: 'A', ts: now }], null, 'S', decay, now), 1);
});

test('haversineMiles / distanceFactor', () => {
    const provo = { lat: 40.2338, lng: -111.6585 }, slc = { lat: 40.7608, lng: -111.8910 };
    // Independent flat-earth estimate: ~69.09 mi per degree latitude, longitude scaled by cos(mean lat).
    const dLat = slc.lat - provo.lat;
    const dLng = (slc.lng - provo.lng) * Math.cos((provo.lat + slc.lat) / 2 * Math.PI / 180);
    const expected = Math.hypot(dLat, dLng) * 69.09;
    near(haversineMiles(provo, slc), expected, 1);
    near(haversineMiles(provo, slc), 39, 1);
    assert.equal(haversineMiles(provo, provo), 0);
    assert.equal(distanceFactor(3, 3), 0.5);
    assert.equal(distanceFactor(0, 3), 1);
});

test('pickOrigin', () => {
    const settings = normalizeSettings({ distance: { origin: 'me' }, origins: [{ id: 'oA', name: 'A', lat: 1, lng: 2 }] });
    const me = { lat: 5, lng: 6 };
    assert.equal(pickOrigin(settings, [], me), me);
    settings.distance.origin = 'origin:oA';
    assert.deepEqual(pickOrigin(settings, [], me), { lat: 1, lng: 2 });
    settings.distance.origin = 'origin:missing';
    assert.equal(pickOrigin(settings, [], me), null);
    settings.distance.origin = 'opt:c1';
    const cafe = { id: 'c1', name: 'Cafe', location: { lat: 3, lng: 4 } };
    assert.equal(pickOrigin(settings, [cafe], me), cafe.location);
    assert.equal(pickOrigin(settings, [{ id: 'c1', name: 'Cafe' }], me), null);
    // Options resolve by id, not by name.
    assert.equal(pickOrigin(settings, [{ id: 'c2', name: 'c1', location: { lat: 3, lng: 4 } }], me), null);
});

test('computeWeightBreakdown', () => {
    const now = 1_700_000_000_000;
    const base = () => ({ history: [], setId: 'S', origin: null, now, today: 2 });
    const off = defaultSettings();
    assert.equal(computeWeightBreakdown({ id: 'A', name: 'A', weight: 0, days: { 2: 50 } }, off, base()).eff, 0);
    assert.equal(computeWeightBreakdown({ id: 'A', name: 'A', weight: 10, days: { 2: -50 } }, off, base()).eff, 0);
    assert.equal(computeWeightBreakdown({ id: 'A', name: 'A', weight: 10, days: { 2: 5 } }, off, base()).eff, 15);
    assert.equal(computeWeightBreakdown({ id: 'A', name: 'A', weight: 10 }, off, base()).eff, 10);

    const s = defaultSettings();
    s.decay.on = true; s.distance.on = true;
    const ctx = { ...base(), history: [{ setId: 'S', optId: 'A', ts: now }], origin: { lat: 40, lng: -111 } };
    const opt = { id: 'A', name: 'A', weight: 100, location: { lat: 40, lng: -111 } };
    const b = computeWeightBreakdown(opt, s, ctx);
    near(b.decay, 0.4);
    assert.equal(b.miles, 0);
    assert.equal(b.distance, 1);
    near(b.eff, 40);
    // Distance of exactly halfMiles halves the weight.
    const far = { id: 'A', name: 'A', weight: 100, location: { lat: 40, lng: -111 } };
    const c2 = { ...base(), origin: { lat: 40, lng: -111 } };
    const s2 = defaultSettings(); s2.distance.on = true;
    const mid = { lat: 40, lng: -111 + 3 / (EARTH(40)) };
    const b2 = computeWeightBreakdown({ ...far, location: mid }, s2, c2);
    near(b2.miles, 3, 1e-6);
    near(b2.distance, 0.5, 1e-6);
    near(b2.eff, 50, 1e-4);
    // No coords on option or no origin: factor 1.
    assert.equal(computeWeightBreakdown({ id: 'A', name: 'A', weight: 10 }, s2, c2).distance, 1);
    assert.equal(computeWeightBreakdown(opt, s2, base()).distance, 1);
    assert.equal(computeWeightBreakdown(opt, s2, base()).miles, null);
});

// Degrees of longitude per mile at a latitude, inverted: radians of lng for 1 mile along a parallel.
function EARTH(lat) {
    // Great-circle distance for a small lng delta along a parallel is not exactly cos(lat) * arc, so
    // solve numerically for the delta giving exactly 1 mile, returning miles-per-degree-equivalent.
    let lo = 0, hi = 1;
    for (let i = 0; i < 100; i++) {
        const mid = (lo + hi) / 2;
        haversineMiles({ lat, lng: 0 }, { lat, lng: mid }) < 1 ? lo = mid : hi = mid;
    }
    return 1 / lo;
}

test('parseCsvLine', () => {
    assert.deepEqual(parseCsvLine('a,"b,c",d'), ['a', 'b,c', 'd']);
    assert.deepEqual(parseCsvLine('"say ""hi""",x'), ['say "hi"', 'x']);
    assert.deepEqual(parseCsvLine('a,,c,'), ['a', '', 'c', '']);
    assert.deepEqual(parseCsvLine(''), ['']);
});

test('parsePickerCsv', () => {
    assert.deepEqual(parsePickerCsv('﻿Destination,Weight\nA,5'), [{ name: 'A', weight: 5 }]);
    assert.deepEqual(parsePickerCsv('Name,Weight\nA,5'), []);
    assert.deepEqual(parsePickerCsv(''), []);
    assert.deepEqual(parsePickerCsv('\n\n'), []);
    const r = parsePickerCsv('Destination,Weight\nA,\nB,0\nC,abc');
    assert.equal(r[0].weight, CSV_DEFAULT_WEIGHT);
    assert.equal(r[1].weight, 0);
    assert.equal(r[2].weight, CSV_DEFAULT_WEIGHT);
    const areas = parsePickerCsv('Destination,Weight,Area\n./North,,\nA,1,\nB,2,Override\n./South\nC,3,');
    assert.deepEqual(areas.map(o => o.area), ['North', 'Override', 'South']);
    for (const lngName of ['lng', 'lon', 'long']) {
        const o = parsePickerCsv(`Destination,Lat,${lngName}\nA,40.1,-111.2`)[0];
        assert.equal(o.lat, '40.1');
        assert.equal(o.lng, '-111.2');
    }
    assert.deepEqual(parsePickerCsv('Destination\r\n\r\nA\r\n\r\nB\r\n').map(o => o.name), ['A', 'B']);
});

test('normalizeImportedOption', () => {
    assert.equal(normalizeImportedOption({ name: 'A', weight: '-5' }).weight, 0);
    assert.equal(normalizeImportedOption({ name: 'A', weight: '12' }).weight, 12);
    assert.equal(parseWeight('x'), 1);
    const nul = normalizeImportedOption({ name: ' A ', lat: null, lng: null });
    assert.equal(nul.name, 'A');
    assert.equal('lat' in nul, false);
    assert.equal('lng' in nul, false);
    assert.equal('location' in nul, false);
    // Flat (v1 / CSV) coords are accepted and grouped into location.
    const ok = normalizeImportedOption({ name: 'A', lat: '40.1', lng: '-111.2' });
    assert.equal(ok.location.lat, 40.1);
    assert.equal(ok.location.lng, -111.2);
    assert.equal('lat' in ok, false);
    assert.deepEqual(normalizeImportedOption({ name: 'A', location: { lat: 1, lng: 2 } }).location, { lat: 1, lng: 2 });
    assert.equal(normalizeImportedOption({ id: 'keep', name: 'A' }).id, 'keep');
    assert.equal(normalizeImportedOption({ name: 'A' }, () => 'gen').id, 'gen');
    assert.equal(normalizeImportedOption({ name: 'A', area: '  North ' }).area, 'North');
    assert.equal('area' in normalizeImportedOption({ name: 'A', area: '   ' }), false);
});

test('normalizeDays', () => {
    assert.deepEqual(normalizeDays(null), {});
    assert.deepEqual(normalizeDays('x'), {});
    assert.deepEqual(normalizeDays({ 7: 1, '-1': 2, 8: 3 }), {});
    assert.deepEqual(normalizeDays({ 0: '', 1: null, 2: 'abc' }), {});
    assert.deepEqual(normalizeDays({ 3: '2', 4: -1.7 }), { 3: 2, 4: -1 });
});

test('normalizeState', () => {
    const defaults = () => ({ sets: [{ id: 'd', name: 'Default', options: [{ id: 'x', name: 'X', weight: 1 }] }], current: 'd', history: [] });
    const a = normalizeState({ sets: [{ id: 'a', name: 'A', options: 'nope' }, { id: 'b', name: 'B', options: [] }], current: 'a' }, defaults, idGen());
    assert.deepEqual(a.sets[0].options, []);
    assert.deepEqual(a.history, []);
    const b = normalizeState({ sets: [{ id: 'a', name: 'A', options: [] }, { id: 'b', name: 'B', options: [] }], current: 'Missing' }, defaults, idGen());
    assert.equal(b.current, 'a');
    const c = normalizeState({ sets: [] }, defaults, idGen());
    assert.deepEqual(c.sets.map(s => s.name), ['Default']);
    assert.equal(c.current, 'd');
    assert.deepEqual(c.sets[0].settings, defaultSettings());
    assert.equal(normalizeState(null, defaults, idGen()).current, 'd');
    // Missing or duplicate option ids are assigned; flat coords move into location.
    const d = normalizeState({ sets: [{ id: 's', name: 'S', options: [
        { id: 'o', name: 'P' }, { id: 'o', name: 'Q' }, { name: 'R', lat: 1, lng: 2 },
    ] }] }, defaults, idGen('g'));
    assert.deepEqual(d.sets[0].options.map(o => o.id), ['o', 'g1', 'g2']);
    assert.deepEqual(d.sets[0].options[2].location, { lat: 1, lng: 2 });
    assert.equal('lat' in d.sets[0].options[2], false);
});

test('isSetNameTaken', () => {
    assert.equal(isSetNameTaken([], '__proto__'), true);
    assert.equal(isSetNameTaken([{ id: 'a', name: 'A' }], 'A'), true);
    assert.equal(isSetNameTaken([{ id: 'a', name: 'A' }], 'B'), false);
    assert.equal(isSetNameTaken([], 'toString'), false);
    // Matches names, not ids.
    assert.equal(isSetNameTaken([{ id: 'a', name: 'A' }], 'a'), false);
});

// ---- v2 storage migration, ids, imports ----

const NOW = 1_700_000_000_000;

function v1Fixture() {
    return {
        sets: {
            Lunch: [
                { name: 'Cafe', weight: 3, days: { 1: 5 }, lat: 40.1, lng: -111.2, area: 'North' },
                { name: 'Thai', weight: 0, area: 'South' },
                { name: 'Home', weight: 2, lat: 40.3, lng: -111.4 },
            ],
            Dinner: [{ name: 'Pizza', weight: 1 }],
        },
        settings: {
            Lunch: {
                decay: { on: true, strength: 0.6, halfLifeDays: 3 },
                distance: { on: true, halfMiles: 5, origin: 'origin:1' },
                origins: [{ name: 'Office', lat: 40, lng: -111 }, { name: 'Gym', lat: 41, lng: -112 }],
            },
            Dinner: {
                decay: { on: false, strength: 0.3, halfLifeDays: 2 },
                distance: { on: true, halfMiles: 2, origin: 'opt:Pizza' },
                origins: [],
            },
        },
        history: [
            { set: 'Lunch', pick: 'Cafe', ts: NOW - DAY_MS },
            { set: 'Dinner', pick: 'Pizza', ts: NOW },
            { set: 'Lunch', pick: 'Gone', ts: NOW },
            { set: 'Deleted', pick: 'X', ts: NOW },
        ],
        current: 'Dinner',
        avoidLast: true,
    };
}

function fakeStorage(init = {}) {
    const data = { ...init };
    const writes = [];
    return {
        data, writes,
        getItem: k => (k in data ? data[k] : null),
        setItem: (k, v) => { writes.push(k); data[k] = String(v); },
        removeItem: k => { writes.push('remove:' + k); delete data[k]; },
    };
}

test('migrateV1 preserves sets, options, settings, current and maps refs to ids', () => {
    const raw = v1Fixture();
    const before = JSON.stringify(raw);
    const v2 = migrateV1(raw, idGen());
    assert.equal(JSON.stringify(raw), before, 'input not mutated');

    assert.equal(v2.version, 2);
    assert.deepEqual(v2.sets.map(s => s.name), ['Lunch', 'Dinner']);
    const [lunch, dinner] = v2.sets;
    assert.equal(v2.current, dinner.id);
    assert.equal(v2.avoidLast, true);

    const [cafe, thai, home] = lunch.options;
    assert.deepEqual(cafe, { id: cafe.id, name: 'Cafe', weight: 3, days: { 1: 5 }, area: 'North', location: { lat: 40.1, lng: -111.2 } });
    assert.deepEqual(thai, { id: thai.id, name: 'Thai', weight: 0, area: 'South' });
    assert.deepEqual(home.location, { lat: 40.3, lng: -111.4 });
    const ids = [lunch.id, dinner.id, ...lunch.options.map(o => o.id), ...dinner.options.map(o => o.id)];
    assert.equal(new Set(ids).size, ids.length, 'ids unique');

    // Settings move onto the set; origin:<index> becomes origin:<id>, opt:<name> becomes opt:<id>.
    assert.equal(lunch.settings.decay.on, true);
    assert.equal(lunch.settings.distance.halfMiles, 5);
    assert.deepEqual(lunch.settings.origins.map(o => [o.name, o.location]),
        [['Office', { lat: 40, lng: -111 }], ['Gym', { lat: 41, lng: -112 }]]);
    assert.equal(lunch.settings.distance.origin, 'origin:' + lunch.settings.origins[1].id);
    assert.deepEqual(pickOrigin(lunch.settings, lunch.options, null), { lat: 41, lng: -112 });
    assert.equal(dinner.settings.decay.strength, 0.3);
    assert.equal(dinner.settings.distance.origin, 'opt:' + dinner.options[0].id);

    // History rows map to ids; unmatched names keep their names with null ids.
    assert.deepEqual(v2.history[0], { setId: lunch.id, optId: cafe.id, set: 'Lunch', pick: 'Cafe', ts: NOW - DAY_MS });
    assert.deepEqual(v2.history[1], { setId: dinner.id, optId: dinner.options[0].id, set: 'Dinner', pick: 'Pizza', ts: NOW });
    assert.deepEqual(v2.history[2], { setId: lunch.id, optId: null, set: 'Lunch', pick: 'Gone', ts: NOW });
    assert.deepEqual(v2.history[3], { setId: null, optId: null, set: 'Deleted', pick: 'X', ts: NOW });

    // Decay still applies after migration, and after a later rename of the option.
    const ctx = { history: v2.history, setId: lunch.id, origin: null, now: NOW, today: 0 };
    const before2 = computeWeightBreakdown(cafe, lunch.settings, ctx).decay;
    assert.ok(before2 < 1);
    near(before2, computeDecayFactor([{ setId: 'S', optId: 'A', ts: NOW - DAY_MS }], 'A', 'S', lunch.settings.decay, NOW));
    cafe.name = 'Cafe Rio';
    assert.equal(computeWeightBreakdown(cafe, lunch.settings, ctx).decay, before2);
});

test('migrateV1 keeps unresolvable origin refs as missing', () => {
    const raw = v1Fixture();
    raw.settings.Lunch.distance.origin = 'origin:7';
    raw.settings.Dinner.distance.origin = 'opt:Nope';
    const v2 = migrateV1(raw, idGen());
    assert.equal(pickOrigin(v2.sets[0].settings, v2.sets[0].options, null), null);
    assert.equal(pickOrigin(v2.sets[1].settings, v2.sets[1].options, null), null);
    raw.settings.Lunch.distance.origin = 'me';
    assert.equal(migrateV1(raw, idGen()).sets[0].settings.distance.origin, 'me');
});

test('loadPickerState: v1 migrates to v2, v1 never written', () => {
    const defaults = () => ({ sets: [{ id: 'd', name: 'Default', options: [] }], current: 'd', history: [] });
    const v1Json = JSON.stringify(v1Fixture());
    const st = fakeStorage({ [PICKER_KEY_V1]: v1Json });
    const state = loadPickerState(st, defaults, idGen());
    assert.deepEqual(state.sets.map(s => s.name), ['Lunch', 'Dinner']);
    assert.equal(st.data[PICKER_KEY_V1], v1Json, 'v1 unchanged');
    assert.deepEqual(st.writes, [PICKER_KEY_V2], 'only v2 written');
    assert.deepEqual(JSON.parse(st.data[PICKER_KEY_V2]), JSON.parse(JSON.stringify(state)));

    // Next load reads v2 (same ids), even though v1 is still there.
    const again = loadPickerState(st, defaults, idGen('other'));
    assert.deepEqual(again, JSON.parse(st.data[PICKER_KEY_V2]));
    savePickerState(st, again);
    assert.equal(st.data[PICKER_KEY_V1], v1Json);
    assert.ok(!st.writes.includes(PICKER_KEY_V1) && !st.writes.some(w => w.startsWith('remove:')));

    // Nothing stored: defaults, nothing written. Garbage: defaults.
    const empty = fakeStorage();
    assert.equal(loadPickerState(empty, defaults, idGen()).current, 'd');
    assert.deepEqual(empty.writes, []);
    assert.equal(loadPickerState(fakeStorage({ [PICKER_KEY_V2]: '{oops' }), defaults, idGen()).current, 'd');
    assert.equal(loadPickerState(null, defaults, idGen()).current, 'd');
});

test('parseWeight rounds, clamps negatives, defaults to 1', () => {
    assert.equal(parseWeight('0.5'), 1);
    assert.equal(parseWeight('2.7'), 3);
    assert.equal(parseWeight('2.4'), 2);
    assert.equal(parseWeight('-3'), 0);
    assert.equal(parseWeight('-0.4'), 0);
    assert.ok(Object.is(parseWeight('-0.4'), 0));
    assert.equal(parseWeight('0'), 0);
    assert.equal(parseWeight(7), 7);
    assert.equal(parseWeight(''), 1);
    assert.equal(parseWeight(null), 1);
    assert.equal(normalizeImportedOption({ name: 'A', weight: 2.5 }).weight, 3);
});

test('parsePickerCsv rounds decimal weights', () => {
    const r = parsePickerCsv('Destination,Weight\nA,2.7\nB,2.4\nC,0.5\nD,\nE,0');
    assert.deepEqual(r.map(o => o.weight), [3, 2, 1, CSV_DEFAULT_WEIGHT, 0]);
});

test('normalizeImportedSet: old v1 export JSON', () => {
    const v1Export = {
        name: ' Lunch ',
        options: [
            { name: 'Cafe', weight: 2.6, lat: 40.1, lng: -111.2, area: 'North', days: { 2: 3 } },
            { name: 'Home', weight: 1, lat: '40.3', lng: '-111.4' },
            { name: '  ' },
        ],
        settings: { distance: { on: true, halfMiles: 4, origin: 'opt:Home' }, origins: [{ name: 'Office', lat: 40, lng: -111 }] },
    };
    const set = normalizeImportedSet(v1Export, new Set(), idGen());
    assert.equal(set.name, 'Lunch');
    assert.ok(set.id);
    assert.deepEqual(set.options.map(o => o.name), ['Cafe', 'Home']);
    assert.deepEqual(set.options[0], { id: set.options[0].id, name: 'Cafe', weight: 3, days: { 2: 3 }, location: { lat: 40.1, lng: -111.2 }, area: 'North' });
    assert.equal(set.settings.distance.origin, 'opt:' + set.options[1].id);
    assert.deepEqual(set.settings.origins.map(o => o.name), ['Office']);
    assert.ok(set.settings.origins[0].id);

    v1Export.settings.distance.origin = 'origin:0';
    const s2 = normalizeImportedSet(v1Export, new Set(), idGen());
    assert.equal(s2.settings.distance.origin, 'origin:' + s2.settings.origins[0].id);
    // CSV rows (no settings) import with defaults.
    assert.deepEqual(normalizeImportedSet({ name: 'csv', options: parsePickerCsv('Destination,Weight\nA,1.5') }, new Set(), idGen()).settings, defaultSettings());
});

test('normalizeImportedSet: v2 export roundtrip and id collisions', () => {
    const v2 = migrateV1(v1Fixture(), idGen());
    const lunch = v2.sets[0];
    const exported = JSON.parse(JSON.stringify(buildSetExport(lunch)));
    assert.equal(exported.version, 2);

    // No collisions: ids kept, everything roundtrips.
    const same = normalizeImportedSet(exported, new Set(), idGen('n'));
    assert.deepEqual(same, { id: lunch.id, name: lunch.name, options: lunch.options.map(o => ({ days: {}, ...o })), settings: lunch.settings });

    // Importing into the state it came from: every id collides and is regenerated, refs follow.
    const taken = collectIds(v2);
    const copy = normalizeImportedSet(exported, taken, idGen('n'));
    assert.notEqual(copy.id, lunch.id);
    for (const o of copy.options) assert.ok(!taken.has(o.id));
    for (const o of copy.settings.origins) assert.ok(!taken.has(o.id));
    assert.deepEqual(copy.options.map(o => o.name), lunch.options.map(o => o.name));
    assert.deepEqual(pickOrigin(copy.settings, copy.options, null), { lat: 41, lng: -112 });

    // opt:<id> ref follows a regenerated option id; duplicate ids inside the file are split.
    const dup = normalizeImportedSet({ version: 2, name: 'D', options: [
        { id: 'a', name: 'A', location: { lat: 1, lng: 2 } }, { id: 'a', name: 'B' }, { name: 'C' },
    ], settings: { distance: { origin: 'opt:a' } } }, new Set(['a']), idGen('n'));
    const ids = dup.options.map(o => o.id);
    assert.equal(new Set(ids).size, 3);
    assert.ok(!ids.includes('a'));
    assert.equal(dup.settings.distance.origin, 'opt:' + dup.options[0].id);
});

test('rename option keeps decay; rename set keeps history and settings', () => {
    const state = migrateV1(v1Fixture(), idGen());
    const lunch = state.sets[0];
    const cafe = lunch.options[0];
    const ctx = () => ({ history: state.history, setId: lunch.id, origin: null, now: NOW, today: 0 });
    const d0 = computeWeightBreakdown(cafe, lunch.settings, ctx()).decay;
    assert.ok(d0 < 1);
    cafe.name = 'Renamed';
    lunch.name = 'Midday';
    assert.equal(computeWeightBreakdown(cafe, lunch.settings, ctx()).decay, d0);
    assert.equal(lunch.settings.distance.halfMiles, 5);
    assert.ok(state.history.some(h => h.setId === lunch.id));
    // A deleted then re-added option with the same name gets a new id and no history.
    const readded = { id: 'fresh', name: 'Renamed', weight: 3 };
    assert.equal(computeWeightBreakdown(readded, lunch.settings, ctx()).decay, 1);
});

test('removeSavedOrigin keeps selection by id or resets to me', () => {
    const mk = () => normalizeSettings({ distance: { origin: 'origin:c' }, origins: [
        { id: 'a', name: 'A', lat: 1, lng: 1 }, { id: 'b', name: 'B', lat: 2, lng: 2 }, { id: 'c', name: 'C', lat: 3, lng: 3 },
    ] });
    const s = mk();
    removeSavedOrigin(s, 'a');
    assert.deepEqual(s.origins.map(o => o.id), ['b', 'c']);
    assert.equal(s.distance.origin, 'origin:c');
    assert.deepEqual(pickOrigin(s, [], null), { lat: 3, lng: 3 });
    removeSavedOrigin(s, 'c');
    assert.equal(s.distance.origin, 'me');
    assert.deepEqual(s.origins.map(o => o.id), ['b']);
    const t = mk();
    removeSavedOrigin(t, 'missing');
    assert.equal(t.origins.length, 3);
    assert.equal(t.distance.origin, 'origin:c');
});
