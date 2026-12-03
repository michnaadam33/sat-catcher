// Unit tests of the site's collection model: `npm test` (Node 18+, no dependencies).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildCollection, constellationOf, groupByConstellation } from '../site/js/collection.js';

test('constellation names are derived from satellite names', () => {
  const cases = {
    'Tianqi-16': 'Tianqi',
    'FossaSat-2E19': 'FossaSat',
    'CSTP-2.11': 'CSTP',
    'ET-001A': 'ET-001',
    'SNIPE B': 'SNIPE',
    'Norby-2 FSK': 'Norby',
    Surv_CSTP_261114_A: 'Surveillance',
    unknown: 'Unknown',
  };
  for (const [name, expected] of Object.entries(cases)) assert.equal(constellationOf(name), expected, name);
});

test('sat_meta.json overrides and aliases win', () => {
  const meta = { 'Orbital Temple': { constellation: 'Art' }, _aliases: { Fossa: 'FossaSat' } };
  assert.equal(constellationOf('Orbital Temple', meta), 'Art');
  assert.equal(constellationOf('Fossa-3', meta), 'FossaSat');
});

const STATS = {
  listened: [
    { name: 'Norby-2', sessions: 3, freq: 436.5, mode: 'LoRa' },
    { name: 'Tianqi', sessions: 9, freq: 400.45, mode: 'LoRa' },
    { name: 'SNIPE B', sessions: 1 },
  ],
  satellites: [
    { name: 'Norby-2', count: 5, first: '2020-01-01T00:00:00Z', best_rssi: -120 },
    { name: 'Tianqi', count: 10, first: '2020-01-01T00:00:00Z' },
  ],
};

test('listened and caught satellites are merged', () => {
  const coll = buildCollection({ stats: STATS, meta: {} });
  const norby = coll.find((s) => s.name === 'Norby-2');
  assert.equal(norby.count, 5);
  assert.equal(norby.sessions, 3);
  assert.equal(norby.freq, 436.5);
  assert.equal(norby.caught, true);
  assert.equal(coll.find((s) => s.name === 'SNIPE B').caught, false);
});

test('a generic constellation name is split into attributed members', () => {
  const orbits = {
    groups: { Tianqi: ['Tianqi-1', 'Tianqi-2', 'Tianqi-3'] },
    inferred: { 'Tianqi-1': { count: 6, first: '2020-01-01T00:00:00Z' }, 'Tianqi-2': { count: 1 } },
  };
  const coll = buildCollection({ stats: STATS, meta: {}, orbits });
  const byName = Object.fromEntries(coll.map((s) => [s.name, s]));

  assert.equal(byName.Tianqi, undefined);
  assert.equal(byName['Tianqi-1'].count, 6);
  assert.equal(byName['Tianqi-1'].est, true);
  assert.equal(byName['Tianqi-2'].rare, true);
  assert.equal(byName['Tianqi-3'].caught, false);
  assert.equal(byName['Tianqi-3'].freq, 400.45, 'members inherit the frequency');
  // 10 logged - 7 attributed
  assert.equal(byName['Tianqi (unidentified)'].count, 3);
  assert.equal(byName['Tianqi (unidentified)'].rare, false);

  const tianqi = groupByConstellation(coll).find((g) => g.name === 'Tianqi');
  assert.equal(tianqi.total, 3, 'the unidentified remainder is not a satellite');
  assert.equal(tianqi.caught, 2);
});
