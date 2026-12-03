// Hero status chips and the counters row.
import { realSatellites } from './collection.js';
import { $, LOCALE, esc, fmtDate, fmtKm, fmtNum, nf, timeTag } from './util.js';

// The D1 mini pushes at least every 2 h; no data for longer than this means the station is down.
const OFFLINE_AFTER_H = 4;

function chip(selector, html) {
  const el = $(selector);
  el.innerHTML = html;
  el.hidden = !html;
}

export function renderHeader(stats, orbits) {
  const st = stats.station ?? {};
  if (st.name) $('#station-name').textContent = st.name;

  const hoursSinceUpdate = st.updated ? (Date.now() - new Date(st.updated)) / 3600e3 : Infinity;
  const online = hoursSinceUpdate <= OFFLINE_AFTER_H;
  const status = $('#status');
  status.className = `chip ${online ? 'online' : 'offline'}`;
  status.innerHTML = `<span class="dot"></span>${online ? 'Online' : 'Offline'}`;
  status.title = online ? `Data from the last ${OFFLINE_AFTER_H} hours` : `No new data for more than ${OFFLINE_AFTER_H} hours`;

  const l = st.listening;
  chip('#listening', l?.sat && online ? `Listening to <b>${esc(l.sat)}</b>${l.freq ? ` · ${fmtNum(l.freq, 3)} MHz` : ''}` : '');
  chip('#noise', st.noise_floor != null ? `Noise floor <b>${fmtNum(st.noise_floor)}</b> dBm` : '');
  const pos = orbits?.station; // already rounded to ~1 km by the orbits script
  chip('#station-pos', pos?.lat != null ? `${pos.lat.toFixed(2)}° N · ${pos.lon.toFixed(2)}° E` : '');
  chip('#updated', st.updated ? `Updated ${timeTag(st.updated)}` : '');
}

export function renderCounters(stats, coll, orbits) {
  const totals = stats.totals ?? {};
  const real = realSatellites(coll);
  $('#c-packets').textContent = nf.format(totals.packets ?? 0);
  $('#c-sats').textContent = nf.format(real.filter((s) => s.caught).length);
  $('#c-listened').textContent = nf.format(real.length);

  const record = orbits?.record_distance;
  const recordEl = $('#c-record');
  recordEl.textContent = record ? fmtKm(record.km) : '–';
  if (record) recordEl.title = `${record.sat}, ${new Date(record.t).toLocaleString(LOCALE)}`;

  const daysEl = $('#c-days');
  if (totals.since) {
    const days = Math.max(1, Math.ceil((Date.now() - new Date(totals.since)) / 86400e3));
    daysEl.textContent = nf.format(days);
    daysEl.title = `since ${fmtDate(totals.since)}`;
  }
}
