// Upcoming passes and the live map, computed in the browser with SGP4 from the TLEs in orbits.json.
// satellite.js and Leaflet are loaded lazily from CDNs, so a CDN outage only affects these sections.
import { $, esc, fmtCountdown, fmtDay, fmtTime } from './util.js';

const SATELLITE_JS = 'https://cdn.jsdelivr.net/npm/satellite.js@7.2.0/+esm';
const LEAFLET = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet';

const HORIZON_H = 24;     // how far ahead to search for passes
const MIN_PEAK_EL = 10;   // skip passes peaking lower than this (degrees)
const PASSES_SHOWN = 10;
const TRACK_MIN = 90;     // ground track on the map, minutes ahead
const SCAN_STEP_MS = 30e3;
const DEFAULT_ALT_M = 220;

const COLORS = { station: '#ffd489', sat: '#35e0ff', satRing: '#7df0ff', outline: '#04070f' };

const deg = (r) => (r * 180) / Math.PI;
const rad = (d) => (d * Math.PI) / 180;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (az) => COMPASS[Math.round((((az % 360) + 360) % 360) / 45) % 8];

let sat; // satellite.js module

/** Where a satellite is at a given time, as seen from the observer. */
function lookAt(rec, observer, date) {
  const pv = sat.propagate(rec, date);
  if (!pv?.position) return null;
  const gmst = sat.gstime(date);
  const look = sat.ecfToLookAngles(observer, sat.eciToEcf(pv.position, gmst));
  const geo = sat.eciToGeodetic(pv.position, gmst);
  return {
    el: deg(look.elevation), az: deg(look.azimuth), range: look.rangeSat,
    lat: deg(geo.latitude), lon: deg(geo.longitude), alt: geo.height,
  };
}

// ------------------------------------------------------------- passes

/** Passes in the next HORIZON_H hours: scanned in 30 s steps, horizon crossings bisected to 1 s. */
function findPasses(s, observer, from) {
  const elAt = (t) => lookAt(s.rec, observer, new Date(t))?.el ?? -90;
  const crossing = (a, b, rising) => {
    while (b - a > 1000) {
      const m = (a + b) / 2;
      if ((elAt(m) > 0) === rising) b = m;
      else a = m;
    }
    return b;
  };
  const describe = (start, stop, maxEl) => ({
    sat: s, start, stop, maxEl,
    from: compass(lookAt(s.rec, observer, new Date(start))?.az ?? 0),
    to: compass(lookAt(s.rec, observer, new Date(stop))?.az ?? 0),
  });

  const passes = [];
  const end = from + HORIZON_H * 3600e3;
  let prevEl = elAt(from);
  let start = prevEl > 0 ? from : null;
  let maxEl = prevEl;
  for (let t = from + SCAN_STEP_MS; t <= end; t += SCAN_STEP_MS) {
    const el = elAt(t);
    if (prevEl <= 0 && el > 0) {
      start = crossing(t - SCAN_STEP_MS, t, true);
      maxEl = el;
    } else if (start != null) {
      maxEl = Math.max(maxEl, el);
    }
    if (start != null && prevEl > 0 && el <= 0) {
      if (maxEl >= MIN_PEAK_EL) passes.push(describe(start, crossing(t - SCAN_STEP_MS, t, false), maxEl));
      start = null;
    }
    prevEl = el;
  }
  return passes;
}

const NO_PASSES = `No passes above ${MIN_PEAK_EL}° in the next ${HORIZON_H} h.`;

