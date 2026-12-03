// Upcoming passes and live map, computed in the browser from TLEs (data/orbits.json).
import * as sat from 'https://cdn.jsdelivr.net/npm/satellite.js@7.2.0/+esm';

const HORIZON_H = 24;      // how far ahead to search for passes
const MIN_MAX_EL = 10;     // skip passes peaking below 10°
const PASSES_SHOWN = 10;
const TRACK_MIN = 90;      // ground track on the map (minutes ahead)
const LOCALE = 'en-GB';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const deg = (r) => (r * 180) / Math.PI;
const rad = (d) => (d * Math.PI) / 180;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (az) => COMPASS[Math.round((((az % 360) + 360) % 360) / 45) % 8];

function siteData() {
  if (window.__site) return Promise.resolve(window.__site);
  return new Promise((res) => window.addEventListener('site-ready', () => res(window.__site), { once: true }));
}

function lookAt(rec, observer, date) {
  const pv = sat.propagate(rec, date);
  if (!pv || !pv.position) return null;
  const gmst = sat.gstime(date);
  const ecf = sat.eciToEcf(pv.position, gmst);
  const la = sat.ecfToLookAngles(observer, ecf);
  const gd = sat.eciToGeodetic(pv.position, gmst);
  return {
    el: deg(la.elevation), az: deg(la.azimuth), range: la.rangeSat,
    lat: deg(gd.latitude), lon: deg(gd.longitude), alt: gd.height,
  };
}

// Passes: 30 s steps, horizon crossings refined by bisection to 1 s.
function findPasses(s, observer, from) {
  const out = [];
  const step = 30e3;
  const end = from.getTime() + HORIZON_H * 3600e3;
  const elAt = (t) => lookAt(s.rec, observer, new Date(t))?.el ?? -90;
  const edge = (a, b, rising) => {
    while (b - a > 1000) {
      const m = (a + b) / 2;
      if ((elAt(m) > 0) === rising) b = m; else a = m;
    }
    return b;
  };
  let t = from.getTime();
  let prevEl = elAt(t);
  let start = prevEl > 0 ? t : null;
  let maxEl = prevEl, maxT = t;
  for (t += step; t <= end; t += step) {
    const el = elAt(t);
    if (prevEl <= 0 && el > 0) {
      start = edge(t - step, t, true);
      maxEl = el; maxT = t;
    } else if (start != null && el > maxEl) {
      maxEl = el; maxT = t;
    }
    if (start != null && prevEl > 0 && el <= 0) {
      const stop = edge(t - step, t, false);
      if (maxEl >= MIN_MAX_EL) {
        const aos = lookAt(s.rec, observer, new Date(start));
        const los = lookAt(s.rec, observer, new Date(stop));
        out.push({ sat: s, start, stop, maxEl, maxT, from: aos ? compass(aos.az) : '', to: los ? compass(los.az) : '' });
      }
      start = null;
    }
    prevEl = el;
  }
  return out;
}

function fmtCountdown(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
const fmtTime = (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
const fmtDay = (t) => {
  const d = new Date(t), today = new Date();
  if (d.toDateString() === today.toDateString()) return 'today';
  const tm = new Date(today); tm.setDate(tm.getDate() + 1);
  return d.toDateString() === tm.toDateString() ? 'tomorrow' : d.toLocaleDateString(LOCALE, { weekday: 'short' });
};

function renderNext(passes, observer) {
  const now = Date.now();
  const p = passes.find((x) => x.stop > now);
  const box = $('#next-pass');
  if (!p) {
    box.className = 'nextpass empty';
    box.innerHTML = `<div class="who"><div class="sat">No passes above ${MIN_MAX_EL}° in the next ${HORIZON_H} h.</div></div>`;
    return;
  }
  const live = p.start <= now;
  const cur = live ? lookAt(p.sat.rec, observer, new Date(now)) : null;
  box.className = 'nextpass';
  box.innerHTML = `<div class="who">
      <div class="sat">${esc(p.sat.name)}</div>
      <div class="mis">${fmtDay(p.start)} ${fmtTime(p.start)}–${fmtTime(p.stop)} · peak <b>${Math.round(p.maxEl)}°</b>
        · ${p.from} → ${p.to}${p.sat.caught ? '' : ' · not caught yet'}</div>
    </div>
    <div class="when">
      <div class="cd${live ? ' live' : ''}">${live ? `${Math.round(cur?.el ?? 0)}°` : fmtCountdown(p.start - now)}</div>
      <div class="cdl">${live ? `overhead now · ends in ${fmtCountdown(p.stop - now)}` : 'until acquisition of signal'}</div>
    </div>`;
}

function renderPasses(passes, observer) {
  const now = Date.now();
  const rows = passes.filter((p) => p.stop > now).slice(0, PASSES_SHOWN);
  $('#passes tbody').innerHTML = rows.map((p) => {
    const live = p.start <= now;
    let when;
    if (live) {
      const cur = lookAt(p.sat.rec, observer, new Date(now));
      when = `<span class="live">● overhead</span> <span class="small muted">el ${Math.round(cur?.el ?? 0)}°, ends in ${fmtCountdown(p.stop - now)}</span>`;
    } else {
      when = `in <strong>${fmtCountdown(p.start - now)}</strong>`;
    }
    return `<tr class="${live ? 'now' : ''}">
      <td>${esc(p.sat.name)}${p.sat.caught ? '' : ' <span class="small muted">(not caught)</span>'}</td>
      <td>${when}</td>
      <td class="r">${fmtDay(p.start)} ${fmtTime(p.start)}</td>
      <td class="r">${Math.round(p.maxEl)}°</td>
      <td class="r">${Math.round((p.stop - p.start) / 60000)} min</td>
    </tr>`;
  }).join('') || `<tr><td colspan="5" class="muted">No passes above ${MIN_MAX_EL}° in the next ${HORIZON_H} h.</td></tr>`;
}

// Leaflet is loaded only when there is something to show.
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  return new Promise((res, rej) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css';
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js';
    js.onload = () => res(window.L);
    js.onerror = rej;
    document.head.appendChild(js);
  });
}

