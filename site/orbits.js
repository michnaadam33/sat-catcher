// Najbliższe przeloty i mapa na żywo, liczone w przeglądarce z TLE (data/orbits.json).
import * as sat from 'https://cdn.jsdelivr.net/npm/satellite.js@7.2.0/+esm';

const HORIZON_H = 24;      // jak daleko szukać przelotów
const MIN_MAX_EL = 10;     // pomijaj przeloty niższe niż 10° w kulminacji
const PASSES_SHOWN = 10;
const TRACK_MIN = 90;      // ślad naziemny na mapie (minuty naprzód)

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const deg = (r) => (r * 180) / Math.PI;
const rad = (d) => (d * Math.PI) / 180;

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

// Przeloty: krok 30 s, granice dokładniej (bisekcja do 1 s).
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
      if (maxEl >= MIN_MAX_EL) out.push({ sat: s, start, stop, maxEl, maxT });
      start = null;
    }
    prevEl = el;
  }
  return out;
}

function fmtCountdown(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m}:${String(r).padStart(2, '0')}`;
}
const fmtTime = (t) => new Date(t).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
const fmtDay = (t) => {
  const d = new Date(t), today = new Date();
  if (d.toDateString() === today.toDateString()) return 'dziś';
  const tm = new Date(today); tm.setDate(tm.getDate() + 1);
  return d.toDateString() === tm.toDateString() ? 'jutro' : d.toLocaleDateString('pl-PL', { weekday: 'short' });
};

function renderPasses(passes, observer) {
  const now = Date.now();
  const rows = passes.filter((p) => p.stop > now).slice(0, PASSES_SHOWN);
  $('#passes tbody').innerHTML = rows.map((p) => {
    const live = p.start <= now;
    let when;
    if (live) {
      const cur = lookAt(p.sat.rec, observer, new Date(now));
      when = `<span class="live">● nad horyzontem</span> <span class="small muted">el ${Math.round(cur?.el ?? 0)}°, koniec za ${fmtCountdown(p.stop - now)}</span>`;
    } else {
      when = `za <strong>${fmtCountdown(p.start - now)}</strong>`;
    }
    return `<tr class="${live ? 'now' : ''}">
      <td>${esc(p.sat.name)}${p.sat.caught ? '' : ' <span class="small muted">(niezłapany)</span>'}</td>
      <td>${when}</td>
      <td class="r">${fmtDay(p.start)} ${fmtTime(p.start)}</td>
      <td class="r">${Math.round(p.maxEl)}°</td>
      <td class="r">${Math.round((p.stop - p.start) / 60000)} min</td>
    </tr>`;
  }).join('') || `<tr><td colspan="5" class="muted">Brak przelotów powyżej ${MIN_MAX_EL}° w ciągu ${HORIZON_H} h.</td></tr>`;
}

// Leaflet ładowany tylko, gdy są dane do mapy.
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

// Dzieli linię na odcinki przy przejściu przez antypołudnik.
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
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 7,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  L.circleMarker([station.lat, station.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#c62828', fillOpacity: 1 })
    .addTo(map).bindTooltip('KRK_RUCZAJ_433');

  const shown = sats.filter((s) => s.caught);
  const layers = shown.map((s) => ({
    s,
    marker: L.circleMarker([0, 0], { radius: 6, color: '#fff', weight: 2, fillColor: '#257de0', fillOpacity: 1 })
      .addTo(map).bindTooltip(esc(s.name), { permanent: shown.length <= 8, direction: 'right', className: 'sat-label' })
      .bindPopup(() => {
        const p = lookAt(s.rec, observer, new Date());
        return p ? `<strong>${esc(s.name)}</strong><br>wysokość ${Math.round(p.alt)} km<br>od stacji ${Math.round(p.range)} km, el ${Math.round(p.el)}°` : esc(s.name);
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
      for (const seg of splitTrack(pts)) L.polyline(seg, { color: '#257de0', weight: 2, opacity: 0.5, dashArray: '4 4' }).addTo(l.track);
    }
  };
  const move = () => {
    const now = new Date();
    for (const l of layers) {
      const p = lookAt(l.s.rec, observer, now);
      if (!p) continue;
      l.marker.setLatLng([p.lat, p.lon]);
    }
  };
  drawTracks();
  move();
  setInterval(move, 2000);
  setInterval(drawTracks, 60e3);
  $('#map-note').textContent = shown.length
    ? `${shown.length} złapanych satelitów, pozycje na żywo; linia przerywana: najbliższe ${TRACK_MIN} min.`
    : 'Mapa pokaże złapane satelity po pierwszym odbiorze.';
}

async function main() {
  const { orbits, coll } = await siteData();
  const section = $('#orbits-section');
  if (!orbits?.sats?.length || !orbits.station) {
    $('#passes tbody').innerHTML = '<tr><td colspan="5" class="muted">Orbity pojawią się po pierwszym uruchomieniu GitHub Action „orbits”.</td></tr>';
    $('#map').remove();
    return;
  }
  const caught = new Set(coll.filter((s) => s.caught).map((s) => s.name));
  const station = orbits.station;
  const observer = { latitude: rad(station.lat), longitude: rad(station.lon), height: (station.alt ?? 220) / 1000 };
  const sats = [];
  for (const o of orbits.sats) {
    try {
      sats.push({ name: o.name, rec: sat.twoline2satrec(o.tle1, o.tle2), caught: caught.has(o.name) });
    } catch { /* uszkodzone TLE */ }
  }

  let from = new Date();
  const compute = () => sats.flatMap((s) => findPasses(s, observer, from)).sort((a, b) => a.start - b.start);
  let passes = compute();
  renderPasses(passes, observer);
  setInterval(() => {
    // co godzinę przelicz od nowa, w międzyczasie tylko odliczanie
    if (Date.now() - from > 3600e3) {
      from = new Date();
      passes = compute();
    }
    renderPasses(passes, observer);
  }, 1000);
  if (orbits.unmatched?.length) {
    $('#passes-note').textContent = `Bez orbity (brak numeru NORAD): ${orbits.unmatched.join(', ')}.`;
  }
  section.dataset.ready = '1';
  setupMap(sats, station, observer).catch((e) => {
    $('#map-note').textContent = `Nie udało się wczytać mapy (${e?.message ?? e}).`;
  });
}

main();
