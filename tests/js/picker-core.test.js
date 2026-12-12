const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../../src/assets/picker-core.js');

const {
    DAY_MS, CSV_DEFAULT_WEIGHT, defaultSettings, toNum, toCoord, isLatLng, parseLatLng, normalizeSettings,
    haversineMiles, decayFactorFor, distanceFactor, weightBreakdownFor, parseWeight,
    normalizeImportedOption, normalizeImportedSet, migrateV1State, normalizeState, parseCsvLine, parsePickerCsv,
} = core;

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const PROVO = { lat: 40.2338, lng: -111.6585 };
const SLC = { lat: 40.7608, lng: -111.8910 };

function makeOpt({ id, name = 'Opt', weight = 100, days = {}, lat, lng } = {}) {
    const opt = { id: id ?? name, name, weight, days };
    if (lat !== undefined || lng !== undefined) opt.location = { lat, lng };
    return opt;
}

function counterIds(prefix = 'id') {
    let n = 0;
    return () => `${prefix}-${++n}`;
}

function makeSettings({ decay = {}, distance = {} } = {}) {
    const s = defaultSettings();
    Object.assign(s.decay, decay);
    Object.assign(s.distance, distance);
    return s;
}

function pick(optId, daysAgo, setId = 'lunch') {
    return { setId, optId, pick: optId, ts: NOW - daysAgo * DAY_MS };
}