// Splits a track into segments where it crosses the antimeridian.
function splitTrack(points) {
  const segs = [[]];
  for (let i = 0; i < points.length; i++) {
    if (i && Math.abs(points[i][1] - points[i - 1][1]) > 180) segs.push([]);
    segs[segs.length - 1].push(points[i]);
  }
  return segs;
}

async function setupMap(sats, station, observer) {
  const L = await loadLeaflet();
  const map = L.map('map', { worldCopyJump: true, minZoom: 1 }).setView([station.lat, station.lon], 2);
  // Standard OSM tiles, darkened with a CSS filter (no API key needed).
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 8,
    className: 'dark-tiles',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  L.circleMarker([station.lat, station.lon], { radius: 6, color: '#04070f', weight: 2, fillColor: '#ffd489', fillOpacity: 1 })
    .addTo(map).bindTooltip('KRK_RUCZAJ_433', { direction: 'right', className: 'sat-label home' });

  const shown = sats.filter((s) => s.caught);
  const layers = shown.map((s) => ({
    s,
    marker: L.circleMarker([0, 0], { radius: 5, color: '#7df0ff', weight: 2, fillColor: '#35e0ff', fillOpacity: 0.9 })
      .addTo(map).bindTooltip(esc(s.name), { permanent: shown.length <= 8, direction: 'right', className: 'sat-label' })
      .bindPopup(() => {
        const p = lookAt(s.rec, observer, new Date());
        return p ? `<strong>${esc(s.name)}</strong><br>altitude ${Math.round(p.alt)} km<br>${Math.round(p.range)} km from the station, el ${Math.round(p.el)}°` : esc(s.name);
      }),
    track: L.layerGroup().addTo(map),
  }));

  const drawTracks = () => {
    const now = Date.now();
    for (const l of layers) {
      const pts = [];
      for (let m = 0; m <= TRACK_MIN; m += 1) {
        const p = lookAt(l.s.rec, observer, new Date(now + m * 60e3));
        if (p) pts.push([p.lat, p.lon]);
      }
      l.track.clearLayers();
      for (const seg of splitTrack(pts)) L.polyline(seg, { color: '#35e0ff', weight: 1.5, opacity: 0.55, dashArray: '3 5' }).addTo(l.track);
    }
  };
  const move = () => {
    const now = new Date();
    for (const l of layers) {
      const p = lookAt(l.s.rec, observer, now);
      if (p) l.marker.setLatLng([p.lat, p.lon]);
    }
  };
  drawTracks();
  move();
  setInterval(move, 2000);
  setInterval(drawTracks, 60e3);
  $('#map-note').textContent = shown.length
    ? `${shown.length} caught ${shown.length === 1 ? 'satellite' : 'satellites'}, live positions; dashed line: next ${TRACK_MIN} minutes.`
    : 'The map will show caught satellites after the first packet.';
}

async function main() {
  const { orbits, coll } = await siteData();
  if (!orbits?.sats?.length || !orbits.station) {
    const msg = orbits?.unmatched?.length
      ? `No orbits yet: NORAD IDs are missing for ${orbits.unmatched.join(', ')} (data/sat_map.json).`
      : 'Orbits will appear after the first run of the “orbits” GitHub Action.';
    $('#next-pass').className = 'nextpass empty';
    $('#next-pass').innerHTML = `<div class="who"><div class="sat">${esc(msg)}</div></div>`;
    $('#passes tbody').innerHTML = `<tr><td colspan="5" class="muted">${esc(msg)}</td></tr>`;
    $('#map-section').hidden = true;
    return;
  }
  const caught = new Set(coll.filter((s) => s.caught).map((s) => s.name));
  const station = orbits.station;
  const observer = { latitude: rad(station.lat), longitude: rad(station.lon), height: (station.alt ?? 220) / 1000 };
  const sats = [];
  for (const o of orbits.sats) {
    // constellation members only matter once caught, otherwise they would flood the passes
    if (o.member_of && !caught.has(o.name)) continue;
    try {
      sats.push({ name: o.name, rec: sat.twoline2satrec(o.tle1, o.tle2), caught: caught.has(o.name) });
    } catch { /* broken TLE */ }
  }

  let from = new Date();
  const compute = () => sats.flatMap((s) => findPasses(s, observer, from)).sort((a, b) => a.start - b.start);
  let passes = compute();
  const tick = () => {
    // recompute hourly; in between only the countdowns change
    if (Date.now() - from > 3600e3) {
      from = new Date();
      passes = compute();
    }
    renderNext(passes, observer);
    renderPasses(passes, observer);
  };
  tick();
  setInterval(tick, 1000);
  if (orbits.unmatched?.length) {
    $('#passes-note').textContent = `No orbit yet (missing NORAD ID): ${orbits.unmatched.join(', ')}.`;
  }
  setupMap(sats, station, observer).catch((e) => {
    $('#map-note').textContent = `Could not load the map (${e?.message ?? e}).`;
  });
}

main();
