// The satellite "collection": every satellite the station listened to, caught or not,
// grouped into constellations. Pure data, no DOM.

const RARE_MAX_PACKETS = 2;
const NEW_DAYS = 7;
const MODE_SUFFIX = /[\s_-]+(FSK|GFSK|GMSK|LoRa|BPSK|AFSK)$/i;

/**
 * Constellation of a TinyGS satellite name, unless sat_meta.json overrides it:
 * Tianqi-16 → Tianqi, FossaSat-2E19 → FossaSat, CSTP-2.11 → CSTP, ET-001A → ET-001,
 * SNIPE B → SNIPE, Norby-2 FSK → Norby.
 */
export function constellationOf(name, meta = {}) {
  const own = meta[name]?.constellation;
  if (own) return own;
  if (/^surv/i.test(name)) return 'Surveillance'; // TinyGS listening modes, e.g. Surv_CSTP_261114_A
  if (/^unknown$/i.test(name)) return 'Unknown';
  const base = name.replace(MODE_SUFFIX, '').trim();
  const shortCode = base.match(/^([A-Z]{1,3}-\d+)[A-Z]?$/); // a short code is the name itself: ET-001A
  const c = shortCode
    ? shortCode[1]
    : base.replace(/[\s_-]+[A-Z]$/, '').replace(/[\s_-]*\d[\w.-]*$/, '').trim() || base;
  return meta._aliases?.[c] ?? c;
}

const powerOf = (name, constellation, meta) =>
  meta[name]?.power_dbm ?? meta._constellations?.[constellation]?.power_dbm ?? null;

/**
 * Merges stats.listened, stats.satellites and supported.json into one list of satellites.
 *
 * A generic constellation name (TinyGS logs just "Tianqi") is split into its members using the
 * per-member attribution in orbits.json; packets that could not be attributed stay in a
 * "Tianqi (unidentified)" entry, which is not counted as a satellite.
 */
export function buildCollection({ stats, meta, supported, orbits }) {
  const byName = new Map();
  const get = (name) => {
    if (!byName.has(name)) byName.set(name, { name, count: 0, sessions: 0 });
    return byName.get(name);
  };

  for (const l of stats.listened ?? []) {
    Object.assign(get(l.name), { sessions: l.sessions, lastListen: l.last, freq: l.freq, mode: l.mode });
  }
  for (const s of stats.satellites ?? []) {
    const o = get(s.name);
    Object.assign(o, s, { freq: s.freq ?? o.freq, mode: s.mode || o.mode });
  }
  const supportedNames = Array.isArray(supported) ? supported : supported?.satellites ?? [];
  for (const n of supportedNames) get(typeof n === 'string' ? n : n.name);

  for (const [group, members] of Object.entries(orbits?.groups ?? {})) {
    const generic = byName.get(group);
    if (!generic) continue;
    byName.delete(group);
    let attributed = 0;
    for (const m of members) {
      const o = get(m);
      o.group = group;
      o.freq ??= generic.freq;
      o.mode ||= generic.mode;
      const inferred = orbits.inferred?.[m];
      if (inferred && !o.count) {
        const { count, first, last, best_rssi, best_snr, min_snr } = inferred;
        Object.assign(o, { count, first, last, best_rssi, best_snr, min_snr, est: true });
        attributed += count;
      }
    }
    // packets logged before attribution started, or with no member in view
    const rest = Math.max(0, (generic.count ?? 0) - attributed);
    if (rest) {
      const name = `${group} (unidentified)`;
      byName.set(name, { ...generic, name, count: rest, group, unidentified: true });
    }
  }

  const newSince = Date.now() - NEW_DAYS * 86400e3;
  for (const o of byName.values()) {
    o.constellation = o.group ?? constellationOf(o.name, meta);
    o.power = powerOf(o.name, o.constellation, meta);
    o.caught = o.count > 0;
    o.rare = o.caught && !o.unidentified && o.count <= RARE_MAX_PACKETS;
    o.fresh = Boolean(o.caught && !o.unidentified && o.first && new Date(o.first) >= newSince);
  }
  return [...byName.values()];
}

/** Real satellites only (without the "unidentified" remainder of a constellation). */
export const realSatellites = (coll) => coll.filter((s) => !s.unidentified);

/** Constellations with the most caught satellites first. */
export function groupByConstellation(coll) {
  const groups = new Map();
  for (const s of coll) {
    if (!groups.has(s.constellation)) groups.set(s.constellation, []);
    groups.get(s.constellation).push(s);
  }
  return [...groups.entries()]
    .map(([name, sats]) => {
      const real = realSatellites(sats);
      return {
        name,
        sats,
        total: real.length,
        caught: real.filter((s) => s.caught).length,
        packets: sats.reduce((sum, s) => sum + s.count, 0),
      };
    })
    .sort((a, b) => b.caught - a.caught || b.packets - a.packets || a.name.localeCompare(b.name));
}
