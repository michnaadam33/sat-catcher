'use strict';
// KRK_RUCZAJ_433 TinyGS station page. No frameworks.
// Data: data/stats.json (Wemos D1 mini), data/sat_meta.json, data/supported.json (optional),
// data/orbits.json (GitHub Action, optional).

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
// Local preview serves the repo root (/site/), so data is one level up; on GitHub Pages it is alongside.
const DATA = location.pathname.includes('/site/') ? '../data/' : 'data/';
const OFFLINE_AFTER_H = 4;
const RARE_MAX = 2;
const NEW_DAYS = 7;
const LOCALE = 'en-GB';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nf = new Intl.NumberFormat(LOCALE);
const fmtNum = (v, d = 1) => (v == null ? '–' : Number(v).toLocaleString(LOCALE, { minimumFractionDigits: d, maximumFractionDigits: d }));
const fmtDateTime = (iso) => new Date(iso).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtDate = (iso) => new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
const plural = (n, one, many) => (n === 1 ? one : many);

function ago(iso) {
  if (!iso) return '–';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
const timeTag = (iso) => (iso ? `<time datetime="${esc(iso)}" title="${esc(new Date(iso).toLocaleString(LOCALE))}">${ago(iso)}</time>` : '–');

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

// ------------------------------------------------------------- constellations

const MODE_SUFFIX = /[\s_-]+(FSK|GFSK|GMSK|LoRa|BPSK|AFSK)$/i;

// Tianqi-16 → Tianqi, FossaSat-2E19 → FossaSat, CSTP-2.11 → CSTP, ET-001A → ET-001,
// SNIPE B → SNIPE, Norby-2 FSK → Norby; manual overrides in sat_meta.json.
function constellationOf(name, meta) {
  const own = meta[name]?.constellation;
  if (own) return own;
  if (/^surv/i.test(name)) return 'Surveillance'; // TinyGS listening modes, e.g. Surv_CSTP_261114_A
  if (/^unknown$/i.test(name)) return 'Unknown';
  const n = name.replace(MODE_SUFFIX, '').trim();
  let c;
  const shortCode = n.match(/^([A-Z]{1,3}-\d+)[A-Z]?$/); // short code with a number: ET-001A
  if (shortCode) c = shortCode[1];
  else c = n.replace(/[\s_-]+[A-Z]$/, '').replace(/[\s_-]*\d[\w.-]*$/, '').trim() || n;
  return meta._aliases?.[c] ?? c;
}

function powerOf(name, constellation, meta) {
  return meta[name]?.power_dbm ?? meta._constellations?.[constellation]?.power_dbm ?? null;
}

// Merges stats.listened, stats.satellites and supported.json into one list.
// A generic constellation name (e.g. "Tianqi") is split into its members using the
// per-member packet attribution from orbits.json.
function buildCollection(stats, meta, supported, orbits) {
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

  for (const [group, members] of Object.entries(orbits?.groups ?? {})) {
    const generic = byName.get(group);
    if (!generic) continue;
    let attributed = 0;
    for (const m of members) {
      const o = get(m);
      const inf = orbits.inferred?.[m];
      o.group = group;
      o.freq ??= generic.freq;
      o.mode ||= generic.mode;
      if (inf && !o.count) {
        Object.assign(o, { count: inf.count, first: inf.first, last: inf.last, best_rssi: inf.best_rssi,
          best_snr: inf.best_snr, min_snr: inf.min_snr, est: true });
        attributed += inf.count;
      }
    }
    byName.delete(group);
    // packets logged before attribution started (or with no member in view)
    const rest = Math.max(0, (generic.count ?? 0) - attributed);
    if (rest) {
      const name = `${group} (unidentified)`;
      byName.set(name, { ...generic, name, count: rest, group, unidentified: true });
    }
  }

  const weekAgo = Date.now() - NEW_DAYS * 86400e3;
  for (const o of byName.values()) {
    o.constellation = o.group ?? constellationOf(o.name, meta);
    o.power = powerOf(o.name, o.constellation, meta);
    o.caught = o.count > 0;
    o.rare = o.caught && !o.unidentified && o.count <= RARE_MAX;
    o.fresh = o.caught && !o.unidentified && o.first && new Date(o.first) >= weekAgo;
  }
  return [...byName.values()];
}

// ------------------------------------------------------------- header & counters

function chip(id, html) {
  const el = $(id);
  el.innerHTML = html;
  el.hidden = !html;
}

function renderHeader(stats, orbits) {
  const st = stats.station ?? {};
  $('#station-name').textContent = st.name ?? 'KRK_RUCZAJ_433';
  const hrs = st.updated ? (Date.now() - new Date(st.updated)) / 3600e3 : Infinity;
  const online = hrs <= OFFLINE_AFTER_H;
  const el = $('#status');
  el.className = 'chip ' + (online ? 'online' : 'offline');
  el.innerHTML = `<span class="dot"></span>${online ? 'Online' : 'Offline'}`;
  el.title = online ? 'Data from the last 4 hours' : 'No new data for more than 4 hours';
  const l = st.listening;
  chip('#listening', l?.sat && online ? `Listening to <b>${esc(l.sat)}</b>${l.freq ? ` · ${fmtNum(l.freq, 3)} MHz` : ''}` : '');
  chip('#noise', st.noise_floor != null ? `Noise floor <b>${fmtNum(st.noise_floor)}</b> dBm` : '');
  const pos = orbits?.station;
  chip('#station-pos', pos?.lat != null ? `${pos.lat.toFixed(2)}° N · ${pos.lon.toFixed(2)}° E` : '');
  chip('#updated', st.updated ? `Updated ${timeTag(st.updated)}` : '');
}

function renderCounters(stats, coll, orbits) {
  const t = stats.totals ?? {};
  $('#c-packets').textContent = nf.format(t.packets ?? 0);
  const real = coll.filter((s) => !s.unidentified);
  $('#c-sats').textContent = nf.format(real.filter((s) => s.caught).length);
  $('#c-listened').textContent = nf.format(real.length);
  const rec = orbits?.record_distance;
  $('#c-record').textContent = rec ? `${nf.format(Math.round(rec.km))} km` : '–';
  if (rec) $('#c-record').title = `${rec.sat}, ${new Date(rec.t).toLocaleString(LOCALE)}`;
  const since = t.since ? new Date(t.since) : null;
  $('#c-days').textContent = since ? nf.format(Math.max(1, Math.ceil((Date.now() - since) / 86400e3))) : '–';
  if (since) $('#c-days').title = `since ${fmtDate(t.since)}`;
}

// ------------------------------------------------------------- collection

function renderProgress(coll, supported) {
  const real = coll.filter((s) => !s.unidentified);
  const total = real.length;
  const caught = real.filter((s) => s.caught).length;
  const pct = total ? Math.round((caught / total) * 100) : 0;
  $('#progress-text').innerHTML = `Caught <strong>${caught} of ${total}</strong> satellites (<strong>${pct}%</strong>)`;
  const bar = $('#progress-bar');
  bar.setAttribute('aria-valuenow', pct);
  bar.querySelector('span').style.width = `${total ? (caught / total) * 100 : 0}%`;
  if (supported) $('#supported-note').textContent = ' plus the satellites from the TinyGS supported list (supported.json)';
}

function tileHtml(s) {
  const badges = (s.est ? '<span class="est" title="Estimated: packets logged as ' + esc(s.group) + ' are attributed to the member that was highest above the station at reception">≈</span>' : '')
    + (s.rare ? '<span title="Rare: 1–2 packets">🏆</span>' : '') + (s.fresh ? '<span title="First received in the last 7 days">🆕</span>' : '');
  const freq = s.freq ? `${fmtNum(s.freq, 3)} MHz${s.mode ? ' · ' + esc(s.mode) : ''}` : s.mode ? esc(s.mode) : '–';
  const rows = [['Freq', freq]];
  if (s.power != null) rows.push(['TX power', `${esc(s.power)} dBm`]);
  if (s.caught) {
    rows.push(['RSSI', s.best_rssi != null ? `${fmtNum(s.best_rssi)} dBm` : '–']);
    rows.push(['SNR', s.best_snr != null ? `${fmtNum(s.best_snr)} dB` : '–']);
    rows.push(['Last', timeTag(s.last)]);
  } else {
    rows.push(['Listened', s.group ? `with the ${esc(s.group)} constellation`
      : s.sessions ? `${s.sessions} ${plural(s.sessions, 'session', 'sessions')}` : 'not yet']);
  }
  const big = s.caught
    ? `<div class="big">${nf.format(s.count)} <small>${plural(s.count, 'packet', 'packets')}</small></div>`
    : `<div class="big">– <small>not caught yet</small></div>`;
  return `<article class="tile ${s.caught ? 'caught' : 'missing'}">
    <div class="name">${esc(s.name)}</div><div class="badges">${badges}</div>
    ${big}
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
  </article>`;
}

const COMPACT_MISSING = 6; // more uncaught members than this -> a compact list instead of tiles

function renderGroups(coll) {
  const groups = new Map();
  for (const s of coll) {
    if (!groups.has(s.constellation)) groups.set(s.constellation, []);
    groups.get(s.constellation).push(s);
  }
  // constellations with the most caught satellites first; inside, caught ones by packet count
  const ordered = [...groups.entries()].map(([name, sats]) => {
    const real = sats.filter((s) => !s.unidentified);
    return { name, sats, total: real.length, caught: real.filter((s) => s.caught).length,
      packets: sats.reduce((a, s) => a + s.count, 0) };
  }).sort((a, b) => b.caught - a.caught || b.packets - a.packets || a.name.localeCompare(b.name));
  $('#groups').innerHTML = ordered.map((g) => {
    g.sats.sort((a, b) => (a.unidentified ? 1 : 0) - (b.unidentified ? 1 : 0) || b.caught - a.caught || b.count - a.count
      || b.sessions - a.sessions || a.name.localeCompare(b.name, LOCALE, { numeric: true }));
    const missing = g.sats.filter((s) => !s.caught);
    const compact = missing.length > COMPACT_MISSING;
    const tiles = (compact ? g.sats.filter((s) => s.caught) : g.sats).map(tileHtml).join('');
    const rest = compact ? `<div class="missing-list"><span class="lbl">Not caught yet (${missing.length})</span>
        ${missing.map((s) => `<span class="pill" title="${s.freq ? fmtNum(s.freq, 3) + ' MHz' : ''}">${esc(s.name)}</span>`).join('')}</div>` : '';
    const frac = g.total ? g.caught / g.total : 0;
    const n = Math.min(Math.max(g.sats.length - (compact ? missing.length : 0), 1), 4);
    return `<div class="constellation" style="--n:${compact ? 4 : n}">
      <div class="const-head"><h3>${esc(g.name)}</h3><span class="frac">${g.caught}/${g.total}</span></div>
      <div class="bar"><span style="width:${(frac * 100).toFixed(1)}%"></span></div>
      <div class="tiles">${tiles}</div>${rest}
    </div>`;
  }).join('') || '<p class="muted">No data yet.</p>';
}

// Flat list: rarest first by default; satellites not caught yet always at the bottom.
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
    const c = typeof va === 'string' ? va.localeCompare(vb, LOCALE, { numeric: true }) : va - vb;
    return c * dir || a.name.localeCompare(b.name);
  });
  $('#flat-table tbody').innerHTML = rows.map((s) => `<tr class="${s.caught ? '' : 'missing'}">
    <td>${esc(s.name)} ${s.rare ? '🏆' : ''}${s.fresh ? '🆕' : ''}</td>
    <td>${esc(s.constellation)}</td>
    <td class="r">${s.caught ? nf.format(s.count) + (s.est ? ' ≈' : '') : `– <span class="small">(${s.group ? 'group' : s.sessions + ' listened'})</span>`}</td>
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

// ------------------------------------------------------------- catch log

const RECENT_SHOWN = 10;

function distCell(orbits, r) {
  const d = orbits?.distances?.[`${r.t}|${r.sat}`];
  return d?.km != null ? `<span title="elevation ${fmtNum(d.el)}°">${nf.format(Math.round(d.km))}</span>` : '–';
}

// "Tianqi" packets show the attributed member, e.g. "Tianqi-23 ≈".
function satCell(orbits, r) {
  const d = orbits?.distances?.[`${r.t}|${r.sat}`];
  return d?.est && d.sat ? `<span title="Logged as ${esc(r.sat)}; attributed by orbit (estimate)">${esc(d.sat)} <span class="est">≈</span></span>` : esc(r.sat);
}

function renderRecent(stats, orbits, all = false) {
  const rows = (stats.recent ?? []).slice(0, all ? undefined : RECENT_SHOWN);
  const more = $('#recent-more');
  const total = stats.recent?.length ?? 0;
  more.hidden = all || total <= RECENT_SHOWN;
  more.textContent = `Show all (${total})`;
  more.onclick = () => renderRecent(stats, orbits, true);
  $('#recent tbody').innerHTML = rows.map((r) => `<tr>
    <td title="${esc(new Date(r.t).toLocaleString(LOCALE))}">${fmtDateTime(r.t)}</td>
    <td>${satCell(orbits, r)}</td>
    <td class="r">${fmtNum(r.rssi)}</td>
    <td class="r">${fmtNum(r.snr)}</td>
    <td class="r">${r.len}</td>
    <td class="r">${distCell(orbits, r)}</td>
  </tr>`).join('') || '<tr><td colspan="6" class="muted">No packets received yet.</td></tr>';
}

// ------------------------------------------------------------- daily chart

function localYmd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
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
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Packets per day over the last 30 days">`;
  for (let v = 0; v <= top; v += step) {
    svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text class="axis-label" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  days.forEach((d, i) => {
    const x = L + i * bw;
    const label = d.d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
    if (d.v > 0) {
      const h = y(0) - y(d.v);
      const w = Math.max(2, bw - 2);
      const r = Math.min(4, w / 2, h);
      // only the data end is rounded, the base stays flat
      svg += `<path class="bar-mark" data-i="${i}" d="M${x + 1},${y(0)} v${-(h - r)} q0,${-r} ${r},${-r} h${w - 2 * r} q${r},0 ${r},${r} v${h - r} z"/>`;
    }
    svg += `<rect class="hit" data-i="${i}" x="${x}" y="${T}" width="${bw}" height="${H - T - B}" aria-label="${label}: ${d.v}"/>`;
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
    tip.innerHTML = `${d.d.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'long' })}: <strong>${d.v}</strong> ${plural(d.v, 'packet', 'packets')}`;
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.min(window.innerWidth - tw - 8, Math.max(8, e.clientX - tw / 2))}px`;
    tip.style.top = `${e.clientY - 40}px`;
  });
  box.addEventListener('pointerleave', () => { tip.hidden = true; clear(); });
}

// ------------------------------------------------------------- records

function renderRecords(stats, coll, orbits) {
  const caught = coll.filter((s) => s.caught);
  const cards = [];

  const withSnr = caught.filter((s) => s.min_snr != null);
  if (withSnr.length) {
    const w = withSnr.reduce((a, b) => (b.min_snr < a.min_snr ? b : a));
    cards.push(['Weakest decoded signal', `${fmtNum(w.min_snr)} dB`, `SNR · ${esc(w.name)}`]);
  }
  if (caught.length) {
    const min = Math.min(...caught.map((s) => s.count));
    const rarest = caught.filter((s) => s.count === min);
    cards.push(['Rarest satellite', esc(rarest[0].name) + (rarest.length > 1 ? ` <span class="small muted">+${rarest.length - 1}</span>` : ''),
      `${min} ${plural(min, 'packet', 'packets')}${rarest.length > 1 ? ' · ' + rarest.slice(1, 4).map((s) => esc(s.name)).join(', ') : ''}`]);
  }
  const daily = Object.entries(stats.daily ?? {});
  if (daily.length) {
    const [k, v] = daily.reduce((a, b) => (b[1] > a[1] ? b : a));
    cards.push(['Best day (30 days)', `${v} ${plural(v, 'packet', 'packets')}`, fmtDate(k + 'T12:00:00')]);
  }
  const rec = orbits?.record_distance;
  cards.push(['Distance record', rec ? `${nf.format(Math.round(rec.km))} km` : '–',
    rec ? `${esc(rec.sat)}${rec.est ? ' (≈ attributed)' : ''} · ${fmtDateTime(rec.t)} · elevation ${fmtNum(rec.el)}°` : 'computed from orbits after the first packet']);

  $('#records').innerHTML = cards.map(([l, v, s]) => `<div class="record"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub muted">${s}</div></div>`).join('');
}

// ------------------------------------------------------------- starfield background

function starfield() {
  const c = $('#stars');
  if (!c?.getContext) return;
  const ctx = c.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stars = [], w = 0, h = 0;
  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    w = c.clientWidth; h = c.clientHeight;
    c.width = w * dpr; c.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round((w * h) / 4200);
    stars = Array.from({ length: n }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      r: Math.random() < 0.06 ? 1.4 + Math.random() * 0.8 : 0.3 + Math.random() * 0.9,
      a: 0.35 + Math.random() * 0.65, sp: 0.4 + Math.random() * 1.6, ph: Math.random() * 6.28,
      tint: Math.random() < 0.15 ? '170,220,255' : Math.random() < 0.05 ? '255,220,170' : '255,255,255',
    }));
  };
  let shoot = null;
  const frame = (t) => {
    ctx.clearRect(0, 0, w, h);
    for (const s of stars) {
      const a = still ? s.a : s.a * (0.65 + 0.35 * Math.sin((t / 1000) * s.sp + s.ph));
      ctx.fillStyle = `rgba(${s.tint},${a})`;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.283); ctx.fill();
    }
    if (still) return;
    // an occasional shooting star
    if (!shoot && Math.random() < 0.0015) shoot = { x: Math.random() * w * 0.8, y: Math.random() * h * 0.4, life: 0 };
    if (shoot) {
      shoot.life += 1;
      const len = 90, x = shoot.x + shoot.life * 9, y = shoot.y + shoot.life * 3.5;
      const g = ctx.createLinearGradient(x - len, y - len * 0.39, x, y);
      g.addColorStop(0, 'rgba(125,240,255,0)');
      g.addColorStop(1, `rgba(220,250,255,${Math.max(0, 1 - shoot.life / 45)})`);
      ctx.strokeStyle = g; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(x - len, y - len * 0.39); ctx.lineTo(x, y); ctx.stroke();
      if (shoot.life > 45) shoot = null;
    }
    requestAnimationFrame(frame);
  };
  resize();
  addEventListener('resize', () => { resize(); if (still) frame(0); });
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------- start

async function main() {
  starfield();
  if (DEMO) $('#demo-banner').hidden = false;
  let stats;
  try {
    stats = await getJson(DEMO ? 'sample/stats.json' : 'stats.json');
  } catch (e) {
    $('#progress-text').textContent = `Could not load data (${e.message}).`;
    return;
  }
  const [meta, supported, orbits] = await Promise.all([
    getJson('sat_meta.json', true), getJson('supported.json', true), getJson(DEMO ? 'sample/orbits.json' : 'orbits.json', true),
  ]);
  const coll = buildCollection(stats, meta ?? {}, supported, orbits);

  renderHeader(stats, orbits);
  renderCounters(stats, coll, orbits);
  renderProgress(coll, supported);
  renderGroups(coll);
  renderFlat(coll);
  setupCollectionUi(coll);
  renderRecent(stats, orbits);
  renderDaily(stats);
  renderRecords(stats, coll, orbits);
  window.__site = { stats, coll, orbits }; // for orbits.js (passes, map)
  window.dispatchEvent(new Event('site-ready'));
}

main();