function approx(actual, expected, eps = 1e-9) {
    assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} to be within ${eps} of ${expected}`);
}

test('toNum returns fallback for blank, null and non-numeric input', () => {
    assert.equal(toNum('', 5, 0, 10), 5);
    assert.equal(toNum(null, 5, 0, 10), 5);
    assert.equal(toNum('abc', 5, 0, 10), 5);
    assert.equal(toNum(undefined, 5, 0, 10), 5);
});

test('toNum clamps to min and max', () => {
    assert.equal(toNum(-3, 5, 0, 10), 0);
    assert.equal(toNum(99, 5, 0, 10), 10);
    assert.equal(toNum('7', 5, 0, 10), 7);
});

test('toCoord treats null, undefined and empty string as NaN rather than 0', () => {
    assert.ok(Number.isNaN(toCoord(null)));
    assert.ok(Number.isNaN(toCoord(undefined)));
    assert.ok(Number.isNaN(toCoord('')));
    assert.equal(toCoord('12.5'), 12.5);
});

test('isLatLng rejects blank coordinates instead of treating them as 0,0', () => {
    assert.equal(isLatLng(toCoord(null), toCoord(null)), false);
    assert.equal(isLatLng(toCoord(undefined), toCoord(undefined)), false);
    assert.equal(isLatLng(toCoord(''), toCoord('')), false);
    assert.equal(isLatLng(0, 0), true);
});

test('isLatLng rejects out-of-range latitude and longitude', () => {
    assert.equal(isLatLng(90.1, 0), false);
    assert.equal(isLatLng(-90.1, 0), false);
    assert.equal(isLatLng(0, 180.1), false);
    assert.equal(isLatLng(0, -180.1), false);
    assert.equal(isLatLng(90, 180), true);
});

test('parseLatLng parses a Google Maps style pair', () => {
    assert.deepEqual(parseLatLng('40.2338, -111.6585'), { lat: 40.2338, lng: -111.6585 });
});

test('parseLatLng returns null for blank input', () => {
    assert.equal(parseLatLng(''), null);
    assert.equal(parseLatLng('   '), null);
    assert.equal(parseLatLng(null), null);
});

test('parseLatLng returns undefined for one number, three numbers, or out-of-range values', () => {
    assert.equal(parseLatLng('40.2338'), undefined);
    assert.equal(parseLatLng('1, 2, 3'), undefined);
    assert.equal(parseLatLng('95, 10'), undefined);
    assert.equal(parseLatLng('10, 190'), undefined);
    assert.equal(parseLatLng('nowhere'), undefined);
});

test('normalizeSettings returns defaults for garbage input', () => {
    for (const garbage of [null, undefined, 'junk', 42, [], { decay: 'x', distance: 5, origins: 'nope' }]) {
        assert.deepEqual(normalizeSettings(garbage), defaultSettings());
    }
});

test('normalizeSettings clamps strength to 0-1', () => {
    assert.equal(normalizeSettings({ decay: { strength: 5 } }).decay.strength, 1);
    assert.equal(normalizeSettings({ decay: { strength: -1 } }).decay.strength, 0);
});

test('normalizeSettings clamps half-life to 0.1-365 days', () => {
    assert.equal(normalizeSettings({ decay: { halfLifeDays: 0 } }).decay.halfLifeDays, 0.1);
    assert.equal(normalizeSettings({ decay: { halfLifeDays: 9999 } }).decay.halfLifeDays, 365);
});

test('normalizeSettings clamps halfMiles to 0.1-1000', () => {
    assert.equal(normalizeSettings({ distance: { halfMiles: 0 } }).distance.halfMiles, 0.1);
    assert.equal(normalizeSettings({ distance: { halfMiles: 99999 } }).distance.halfMiles, 1000);
});

test('normalizeSettings falls back to "me" for an invalid origin string', () => {
    assert.equal(normalizeSettings({ distance: { origin: 'somewhere' } }).distance.origin, 'me');
    assert.equal(normalizeSettings({ distance: { origin: 'origin:abc' } }).distance.origin, 'me');
    assert.equal(normalizeSettings({ distance: { origin: 7 } }).distance.origin, 'me');
});

test('normalizeSettings keeps valid origin strings', () => {
    const origins = [{ id: 'o2', name: 'Home', location: PROVO }];
    assert.equal(normalizeSettings({ distance: { origin: 'origin:o2' }, origins }).distance.origin, 'origin:o2');
    assert.equal(normalizeSettings({ distance: { origin: 'opt:Pizza' } }).distance.origin, 'opt:Pizza');
});

test('normalizeSettings drops origins without a name or valid coordinates', () => {
    const loc = { lat: 40.2, lng: -111.6 };
    const out = normalizeSettings({
        origins: [
            { id: 'home', name: 'Home', location: loc },
            { name: '', location: loc },
            { name: '   ', location: loc },
            { location: loc },
            { name: 'NoCoords' },
            { name: 'OutOfRange', location: { lat: 100, lng: 0 } },
        ],
    });
    assert.deepEqual(out.origins, [{ id: 'home', name: 'Home', location: loc }]);
});

test('normalizeSettings drops origins with null coordinates', () => {
    const out = normalizeSettings({ origins: [
        { name: 'Null', location: { lat: null, lng: null } },
        { name: 'Blank', location: { lat: '', lng: '' } },
        { name: 'FlatNull', lat: null, lng: null },
    ] });
    assert.deepEqual(out.origins, []);
});

test('haversineMiles gives about 38.4 straight-line miles between Provo and Salt Lake City', () => {
    const miles = haversineMiles(PROVO, SLC);
    assert.ok(miles > 37.9 && miles < 38.9, `got ${miles}`);
});

test('haversineMiles is zero for identical points', () => {
    approx(haversineMiles(PROVO, PROVO), 0);
});

test('decayFactorFor is 1 with no history', () => {
    assert.equal(decayFactorFor([], 'lunch', 'Pizza', { strength: 0.6, halfLifeDays: 3 }, NOW), 1);
});

test('decayFactorFor is 1 - strength for a pick made today', () => {
    approx(decayFactorFor([pick('Pizza', 0)], 'lunch', 'Pizza', { strength: 0.6, halfLifeDays: 3 }, NOW), 0.4);
});

test('decayFactorFor recovers half the penalty one half-life later', () => {
    approx(decayFactorFor([pick('Pizza', 3)], 'lunch', 'Pizza', { strength: 0.6, halfLifeDays: 3 }, NOW), 0.7);
});

test('decayFactorFor ignores picks older than 5 half-lives', () => {
    const decay = { strength: 0.6, halfLifeDays: 3 };
    assert.equal(decayFactorFor([pick('Pizza', 15.5)], 'lunch', 'Pizza', decay, NOW), 1);
    assert.ok(decayFactorFor([pick('Pizza', 14.5)], 'lunch', 'Pizza', decay, NOW) < 1);
});

test('decayFactorFor ignores history from other sets and other options', () => {
    const history = [pick('Pizza', 0, 'dinner'), pick('Tacos', 0, 'lunch')];
    assert.equal(decayFactorFor(history, 'lunch', 'Pizza', { strength: 0.6, halfLifeDays: 3 }, NOW), 1);
});

test('decayFactorFor multiplies the penalty of repeated picks', () => {
    const history = [pick('Pizza', 0), pick('Pizza', 0)];
    approx(decayFactorFor(history, 'lunch', 'Pizza', { strength: 0.6, halfLifeDays: 3 }, NOW), 0.16);
});

test('distanceFactor is 0.5 at exactly halfMiles', () => {
    const origin = { lat: 0, lng: 0 };
    const opt = { lat: 0, lng: 1 };
    const miles = haversineMiles(origin, opt);
    const out = distanceFactor(opt, origin, miles);
    approx(out.factor, 0.5);
    approx(out.miles, miles);
});

test('distanceFactor is 1 at zero distance', () => {
    approx(distanceFactor(PROVO, PROVO, 3).factor, 1);
});

test('distanceFactor is 1 with null miles when the option has no coordinates', () => {
    assert.deepEqual(distanceFactor(makeOpt().location, PROVO, 3), { miles: null, factor: 1 });
});

test('distanceFactor is 1 with null miles when the origin is missing', () => {
    assert.deepEqual(distanceFactor(makeOpt({ lat: 40, lng: -111 }).location, null, 3), { miles: null, factor: 1 });
});

test('weightBreakdownFor keeps base 0 at 0 even with a positive day bonus', () => {
    const b = weightBreakdownFor(makeOpt({ weight: 0, days: { 1: 50 } }), makeSettings(), { history: [], setId: 'lunch', now: NOW, weekday: 1, origin: null });
    assert.equal(b.eff, 0);
});

test('weightBreakdownFor clamps a negative day bonus at 0', () => {
    const b = weightBreakdownFor(makeOpt({ weight: 30, days: { 1: -50 } }), makeSettings(), { history: [], setId: 'lunch', now: NOW, weekday: 1, origin: null });
    assert.equal(b.eff, 0);
});

test('weightBreakdownFor adds the day bonus for the matching weekday only', () => {
    const opt = makeOpt({ weight: 100, days: { 1: 20 } });
    const ctx = { history: [], setId: 'lunch', now: NOW, origin: null };
    assert.equal(weightBreakdownFor(opt, makeSettings(), { ...ctx, weekday: 1 }).eff, 120);
    assert.equal(weightBreakdownFor(opt, makeSettings(), { ...ctx, weekday: 2 }).eff, 100);
});

test('weightBreakdownFor multiplies decay and distance into the effective weight', () => {
    const opt = makeOpt({ name: 'Pizza', weight: 100, days: { 1: 20 }, lat: PROVO.lat, lng: PROVO.lng });
    const settings = makeSettings({
        decay: { on: true, strength: 0.6, halfLifeDays: 3 },
        distance: { on: true, halfMiles: 10 },
    });
    const b = weightBreakdownFor(opt, settings, { history: [pick('Pizza', 0)], setId: 'lunch', now: NOW, weekday: 1, origin: SLC });
    const miles = haversineMiles(SLC, PROVO);
    approx(b.decay, 0.4);
    approx(b.miles, miles);
    approx(b.distance, 0.5 ** (miles / 10));
    approx(b.eff, 120 * 0.4 * 0.5 ** (miles / 10));
});

test('weightBreakdownFor ignores decay and distance when they are off', () => {
    const opt = makeOpt({ name: 'Pizza', weight: 100, lat: PROVO.lat, lng: PROVO.lng });
    const b = weightBreakdownFor(opt, makeSettings(), { history: [pick('Pizza', 0)], setId: 'lunch', now: NOW, weekday: 1, origin: SLC });
    assert.equal(b.eff, 100);
    assert.equal(b.miles, null);
});

test('parseCsvLine splits on commas', () => {
    assert.deepEqual(parseCsvLine('a,b,c'), ['a', 'b', 'c']);
});

test('parseCsvLine keeps a comma inside quotes', () => {
    assert.deepEqual(parseCsvLine('"Smith, John",x'), ['Smith, John', 'x']);
});

test('parseCsvLine unescapes doubled quotes', () => {
    assert.deepEqual(parseCsvLine('"say ""hi""",x'), ['say "hi"', 'x']);
});

test('parseCsvLine keeps empty cells', () => {
    assert.deepEqual(parseCsvLine('a,,c,'), ['a', '', 'c', '']);
    assert.deepEqual(parseCsvLine(''), ['']);
});

test('parsePickerCsv strips a leading BOM', () => {
    const out = parsePickerCsv('﻿destination,weight\nPizza,5');
    assert.deepEqual(out, [{ name: 'Pizza', weight: 5 }]);
});

test('parsePickerCsv returns an empty list without a destination header', () => {
    assert.deepEqual(parsePickerCsv('name,weight\nPizza,5'), []);
    assert.deepEqual(parsePickerCsv(''), []);
    assert.deepEqual(parsePickerCsv('\n\n'), []);
});

test('parsePickerCsv defaults a blank weight to 100', () => {
    assert.equal(parsePickerCsv('destination,weight\nPizza,').at(0).weight, CSV_DEFAULT_WEIGHT);
    assert.equal(CSV_DEFAULT_WEIGHT, 100);
});

test('parsePickerCsv defaults weight to 100 when there is no weight column', () => {
    assert.equal(parsePickerCsv('destination\nPizza')[0].weight, 100);
});

test('parsePickerCsv keeps an explicit weight of 0', () => {
    assert.equal(parsePickerCsv('destination,weight\nPizza,0')[0].weight, 0);
});

test('parsePickerCsv applies ./Area rows to the rows that follow', () => {
    const out = parsePickerCsv('destination,weight\n./Downtown\nA,1\nB,2\n./Uptown\nC,3');
    assert.deepEqual(out.map(o => [o.name, o.area]), [['A', 'Downtown'], ['B', 'Downtown'], ['C', 'Uptown']]);
});

test('parsePickerCsv lets the area column override the ./Area marker', () => {
    const out = parsePickerCsv('destination,weight,area\n./Downtown\nA,1,\nB,2,North');
    assert.deepEqual(out.map(o => o.area), ['Downtown', 'North']);
});

test('parsePickerCsv accepts lon and long as the longitude header', () => {
    for (const header of ['lng', 'lon', 'long']) {
        const out = parsePickerCsv(`destination,lat,${header}\nA,40.1,-111.2`);
        assert.deepEqual(out[0].location, { lat: 40.1, lng: -111.2 });
    }
});

test('parsePickerCsv leaves out coordinates when either cell is blank', () => {
    const out = parsePickerCsv('destination,lat,lng\nA,40.1,\nB,,-111.2');
    assert.equal('location' in out[0], false);
    assert.equal('location' in out[1], false);
    assert.equal('lat' in out[0], false);
    assert.equal('lng' in out[1], false);
});

test('parsePickerCsv skips blank lines and leading blank lines', () => {
    const out = parsePickerCsv('\n\ndestination,weight\n\nA,1\n   \n,,\nB,2\n');
    assert.deepEqual(out.map(o => o.name), ['A', 'B']);
});

test('parsePickerCsv handles CRLF line endings', () => {
    const out = parsePickerCsv('destination,weight\r\nA,1\r\nB,2\r\n');
    assert.deepEqual(out.map(o => o.name), ['A', 'B']);
});

test('parseWeight floors at 0 and falls back to 1 for non-numbers', () => {
    assert.equal(parseWeight('-5'), 0);
    assert.equal(parseWeight('7'), 7);
    assert.equal(parseWeight('abc'), 1);
    assert.equal(parseWeight(undefined), 1);
});

test('normalizeImportedOption parses weight and floors it at 0', () => {
    assert.equal(normalizeImportedOption({ name: 'A', weight: '12' }).weight, 12);
    assert.equal(normalizeImportedOption({ name: 'A', weight: -4 }).weight, 0);
});

test('normalizeImportedOption does not store null or blank coordinates', () => {
    for (const o of [{ lat: null, lng: null }, { lat: '', lng: '' }, { lat: 40 }, {}]) {
        const out = normalizeImportedOption({ name: 'A', ...o });
        assert.equal('location' in out, false);
        assert.equal('lat' in out, false);
        assert.equal('lng' in out, false);
    }
});

test('normalizeImportedOption stores valid coordinates as numbers', () => {
    const out = normalizeImportedOption({ name: 'A', lat: '40.5', lng: '-111.5' });
    assert.deepEqual(out.location, { lat: 40.5, lng: -111.5 });
    assert.equal('lat' in out, false);
});

test('normalizeImportedOption trims area and drops it when blank', () => {
    assert.equal(normalizeImportedOption({ name: 'A', area: '  North  ' }).area, 'North');
    assert.equal('area' in normalizeImportedOption({ name: 'A', area: '   ' }), false);
    assert.equal('area' in normalizeImportedOption({ name: 'A' }), false);
});

function v1Fixture() {
    return {
        sets: {
            Lunch: [
                { name: 'Pizza', weight: 3, days: { 5: 20 }, lat: 40.2338, lng: -111.6585, area: 'Downtown' },
                { name: 'Tacos', weight: 1, lat: null, lng: null },
                { name: 'Thai', weight: 2, area: 'North' },
            ],
            Dinner: [
                { name: 'Pizza', weight: 1, lat: 40.7608, lng: -111.8910 },
                { name: 'Sushi', weight: 2 },
            ],
        },
        settings: {
            Lunch: {
                decay: { on: true, strength: 0.5, halfLifeDays: 2 },
                distance: { on: true, halfMiles: 5, origin: 'origin:1' },
                origins: [{ name: 'Home', lat: 40.1, lng: -111.7 }, { name: 'Office', lat: 40.3, lng: -111.6 }],
            },
            Dinner: { decay: { on: false }, distance: { on: true, origin: 'opt:Pizza' }, origins: [] },
        },
        current: 'Dinner',
        avoidLast: true,
        history: [
            { set: 'Lunch', pick: 'Pizza', ts: NOW - DAY_MS },
            { set: 'Dinner', pick: 'Pizza', ts: NOW - 2 * DAY_MS },
            { set: 'Lunch', pick: 'Gone', ts: NOW - 3 * DAY_MS },
            { set: 'Deleted', pick: 'Burgers', ts: NOW - 4 * DAY_MS },
        ],
    };
}

function setByName(state, name) {
    return Object.values(state.sets).find(s => s.name === name);
}

test('migrateV1State gives every set and option a unique id and keys sets by id', () => {
    const out = migrateV1State(v1Fixture(), counterIds());
    const ids = [];
    for (const [key, set] of Object.entries(out.sets)) {
        assert.equal(set.id, key);
        ids.push(set.id, ...set.options.map(o => o.id));
    }
    assert.equal(ids.length, 2 + 5);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(Object.values(out.sets).map(s => s.name), ['Lunch', 'Dinner']);
});

test('migrateV1State maps history rows to setId and optId by name and keeps the pick name', () => {
    const out = migrateV1State(v1Fixture(), counterIds());
    const lunch = setByName(out, 'Lunch'), dinner = setByName(out, 'Dinner');
    assert.deepEqual(out.history[0], { setId: lunch.id, optId: lunch.options[0].id, set: 'Lunch', pick: 'Pizza', ts: NOW - DAY_MS });
    assert.deepEqual(out.history[1], { setId: dinner.id, optId: dinner.options[0].id, set: 'Dinner', pick: 'Pizza', ts: NOW - 2 * DAY_MS });
    assert.notEqual(out.history[0].optId, out.history[1].optId);
});

test('migrateV1State keeps history rows for missing options or sets with null ids', () => {
    const out = migrateV1State(v1Fixture(), counterIds());
    const lunch = setByName(out, 'Lunch');
    assert.deepEqual(out.history[2], { setId: lunch.id, optId: null, set: 'Lunch', pick: 'Gone', ts: NOW - 3 * DAY_MS });
    assert.deepEqual(out.history[3], { setId: null, optId: null, set: 'Deleted', pick: 'Burgers', ts: NOW - 4 * DAY_MS });
});

test('migrateV1State moves settings onto each set', () => {
    const out = migrateV1State(v1Fixture(), counterIds());
    const lunch = setByName(out, 'Lunch');
    assert.equal('settings' in out, false);
    assert.deepEqual(lunch.settings.decay, { on: true, strength: 0.5, halfLifeDays: 2 });
    assert.equal(lunch.settings.distance.on, true);
    assert.equal(lunch.settings.distance.halfMiles, 5);
    assert.deepEqual(setByName(out, 'Dinner').settings.decay, { on: false, strength: 0.6, halfLifeDays: 3 });
});

test('migrateV1State turns origin:<index> into origin:<id> of the origin at that index', () => {
    const lunch = setByName(migrateV1State(v1Fixture(), counterIds()), 'Lunch');
    const office = lunch.settings.origins[1];
    assert.equal(office.name, 'Office');
    assert.equal(lunch.settings.distance.origin, 'origin:' + office.id);
});

test('migrateV1State turns opt:<name> into opt:<id> of that option in the same set', () => {
    const dinner = setByName(migrateV1State(v1Fixture(), counterIds()), 'Dinner');
    assert.equal(dinner.settings.distance.origin, 'opt:' + dinner.options[0].id);
});

test('migrateV1State moves flat lat/lng into location, drops null coords and keeps area flat', () => {
    const lunch = setByName(migrateV1State(v1Fixture(), counterIds()), 'Lunch');
    const [pizza, tacos, thai] = lunch.options;
    assert.deepEqual(pizza.location, { lat: 40.2338, lng: -111.6585 });
    assert.equal(pizza.area, 'Downtown');
    assert.deepEqual(pizza.days, { 5: 20 });
    assert.equal('lat' in pizza || 'lng' in pizza, false);
    assert.equal('location' in tacos, false);
    assert.equal('lat' in tacos, false);
    assert.equal(thai.area, 'North');
    assert.deepEqual(lunch.settings.origins[0].location, { lat: 40.1, lng: -111.7 });
    assert.equal('lat' in lunch.settings.origins[0], false);
});

test('migrateV1State tracks current by id and keeps avoidLast', () => {
    const out = migrateV1State(v1Fixture(), counterIds());
    assert.equal(out.current, setByName(out, 'Dinner').id);
    assert.equal(out.avoidLast, true);
    assert.equal(out.version, 2);
});

test('migrateV1State does not mutate its input', () => {
    const input = v1Fixture();
    const before = structuredClone(input);
    const out = migrateV1State(input, counterIds());
    setByName(out, 'Lunch').options[0].days[1] = 99;
    assert.deepEqual(input, before);
});

test('migrateV1State output survives normalizeState unchanged', () => {
    const out = migrateV1State(v1Fixture(), counterIds());
    assert.deepEqual(normalizeState(out, counterIds('x')), out);
});

test('decay still applies after renaming an option because history is keyed by id', () => {
    const out = migrateV1State(v1Fixture(), counterIds());
    const lunch = setByName(out, 'Lunch');
    const pizza = lunch.options[0];
    const ctx = { history: out.history, setId: lunch.id, now: NOW, weekday: 1, origin: null };
    const before = weightBreakdownFor(pizza, lunch.settings, ctx).decay;
    pizza.name = 'Pizza Palace';
    lunch.name = 'Lunchtime';
    assert.ok(before < 1);
    assert.equal(weightBreakdownFor(pizza, lunch.settings, ctx).decay, before);
});

test('normalizeImportedSet accepts an old flat-shape JSON export', () => {
    const old = {
        name: 'Lunch',
        options: [{ name: 'Pizza', weight: 2, days: {}, lat: 40.2, lng: -111.6, area: 'North' }, { name: 'Tacos', weight: 1 }],
        settings: {
            decay: { on: true, strength: 0.6, halfLifeDays: 3 },
            distance: { on: true, halfMiles: 3, origin: 'origin:0' },
            origins: [{ name: 'Home', lat: 40.1, lng: -111.7 }],
        },
    };
    const set = normalizeImportedSet(old, new Set(), counterIds());
    assert.ok(set.id);
    assert.equal(set.name, 'Lunch');
    assert.deepEqual(set.options[0], { id: set.options[0].id, name: 'Pizza', weight: 2, days: {}, location: { lat: 40.2, lng: -111.6 }, area: 'North' });
    assert.ok(set.options.every(o => o.id));
    assert.equal(set.settings.distance.origin, 'origin:' + set.settings.origins[0].id);
    assert.deepEqual(set.settings.origins[0].location, { lat: 40.1, lng: -111.7 });
});

test('normalizeImportedSet maps an old opt:<name> origin to the option id', () => {
    const set = normalizeImportedSet({ name: 'L', options: [{ name: 'Pizza', weight: 1 }], settings: { distance: { origin: 'opt:Pizza' } } }, new Set(), counterIds());
    assert.equal(set.settings.distance.origin, 'opt:' + set.options[0].id);
});

test('normalizeImportedSet regenerates colliding ids and follows an opt:<id> origin to the new id', () => {
    const exported = {
        id: 'set-1', name: 'Lunch',
        options: [{ id: 'opt-1', name: 'Pizza', weight: 1, days: {} }, { id: 'opt-2', name: 'Tacos', weight: 1, days: {} }],
        settings: { distance: { on: true, origin: 'opt:opt-1' }, origins: [] },
    };
    const taken = new Set(['set-1', 'opt-1']);
    const set = normalizeImportedSet(exported, taken, counterIds('new'));
    assert.notEqual(set.id, 'set-1');
    assert.notEqual(set.options[0].id, 'opt-1');
    assert.equal(set.options[1].id, 'opt-2');
    assert.equal(set.settings.distance.origin, 'opt:' + set.options[0].id);
    assert.ok(taken.has(set.id) && taken.has(set.options[0].id) && taken.has('opt-2'));
});

test('normalizeImportedSet regenerates duplicate option ids inside one import', () => {
    const set = normalizeImportedSet({ name: 'L', options: [{ id: 'a', name: 'X' }, { id: 'a', name: 'Y' }] }, new Set(), counterIds());
    assert.equal(set.options[0].id, 'a');
    assert.notEqual(set.options[1].id, 'a');
});

test('normalizeImportedSet keeps a duplicated origin id with its first option', () => {
    const set = normalizeImportedSet({
        name: 'L',
        options: [{ id: 'a', name: 'X' }, { id: 'a', name: 'Y' }],
        settings: { distance: { origin: 'opt:a' } },
    }, new Set(), counterIds());
    assert.equal(set.settings.distance.origin, 'opt:' + set.options[0].id);
    assert.notEqual(set.options[0].id, set.options[1].id);
});

test('normalizeImportedSet keeps ids from a new-shape export when nothing collides', () => {
    const exported = {
        id: 'set-9', name: 'Lunch',
        options: [{ id: 'opt-9', name: 'Pizza', weight: 1, days: {}, location: { lat: 40.2, lng: -111.6 } }],
        settings: { distance: { on: true, origin: 'origin:home' }, origins: [{ id: 'home', name: 'Home', location: { lat: 40.1, lng: -111.7 } }] },
    };
    const set = normalizeImportedSet(exported, new Set(), counterIds());
    assert.equal(set.id, 'set-9');
    assert.equal(set.options[0].id, 'opt-9');
    assert.deepEqual(set.options[0].location, { lat: 40.2, lng: -111.6 });
    assert.equal(set.settings.distance.origin, 'origin:home');
});

test('normalizeState returns null without usable sets and falls back to the first set for an unknown current', () => {
    assert.equal(normalizeState(null), null);
    assert.equal(normalizeState({ sets: {} }), null);
    const out = normalizeState({ sets: { a: { name: 'A', options: [] }, b: { name: 'B', options: [] } }, current: 'zzz' });
    assert.equal(out.current, 'a');
    assert.deepEqual(out.history, []);
});

test('stored and migrated set dictionaries have no inherited keys', () => {
    const migrated = migrateV1State(v1Fixture(), counterIds());
    const restored = normalizeState(JSON.parse(JSON.stringify(migrated)));
    assert.equal(Object.getPrototypeOf(migrated.sets), null);
    assert.equal(Object.getPrototypeOf(restored.sets), null);
    assert.deepEqual(restored, migrated);
});
