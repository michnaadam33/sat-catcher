'use strict';
// Strona stacji TinyGS KRK_RUCZAJ_433. Bez frameworków.
// Dane: data/stats.json (Wemos D1 mini), data/sat_meta.json, data/supported.json (opcjonalnie),
// data/orbits.json (GitHub Action, opcjonalnie).

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
// Lokalnie (serwer w katalogu repo, /site/) dane są piętro wyżej; na GitHub Pages obok.
const DATA = location.pathname.includes('/site/') ? '../data/' : 'data/';
const OFFLINE_AFTER_H = 4;
const RARE_MAX = 2;
const NEW_DAYS = 7;

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nf = new Intl.NumberFormat('pl-PL');
const fmtNum = (v, d = 1) => (v == null ? '–' : Number(v).toLocaleString('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d }));
const fmtDateTime = (iso) => new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtDate = (iso) => new Date(iso).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' });

function ago(iso) {
  if (!iso) return '–';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 90) return 'przed chwilą';
  if (s < 3600) return `${Math.round(s / 60)} min temu`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h temu`;
  return `${Math.round(s / 86400)} dni temu`;
}
const timeTag = (iso) => (iso ? `<time datetime="${esc(iso)}" title="${esc(new Date(iso).toLocaleString('pl-PL'))}">${ago(iso)}</time>` : '–');

async function getJson(name, optional = false) {
  try {
    const r = await fetch(DATA + name, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    if (optional) return null;
    throw e;
  }
}

// ------------------------------------------------------------- konstelacje

const MODE_SUFFIX = /[\s_-]+(FSK|GFSK|GMSK|LoRa|BPSK|AFSK)$/i;

// Tianqi-16 → Tianqi, FossaSat-2E19 → FossaSat, CSTP-2.11 → CSTP, ET-001A → ET-001,
// SNIPE B → SNIPE, Norby-2 FSK → Norby; wyjątki w sat_meta.json.
function constellationOf(name, meta) {
  const own = meta[name]?.constellation;
  if (own) return own;
  const n = name.replace(MODE_SUFFIX, '').trim();
  let c;
  const shortCode = n.match(/^([A-Z]{1,3}-\d+)[A-Z]?$/); // krótki kod z numerem: ET-001A
  if (shortCode) c = shortCode[1];
  else c = n.replace(/[\s_-]+[A-Z]$/, '').replace(/[\s_-]*\d[\w.-]*$/, '').trim() || n;
  return meta._aliases?.[c] ?? c;
}

function powerOf(name, constellation, meta) {
  return meta[name]?.power_dbm ?? meta._constellations?.[constellation]?.power_dbm ?? null;
}

// Łączy stats.listened, stats.satellites i supported.json w jedną listę.
function buildCollection(stats, meta, supported) {
  const byName = new Map();
  const get = (name) => {
    if (!byName.has(name)) byName.set(name, { name, count: 0, sessions: 0 });
    return byName.get(name);
  };
  for (const l of stats.listened ?? []) Object.assign(get(l.name), { sessions: l.sessions, lastListen: l.last, freq: l.freq, mode: l.mode });
  for (const s of stats.satellites ?? []) {
    const o = get(s.name);
    Object.assign(o, s, { freq: s.freq ?? o.freq, mode: s.mode || o.mode });
  }
  const supportedNames = Array.isArray(supported) ? supported : supported?.satellites ?? [];
  for (const n of supportedNames) get(typeof n === 'string' ? n : n.name);

  const weekAgo = Date.now() - NEW_DAYS * 86400e3;
  for (const o of byName.values()) {
    o.constellation = constellationOf(o.name, meta);
    o.power = powerOf(o.name, o.constellation, meta);
    o.caught = o.count > 0;
    o.rare = o.caught && o.count <= RARE_MAX;
    o.fresh = o.caught && o.first && new Date(o.first) >= weekAgo;
  }
  return [...byName.values()];
}

// ------------------------------------------------------------- render

function renderHeader(stats, orbits) {
  const st = stats.station ?? {};
  $('#station-name').textContent = st.name ?? 'KRK_RUCZAJ_433';
  const hrs = st.updated ? (Date.now() - new Date(st.updated)) / 3600e3 : Infinity;
  const online = hrs <= OFFLINE_AFTER_H;
  const el = $('#status');
  el.className = 'status ' + (online ? 'online' : 'offline');
  el.textContent = online ? '● online' : '○ offline';
  el.title = online ? 'Dane z ostatnich 4 godzin' : 'Brak nowych danych od ponad 4 godzin';
  $('#noise').textContent = st.noise_floor != null ? `noise floor ${fmtNum(st.noise_floor)} dBm` : '';
  $('#updated').innerHTML = st.updated ? `· aktualizacja ${timeTag(st.updated)}` : '';
  const pos = orbits?.station;
  if (pos?.lat != null) $('#station-pos').textContent = ` · ${pos.lat.toFixed(2)}° N, ${pos.lon.toFixed(2)}° E`;
}

function renderCounters(stats, coll) {
  const t = stats.totals ?? {};
  $('#c-packets').textContent = nf.format(t.packets ?? 0);
  $('#c-sats').textContent = nf.format(coll.filter((s) => s.caught).length);
  const since = t.since ? new Date(t.since) : null;
  $('#c-days').textContent = since ? nf.format(Math.max(1, Math.ceil((Date.now() - since) / 86400e3))) : '–';
  if (since) $('#c-days').title = `od ${fmtDate(t.since)}`;
}

function setBar(el, frac) {
  el.querySelector('span').style.width = `${(frac * 100).toFixed(1)}%`;
}

function renderProgress(coll, supported) {
  const total = coll.length;
  const caught = coll.filter((s) => s.caught).length;
  const pct = total ? Math.round((caught / total) * 100) : 0;
  $('#progress-text').innerHTML = `Złapane <strong>${caught} z ${total}</strong> satelitów (<strong>${pct}%</strong>)`;
  const bar = $('#progress-bar');
  bar.setAttribute('aria-valuenow', pct);
  setBar(bar, total ? caught / total : 0);
  if (supported) $('#supported-note').textContent = ' oraz satelity z listy wspieranych przez TinyGS (supported.json)';
}

function tileHtml(s) {
  const badges = (s.rare ? '<span title="Rzadki: 1–2 pakiety">🏆</span>' : '') + (s.fresh ? '<span title="Pierwszy odbiór w ostatnich 7 dniach">🆕</span>' : '');
  const freq = s.freq ? `${fmtNum(s.freq, 3)} MHz${s.mode ? ' · ' + esc(s.mode) : ''}` : s.mode ? esc(s.mode) : '–';
  const rows = [['Częst.', freq]];
  if (s.power != null) rows.push(['Moc', `${esc(s.power)} dBm`]);
  if (s.caught) {
    rows.push(['RSSI', s.best_rssi != null ? `${fmtNum(s.best_rssi)} dBm` : '–']);
    rows.push(['SNR', s.best_snr != null ? `${fmtNum(s.best_snr)} dB` : '–']);
    rows.push(['Ostatni', timeTag(s.last)]);
  } else {
    rows.push(['Nasłuch', s.sessions ? `${s.sessions} ${plural(s.sessions, 'sesja', 'sesje', 'sesji')}` : 'jeszcze nie']);
  }
  const big = s.caught
    ? `<div class="big">${nf.format(s.count)} <small>${plural(s.count, 'pakiet', 'pakiety', 'pakietów')}</small></div>`
    : `<div class="big muted">– <small>niezłapany</small></div>`;
  return `<article class="tile ${s.caught ? 'caught' : 'missing'}">
    <div class="name">${esc(s.name)}</div><div class="badges">${badges}</div>
    ${big}
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
  </article>`;
}

function plural(n, one, few, many) {
  if (n === 1) return one;
  const d = n % 10, h = n % 100;
  return d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

function renderGroups(coll) {
  const groups = new Map();
  for (const s of coll) {
    if (!groups.has(s.constellation)) groups.set(s.constellation, []);
    groups.get(s.constellation).push(s);
  }
  // konstelacje z największą liczbą złapanych pierwsze; w środku złapane wg pakietów
  const ordered = [...groups.entries()].map(([name, sats]) => ({
    name, sats, caught: sats.filter((s) => s.caught).length,
    packets: sats.reduce((a, s) => a + s.count, 0),
  })).sort((a, b) => b.caught - a.caught || b.packets - a.packets || a.name.localeCompare(b.name));
  $('#groups').innerHTML = ordered.map((g) => {
    g.sats.sort((a, b) => b.caught - a.caught || b.count - a.count || b.sessions - a.sessions || a.name.localeCompare(b.name, 'pl', { numeric: true }));
    const frac = g.caught / g.sats.length;
    return `<div class="constellation" style="--n:${Math.min(g.sats.length, 4)}">
      <div class="const-head"><h3>${esc(g.name)}</h3><span class="frac">${g.caught}/${g.sats.length}</span></div>
      <div class="bar"><span style="width:${(frac * 100).toFixed(1)}%"></span></div>
      <div class="tiles">${g.sats.map(tileHtml).join('')}</div>
    </div>`;
  }).join('') || '<p class="muted">Brak danych.</p>';
}

// Płaska lista: domyślnie od najrzadszych; niezłapane zawsze na końcu.
const flatSort = { key: 'count', dir: 1 };
function renderFlat(coll) {
  const { key, dir } = flatSort;
  const val = (s) => (key === 'last' ? (s.last ? Date.parse(s.last) : null) : s[key]);
  const rows = [...coll].sort((a, b) => {
    if (a.caught !== b.caught) return a.caught ? -1 : 1;
    const va = val(a), vb = val(b);
    if (va == null && vb == null) return a.name.localeCompare(b.name);
    if (va == null) return 1;
    if (vb == null) return -1;
    const c = typeof va === 'string' ? va.localeCompare(vb, 'pl', { numeric: true }) : va - vb;
    return c * dir || a.name.localeCompare(b.name);
  });
  $('#flat-table tbody').innerHTML = rows.map((s) => `<tr class="${s.caught ? '' : 'missing'}">
    <td>${esc(s.name)} ${s.rare ? '🏆' : ''}${s.fresh ? '🆕' : ''}</td>
    <td>${esc(s.constellation)}</td>
    <td class="r">${s.caught ? nf.format(s.count) : `– <span class="small">(${s.sessions} nasł.)</span>`}</td>
    <td class="r">${s.freq ? fmtNum(s.freq, 3) : '–'}</td>
    <td class="r">${s.caught ? fmtNum(s.best_rssi) : '–'}</td>
    <td class="r">${s.caught ? fmtNum(s.best_snr) : '–'}</td>
    <td class="r">${s.caught ? timeTag(s.last) : '–'}</td>
  </tr>`).join('');
  for (const th of $('#flat-table').querySelectorAll('th')) {
    th.setAttribute('aria-sort', th.dataset.key === key ? (dir > 0 ? 'ascending' : 'descending') : 'none');
  }
}

function setupCollectionUi(coll) {
  for (const th of $('#flat-table').querySelectorAll('th')) {
    th.tabIndex = 0;
    const go = () => {
      const k = th.dataset.key;
      flatSort.dir = flatSort.key === k ? -flatSort.dir : 1;
      flatSort.key = k;
      renderFlat(coll);
    };
    th.addEventListener('click', go);
    th.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go()));
  }
  const show = (view) => {
    for (const b of document.querySelectorAll('.toggle button')) b.setAttribute('aria-pressed', b.dataset.view === view);
    $('#groups').hidden = view !== 'groups';
    $('#flat').hidden = view !== 'list';
    try { localStorage.setItem('view', view); } catch {}
  };
  for (const b of document.querySelectorAll('.toggle button')) b.addEventListener('click', () => show(b.dataset.view));
  let saved = null;
  try { saved = localStorage.getItem('view'); } catch {}
  show(saved === 'list' ? 'list' : 'groups');
}

const RECENT_SHOWN = 10;
function distCell(orbits, r) {
  const d = orbits?.distances?.[`${r.t}|${r.sat}`];
  return d ? `<span title="elewacja ${fmtNum(d.el)}°">${nf.format(Math.round(d.km))}</span>` : '–';
}

function renderRecent(stats, orbits, all = false) {
  const rows = (stats.recent ?? []).slice(0, all ? undefined : RECENT_SHOWN);
  const more = $('#recent-more');
  const total = stats.recent?.length ?? 0;
  more.hidden = all || total <= RECENT_SHOWN;
  more.textContent = `Pokaż wszystkie (${total})`;
  more.onclick = () => renderRecent(stats, orbits, true);
  $('#recent tbody').innerHTML = rows.map((r) => `<tr>
    <td title="${esc(new Date(r.t).toLocaleString('pl-PL'))}">${fmtDateTime(r.t)}</td>
    <td>${esc(r.sat)}</td>
    <td class="r">${fmtNum(r.rssi)}</td>
    <td class="r">${fmtNum(r.snr)}</td>
    <td class="r">${r.len}</td>
    <td class="r">${distCell(orbits, r)}</td>
  </tr>`).join('') || '<tr><td colspan="6" class="muted">Jeszcze nie odebrano żadnego pakietu.</td></tr>';
}

// ------------------------------------------------------------- wykres dzienny

function localYmd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function renderDaily(stats) {
  const daily = stats.daily ?? {};
  const days = [];
  const end = stats.station?.updated ? new Date(stats.station.updated) : new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(d.getDate() - i);
    const k = localYmd(d);
    days.push({ k, d, v: daily[k] ?? 0 });
  }
  const W = 720, H = 220, L = 34, R = 8, T = 10, B = 26;
  const max = Math.max(1, ...days.map((d) => d.v));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const bw = (W - L - R) / days.length;
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Liczba pakietów dziennie w ostatnich 30 dniach">`;
  for (let v = 0; v <= top; v += step) {
    svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text class="axis-label" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  days.forEach((d, i) => {
    const x = L + i * bw;
    const label = d.d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' });
    if (d.v > 0) {
      const h = y(0) - y(d.v);
      const w = Math.max(2, bw - 2);
      const r = Math.min(4, w / 2, h);
      // zaokrąglony tylko koniec z danymi, podstawa płaska
      svg += `<path class="bar-mark" data-i="${i}" d="M${x + 1},${y(0)} v${-(h - r)} q0,${-r} ${r},${-r} h${w - 2 * r} q${r},0 ${r},${r} v${h - r} z"/>`;
    }
    svg += `<rect class="hit" data-i="${i}" x="${x}" y="${T}" width="${bw}" height="${H - T - B}"><title>${label}: ${d.v}</title></rect>`;
    if (i % 7 === 2 || i === 29) svg += `<text class="axis-label" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${label}</text>`;
  });
  svg += '</svg>';
  const box = $('#daily-chart');
  box.innerHTML = svg;

  const tip = $('#tooltip');
  const clear = () => box.querySelectorAll('.bar-mark.hover').forEach((m) => m.classList.remove('hover'));
  box.addEventListener('pointermove', (e) => {
    const i = e.target.dataset?.i;
    clear();
    if (i == null) { tip.hidden = true; return; }
    const d = days[i];
    box.querySelector(`.bar-mark[data-i="${i}"]`)?.classList.add('hover');
    tip.innerHTML = `${d.d.toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'long' })}: <strong>${d.v}</strong> ${plural(d.v, 'pakiet', 'pakiety', 'pakietów')}`;
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.min(window.innerWidth - tw - 8, Math.max(8, e.clientX - tw / 2))}px`;
    tip.style.top = `${e.clientY - 40}px`;
  });
  box.addEventListener('pointerleave', () => { tip.hidden = true; clear(); });
  // natywne <title> zostaje dla czytników ekranu; ukryj je wizualnie przy myszce
  box.querySelectorAll('rect.hit title').forEach((t) => t.parentNode.setAttribute('aria-label', t.textContent));
  box.querySelectorAll('rect.hit title').forEach((t) => t.remove());
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

// ------------------------------------------------------------- rekordy

function renderRecords(stats, coll, orbits) {
  const caught = coll.filter((s) => s.caught);
  const cards = [];

  const withSnr = caught.filter((s) => s.min_snr != null);
  if (withSnr.length) {
    const w = withSnr.reduce((a, b) => (b.min_snr < a.min_snr ? b : a));
    cards.push(['Najsłabszy zdekodowany sygnał', `${fmtNum(w.min_snr)} dB`, `SNR · ${esc(w.name)}`]);
  }
  if (caught.length) {
    const min = Math.min(...caught.map((s) => s.count));
    const rarest = caught.filter((s) => s.count === min);
    cards.push(['Najrzadszy satelita', esc(rarest[0].name) + (rarest.length > 1 ? ` <span class="small muted">+${rarest.length - 1}</span>` : ''),
      `${min} ${plural(min, 'pakiet', 'pakiety', 'pakietów')}${rarest.length > 1 ? ' · ' + rarest.slice(1, 4).map((s) => esc(s.name)).join(', ') : ''}`]);
  }
  const daily = Object.entries(stats.daily ?? {});
  if (daily.length) {
    const [k, v] = daily.reduce((a, b) => (b[1] > a[1] ? b : a));
    cards.push(['Najlepszy dzień (30 dni)', `${v} ${plural(v, 'pakiet', 'pakiety', 'pakietów')}`, fmtDate(k + 'T12:00:00')]);
  }
  const rec = orbits?.record_distance;
  cards.push(['Rekord odległości', rec ? `${nf.format(Math.round(rec.km))} km` : '–',
    rec ? `${esc(rec.sat)} · ${fmtDateTime(rec.t)}` : 'policzy go GitHub Action z orbit']);

  $('#records').innerHTML = cards.map(([l, v, s]) => `<div class="record"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub muted">${s}</div></div>`).join('');
}

// ------------------------------------------------------------- start

async function main() {
  if (DEMO) $('#demo-banner').hidden = false;
  let stats;
  try {
    stats = await getJson(DEMO ? 'sample/stats.json' : 'stats.json');
  } catch (e) {
    $('#progress-text').textContent = `Nie udało się wczytać danych (${e.message}).`;
    return;
  }
  const [meta, supported, orbits] = await Promise.all([
    getJson('sat_meta.json', true), getJson('supported.json', true), getJson(DEMO ? 'sample/orbits.json' : 'orbits.json', true),
  ]);
  const coll = buildCollection(stats, meta ?? {}, supported);

  renderHeader(stats, orbits);
  renderCounters(stats, coll);
  renderProgress(coll, supported);
  renderGroups(coll);
  renderFlat(coll);
  setupCollectionUi(coll);
  renderRecent(stats, orbits);
  renderDaily(stats);
  renderRecords(stats, coll, orbits);
  window.__site = { stats, coll, orbits }; // dla orbits.js (przeloty, mapa)
  window.dispatchEvent(new Event('site-ready'));
}

main();
