// Loads the JSON files the page is built from.
//   stats.json      written by the Wemos D1 mini (required)
//   orbits.json     written by the "orbits" GitHub Action
//   sat_meta.json   hand-edited overrides; supported.json: optional TinyGS satellite list

export const DEMO = new URLSearchParams(location.search).has('demo');

// A local preview serves the repo root (/site/), so data is one level up; on GitHub Pages it sits alongside.
const DATA_URL = location.pathname.includes('/site/') ? '../data/' : 'data/';

async function getJson(name, { optional = false } = {}) {
  try {
    const r = await fetch(DATA_URL + name, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    if (optional) return null;
    throw e;
  }
}

export async function loadData() {
  const dir = DEMO ? 'sample/' : '';
  const [stats, meta, supported, orbits] = await Promise.all([
    getJson(`${dir}stats.json`),
    getJson('sat_meta.json', { optional: true }),
    getJson('supported.json', { optional: true }),
    getJson(`${dir}orbits.json`, { optional: true }),
  ]);
  return { stats, meta: meta ?? {}, supported, orbits };
}
