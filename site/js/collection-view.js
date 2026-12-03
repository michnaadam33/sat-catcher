// "Satellite collection" section: progress, constellation tiles and the sortable flat list.
import { groupByConstellation, realSatellites } from './collection.js';
import { $, $$, LOCALE, esc, fmtNum, nf, plural, store, timeTag } from './util.js';

// A constellation with more uncaught members than this shows them as a compact list of pills.
const COMPACT_MISSING = 6;
const MAX_COLUMNS = 4;

const EST_BADGE = (group) =>
  `<span class="est" title="Estimated: packets logged as ${esc(group)} are attributed to the member that was highest above the station at reception">≈</span>`;

function renderProgress(coll, supported) {
  const real = realSatellites(coll);
  const caught = real.filter((s) => s.caught).length;
  const share = real.length ? caught / real.length : 0;
  const pct = Math.round(share * 100);
  $('#progress-text').innerHTML = `Caught <strong>${caught} of ${real.length}</strong> satellites (<strong>${pct}%</strong>)`;
  const bar = $('#progress-bar');
  bar.setAttribute('aria-valuenow', pct);
  bar.querySelector('span').style.width = `${share * 100}%`;
  if (supported) $('#supported-note').textContent = ' plus the satellites from the TinyGS supported list (supported.json)';
}

function tileHtml(s) {
  const badges = (s.est ? EST_BADGE(s.group) : '')
    + (s.rare ? '<span title="Rare: 1–2 packets">🏆</span>' : '')
    + (s.fresh ? '<span title="First received in the last 7 days">🆕</span>' : '');
  const freq = s.freq ? `${fmtNum(s.freq, 3)} MHz${s.mode ? ` · ${esc(s.mode)}` : ''}` : s.mode ? esc(s.mode) : '–';

  const rows = [['Freq', freq]];
  if (s.power != null) rows.push(['TX power', `${esc(s.power)} dBm`]);
  if (s.caught) {
    rows.push(['RSSI', s.best_rssi != null ? `${fmtNum(s.best_rssi)} dBm` : '–']);
    rows.push(['SNR', s.best_snr != null ? `${fmtNum(s.best_snr)} dB` : '–']);
    rows.push(['Last', timeTag(s.last)]);
  } else {
    const listened = s.group ? `with the ${esc(s.group)} constellation`
      : s.sessions ? `${s.sessions} ${plural(s.sessions, 'session', 'sessions')}` : 'not yet';
    rows.push(['Listened', listened]);
  }
  const big = s.caught
    ? `<div class="big">${nf.format(s.count)} <small>${plural(s.count, 'packet', 'packets')}</small></div>`
    : '<div class="big">– <small>not caught yet</small></div>';

  return `<article class="tile ${s.caught ? 'caught' : 'missing'}">
    <div class="name">${esc(s.name)}</div><div class="badges">${badges}</div>
    ${big}
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
  </article>`;
}

// Inside a constellation: caught first by packets; the unidentified remainder last.
const bySatelliteRank = (a, b) =>
  Number(Boolean(a.unidentified)) - Number(Boolean(b.unidentified))
  || b.caught - a.caught || b.count - a.count || b.sessions - a.sessions
  || a.name.localeCompare(b.name, LOCALE, { numeric: true });

function constellationHtml(g) {
  const sats = [...g.sats].sort(bySatelliteRank);
  const missing = sats.filter((s) => !s.caught);
  const compact = missing.length > COMPACT_MISSING;
  const tiles = compact ? sats.filter((s) => s.caught) : sats;
  const pills = compact
    ? `<div class="missing-list"><span class="lbl">Not caught yet (${missing.length})</span>
        ${missing.map((s) => `<span class="pill" title="${s.freq ? `${fmtNum(s.freq, 3)} MHz` : ''}">${esc(s.name)}</span>`).join('')}</div>`
    : '';
  const columns = compact ? MAX_COLUMNS : Math.min(Math.max(tiles.length, 1), MAX_COLUMNS);
  const share = g.total ? g.caught / g.total : 0;
  return `<div class="constellation" style="--n:${columns}">
    <div class="const-head"><h3>${esc(g.name)}</h3><span class="frac">${g.caught}/${g.total}</span></div>
    <div class="bar"><span style="width:${(share * 100).toFixed(1)}%"></span></div>
    <div class="tiles">${tiles.map(tileHtml).join('')}</div>${pills}
  </div>`;
}

function renderGroups(coll) {
  $('#groups').innerHTML = groupByConstellation(coll).map(constellationHtml).join('') || '<p class="muted">No data yet.</p>';
}

// Flat list: rarest first by default; satellites not caught yet always at the bottom.
const flatSort = { key: 'count', dir: 1 };

function compareBy(key, dir) {
  const value = (s) => (key === 'last' ? (s.last ? Date.parse(s.last) : null) : s[key]);
  return (a, b) => {
    if (a.caught !== b.caught) return a.caught ? -1 : 1;
    const va = value(a);
    const vb = value(b);
    if (va == null || vb == null) return (va == null) - (vb == null) || a.name.localeCompare(b.name);
    const c = typeof va === 'string' ? va.localeCompare(vb, LOCALE, { numeric: true }) : va - vb;
    return c * dir || a.name.localeCompare(b.name);
  };
}

function flatRowHtml(s) {
  const packetsCell = s.caught
    ? nf.format(s.count) + (s.est ? ' ≈' : '')
    : `– <span class="small">(${s.group ? 'group' : `${s.sessions} listened`})</span>`;
  const ifCaught = (v) => (s.caught ? v : '–');
  return `<tr class="${s.caught ? '' : 'missing'}">
    <td>${esc(s.name)} ${s.rare ? '🏆' : ''}${s.fresh ? '🆕' : ''}</td>
    <td>${esc(s.constellation)}</td>
    <td class="r">${packetsCell}</td>
    <td class="r">${s.freq ? fmtNum(s.freq, 3) : '–'}</td>
    <td class="r">${ifCaught(fmtNum(s.best_rssi))}</td>
    <td class="r">${ifCaught(fmtNum(s.best_snr))}</td>
    <td class="r">${ifCaught(timeTag(s.last))}</td>
  </tr>`;
}

function renderFlat(coll) {
  const { key, dir } = flatSort;
  $('#flat-table tbody').innerHTML = [...coll].sort(compareBy(key, dir)).map(flatRowHtml).join('');
  for (const th of $$('#flat-table th')) {
    th.setAttribute('aria-sort', th.dataset.key === key ? (dir > 0 ? 'ascending' : 'descending') : 'none');
  }
}

function setupSorting(coll) {
  for (const th of $$('#flat-table th')) {
    th.tabIndex = 0;
    const sort = () => {
      const k = th.dataset.key;
      flatSort.dir = flatSort.key === k ? -flatSort.dir : 1;
      flatSort.key = k;
      renderFlat(coll);
    };
    th.addEventListener('click', sort);
    th.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        sort();
      }
    });
  }
}

function setupViewToggle() {
  const buttons = $$('.toggle button');
  const show = (view) => {
    for (const b of buttons) b.setAttribute('aria-pressed', b.dataset.view === view);
    $('#groups').hidden = view !== 'groups';
    $('#flat').hidden = view !== 'list';
    store.set('view', view);
  };
  for (const b of buttons) b.addEventListener('click', () => show(b.dataset.view));
  show(store.get('view') === 'list' ? 'list' : 'groups');
}

export function renderCollection(coll, supported) {
  renderProgress(coll, supported);
  renderGroups(coll);
  renderFlat(coll);
  setupSorting(coll);
  setupViewToggle();
}