function renderNext(passes, observer) {
  const now = Date.now();
  const p = passes.find((x) => x.stop > now);
  const box = $('#next-pass');
  if (!p) {
    box.className = 'nextpass empty';
    box.innerHTML = `<div class="who"><div class="sat">${NO_PASSES}</div></div>`;
    return;
  }
  const live = p.start <= now;
  const el = live ? Math.round(lookAt(p.sat.rec, observer, new Date(now))?.el ?? 0) : null;
  box.className = 'nextpass';
  box.innerHTML = `<div class="who">
      <div class="sat">${esc(p.sat.name)}</div>
      <div class="mis">${fmtDay(p.start)} ${fmtTime(p.start)}–${fmtTime(p.stop)} · peak <b>${Math.round(p.maxEl)}°</b>
        · ${p.from} → ${p.to}${p.sat.caught ? '' : ' · not caught yet'}</div>
    </div>
    <div class="when">
      <div class="cd${live ? ' live' : ''}">${live ? `${el}°` : fmtCountdown(p.start - now)}</div>
      <div class="cdl">${live ? `overhead now · ends in ${fmtCountdown(p.stop - now)}` : 'until acquisition of signal'}</div>
    </div>`;
}

function renderPasses(passes, observer) {
  const now = Date.now();
  const rows = passes.filter((p) => p.stop > now).slice(0, PASSES_SHOWN);
  $('#passes tbody').innerHTML = rows.map((p) => {
    const live = p.start <= now;
    const when = live
      ? `<span class="live">● overhead</span> <span class="small muted">el ${Math.round(lookAt(p.sat.rec, observer, new Date(now))?.el ?? 0)}°, ends in ${fmtCountdown(p.stop - now)}</span>`
      : `in <strong>${fmtCountdown(p.start - now)}</strong>`;
    return `<tr class="${live ? 'now' : ''}">
      <td>${esc(p.sat.name)}${p.sat.caught ? '' : ' <span class="small muted">(not caught)</span>'}</td>
      <td>${when}</td>
      <td class="r">${fmtDay(p.start)} ${fmtTime(p.start)}</td>
      <td class="r">${Math.round(p.maxEl)}°</td>
      <td class="r">${Math.round((p.stop - p.start) / 60000)} min</td>
    </tr>`;
  }).join('') || `<tr><td colspan="5" class="muted">${NO_PASSES}</td></tr>`;
}

function startPasses(sats, observer) {
  let from = Date.now();
  const compute = () => sats.flatMap((s) => findPasses(s, observer, from)).sort((a, b) => a.start - b.start);
  let passes = compute();
  const tick = () => {
    // recompute hourly; in between only the countdowns change
    if (Date.now() - from > 3600e3) {
      from = Date.now();
      passes = compute();
    }
    renderNext(passes, observer);
    renderPasses(passes, observer);
  };
  tick();
  setInterval(tick, 1000);
}

// ------------------------------------------------------------- map

function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  return new Promise((resolve, reject) => {
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `${LEAFLET}.css` });
    const js = Object.assign(document.createElement('script'), { src: `${LEAFLET}.js` });
    js.onload = () => resolve(window.L);
    js.onerror = () => reject(new Error('Leaflet did not load'));
    document.head.append(css, js);
  });
}

/** Splits a ground track where it crosses the antimeridian (no line across the whole map). */
function splitTrack(points) {
  const segments = [[]];
  points.forEach((p, i) => {
    if (i && Math.abs(p[1] - points[i - 1][1]) > 180) segments.push([]);
    segments.at(-1).push(p);
  });
  return segments;
}

