// Catch log, packets-per-day chart and records.
import { $, LOCALE, esc, fmtDate, fmtDateTime, fmtKm, fmtNum, localYmd, nf, plural } from './util.js';

const RECENT_SHOWN = 10;
const CHART_DAYS = 30;

// ------------------------------------------------------------- catch log

const distanceOf = (orbits, packet) => orbits?.distances?.[`${packet.t}|${packet.sat}`];

function distCell(d) {
  return d?.km != null ? `<span title="elevation ${fmtNum(d.el)}°">${nf.format(Math.round(d.km))}</span>` : '–';
}

// A generic "Tianqi" packet shows the member it was attributed to, e.g. "Tianqi-23 ≈".
function satCell(d, packet) {
  return d?.est && d.sat
    ? `<span title="Logged as ${esc(packet.sat)}; attributed by orbit (estimate)">${esc(d.sat)} <span class="est">≈</span></span>`
    : esc(packet.sat);
}

export function renderRecent(stats, orbits, showAll = false) {
  const all = stats.recent ?? [];
  const rows = showAll ? all : all.slice(0, RECENT_SHOWN);
  const more = $('#recent-more');
  more.hidden = showAll || all.length <= RECENT_SHOWN;
  more.textContent = `Show all (${all.length})`;
  more.onclick = () => renderRecent(stats, orbits, true);

  $('#recent tbody').innerHTML = rows.map((p) => {
    const d = distanceOf(orbits, p);
    return `<tr>
      <td title="${esc(new Date(p.t).toLocaleString(LOCALE))}">${fmtDateTime(p.t)}</td>
      <td>${satCell(d, p)}</td>
      <td class="r">${fmtNum(p.rssi)}</td>
      <td class="r">${fmtNum(p.snr)}</td>
      <td class="r">${p.len}</td>
      <td class="r">${distCell(d)}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" class="muted">No packets received yet.</td></tr>';
}

// ------------------------------------------------------------- daily chart

/** Round axis step: 1, 2, 5, 10, 20, 50, ... */
function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw);
}

function lastDays(stats) {
  const end = stats.station?.updated ? new Date(stats.station.updated) : new Date();
  return Array.from({ length: CHART_DAYS }, (_, i) => {
    const d = new Date(end);
    d.setDate(d.getDate() - (CHART_DAYS - 1 - i));
    return { date: d, value: stats.daily?.[localYmd(d)] ?? 0 };
  });
}

// A bar with only its data end rounded; the base stays flat on the axis.
function barPath(x, y0, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y0} v${-(h - r)} q0,${-r} ${r},${-r} h${w - 2 * r} q${r},0 ${r},${r} v${h - r} z`;
}

export function renderDaily(stats) {
  const days = lastDays(stats);
  const W = 720, H = 220, LEFT = 34, RIGHT = 8, TOP = 10, BOTTOM = 26;
  const max = Math.max(1, ...days.map((d) => d.value));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const y = (v) => TOP + (H - TOP - BOTTOM) * (1 - v / top);
  const slot = (W - LEFT - RIGHT) / days.length;
  const dayLabel = (d) => d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });

  const parts = [`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Packets per day over the last ${CHART_DAYS} days">`];
  for (let v = 0; v <= top; v += step) {
    parts.push(`<line class="grid" x1="${LEFT}" x2="${W - RIGHT}" y1="${y(v)}" y2="${y(v)}"/>`,
      `<text class="axis-label" x="${LEFT - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`);
  }
  days.forEach((d, i) => {
    const x = LEFT + i * slot;
    if (d.value > 0) {
      parts.push(`<path class="bar-mark" data-i="${i}" d="${barPath(x + 1, y(0), Math.max(2, slot - 2), y(0) - y(d.value))}"/>`);
    }
    // the hit area covers the full column, so even tiny bars are easy to hover
    parts.push(`<rect class="hit" data-i="${i}" x="${x}" y="${TOP}" width="${slot}" height="${H - TOP - BOTTOM}" aria-label="${dayLabel(d.date)}: ${d.value}"/>`);
    if (i % 7 === 2 || i === days.length - 1) {
      parts.push(`<text class="axis-label" x="${x + slot / 2}" y="${H - 8}" text-anchor="middle">${dayLabel(d.date)}</text>`);
    }
  });
  parts.push('</svg>');

  const box = $('#daily-chart');
  box.innerHTML = parts.join('');
  setupTooltip(box, days);
}

function setupTooltip(box, days) {
  const tip = $('#tooltip');
  const clearHover = () => box.querySelectorAll('.bar-mark.hover').forEach((m) => m.classList.remove('hover'));
  box.addEventListener('pointermove', (e) => {
    const i = e.target.dataset?.i;
    clearHover();
    if (i == null) {
      tip.hidden = true;
      return;
    }
    const d = days[i];
    box.querySelector(`.bar-mark[data-i="${i}"]`)?.classList.add('hover');
    const date = d.date.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'long' });
    tip.innerHTML = `${date}: <strong>${d.value}</strong> ${plural(d.value, 'packet', 'packets')}`;
    tip.hidden = false;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, e.clientX - w / 2))}px`;
    tip.style.top = `${e.clientY - 40}px`;
  });
  box.addEventListener('pointerleave', () => {
    tip.hidden = true;
    clearHover();
  });
}

// ------------------------------------------------------------- records

export function renderRecords(stats, coll, orbits) {
  const caught = coll.filter((s) => s.caught);
  const cards = [];

  const withSnr = caught.filter((s) => s.min_snr != null);
  if (withSnr.length) {
    const weakest = withSnr.reduce((a, b) => (b.min_snr < a.min_snr ? b : a));
    cards.push(['Weakest decoded signal', `${fmtNum(weakest.min_snr)} dB`, `SNR · ${esc(weakest.name)}`]);
  }

  if (caught.length) {
    const min = Math.min(...caught.map((s) => s.count));
    const [rarest, ...others] = caught.filter((s) => s.count === min);
    const more = others.length ? ` <span class="small muted">+${others.length}</span>` : '';
    const sub = `${min} ${plural(min, 'packet', 'packets')}${others.length ? ` · ${others.slice(0, 3).map((s) => esc(s.name)).join(', ')}` : ''}`;
    cards.push(['Rarest satellite', esc(rarest.name) + more, sub]);
  }

  const daily = Object.entries(stats.daily ?? {});
  if (daily.length) {
    const [day, count] = daily.reduce((a, b) => (b[1] > a[1] ? b : a));
    cards.push([`Best day (${CHART_DAYS} days)`, `${count} ${plural(count, 'packet', 'packets')}`, fmtDate(`${day}T12:00:00`)]);
  }

  const rec = orbits?.record_distance;
  cards.push(['Distance record', rec ? fmtKm(rec.km) : '–',
    rec ? `${esc(rec.sat)}${rec.est ? ' (≈ attributed)' : ''} · ${fmtDateTime(rec.t)} · elevation ${fmtNum(rec.el)}°`
      : 'computed from orbits after the first packet']);

  $('#records').innerHTML = cards
    .map(([label, value, sub]) => `<div class="record"><div class="lbl">${label}</div><div class="val">${value}</div><div class="sub muted">${sub}</div></div>`)
    .join('');
}