async function startMap(sats, station, observer) {
  const L = await loadLeaflet();
  const map = L.map('map', { worldCopyJump: true, minZoom: 1 }).setView([station.lat, station.lon], 2);
  // standard OSM tiles, darkened with a CSS filter (no API key needed)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 8,
    className: 'dark-tiles',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  L.circleMarker([station.lat, station.lon], { radius: 6, color: COLORS.outline, weight: 2, fillColor: COLORS.station, fillOpacity: 1 })
    .addTo(map)
    .bindTooltip('KRK_RUCZAJ_433', { direction: 'right', className: 'sat-label home' });

  const shown = sats.filter((s) => s.caught);
  const popup = (s) => () => {
    const p = lookAt(s.rec, observer, new Date());
    return p
      ? `<strong>${esc(s.name)}</strong><br>altitude ${Math.round(p.alt)} km<br>${Math.round(p.range)} km from the station, el ${Math.round(p.el)}°`
      : esc(s.name);
  };
  const layers = shown.map((s) => ({
    s,
    marker: L.circleMarker([0, 0], { radius: 5, color: COLORS.satRing, weight: 2, fillColor: COLORS.sat, fillOpacity: 0.9 })
      .addTo(map)
      .bindTooltip(esc(s.name), { permanent: shown.length <= 8, direction: 'right', className: 'sat-label' })
      .bindPopup(popup(s)),
    track: L.layerGroup().addTo(map),
  }));

  const drawTracks = () => {
    const now = Date.now();
    for (const { s, track } of layers) {
      const points = [];
      for (let m = 0; m <= TRACK_MIN; m++) {
        const p = lookAt(s.rec, observer, new Date(now + m * 60e3));
        if (p) points.push([p.lat, p.lon]);
      }
      track.clearLayers();
      for (const seg of splitTrack(points)) {
        L.polyline(seg, { color: COLORS.sat, weight: 1.5, opacity: 0.55, dashArray: '3 5' }).addTo(track);
      }
    }
  };
  const moveMarkers = () => {
    const now = new Date();
    for (const { s, marker } of layers) {
      const p = lookAt(s.rec, observer, now);
      if (p) marker.setLatLng([p.lat, p.lon]);
    }
  };
  drawTracks();
  moveMarkers();
  setInterval(moveMarkers, 2000);
  setInterval(drawTracks, 60e3);

  $('#map-note').textContent = shown.length
    ? `${shown.length} caught ${shown.length === 1 ? 'satellite' : 'satellites'}, live positions; dashed line: next ${TRACK_MIN} minutes.`
    : 'The map will show caught satellites after the first packet.';
}

// ------------------------------------------------------------- start

function showUnavailable(message) {
  $('#next-pass').className = 'nextpass empty';
  $('#next-pass').innerHTML = `<div class="who"><div class="sat">${esc(message)}</div></div>`;
  $('#passes tbody').innerHTML = `<tr><td colspan="5" class="muted">${esc(message)}</td></tr>`;
  $('#map-section').hidden = true;
}

export async function initOrbits(orbits, coll) {
  if (!orbits?.sats?.length || !orbits.station) {
    showUnavailable(orbits?.unmatched?.length
      ? `No orbits yet: NORAD IDs are missing for ${orbits.unmatched.join(', ')} (data/sat_map.json).`
      : 'Orbits will appear after the first run of the “orbits” GitHub Action.');
    return;
  }
  try {
    sat = await import(SATELLITE_JS);
  } catch {
    showUnavailable('Could not load the orbit library (satellite.js); passes are unavailable.');
    return;
  }

  const caught = new Set(coll.filter((s) => s.caught).map((s) => s.name));
  const { station } = orbits;
  const observer = { latitude: rad(station.lat), longitude: rad(station.lon), height: (station.alt ?? DEFAULT_ALT_M) / 1000 };
  const sats = [];
  for (const o of orbits.sats) {
    // constellation members only matter once caught; otherwise they would flood the passes
    if (o.member_of && !caught.has(o.name)) continue;
    try {
      sats.push({ name: o.name, rec: sat.twoline2satrec(o.tle1, o.tle2), caught: caught.has(o.name) });
    } catch { /* malformed TLE: skip this satellite */ }
  }

  startPasses(sats, observer);
  if (orbits.unmatched?.length) {
    $('#passes-note').textContent = `No orbit yet (missing NORAD ID): ${orbits.unmatched.join(', ')}.`;
  }
  startMap(sats, station, observer).catch((e) => {
    $('#map-note').textContent = `Could not load the map (${e?.message ?? e}).`;
  });
}
