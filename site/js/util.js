// Shared helpers: DOM, escaping and en-GB formatting.

export const LOCALE = 'en-GB';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escapes text for use inside HTML (all data from JSON goes through this). */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

export const nf = new Intl.NumberFormat(LOCALE);
export const fmtNum = (v, digits = 1) =>
  v == null ? '–' : Number(v).toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const fmtDateTime = (iso) =>
  new Date(iso).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const fmtDate = (iso) => new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
export const fmtTime = (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
export const fmtKm = (km) => `${nf.format(Math.round(km))} km`;
export const plural = (n, one, many) => (n === 1 ? one : many);
export const packets = (n) => `${nf.format(n)} ${plural(n, 'packet', 'packets')}`;

/** "today" / "tomorrow" / "Fri" */
export function fmtDay(t) {
  const d = new Date(t);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'today';
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return d.toDateString() === tomorrow.toDateString() ? 'tomorrow' : d.toLocaleDateString(LOCALE, { weekday: 'short' });
}

/** "05:09" under an hour, "2h 05m" above. */
export function fmtCountdown(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}h ${pad(m)}m` : `${pad(m)}:${pad(s % 60)}`;
}

export function ago(iso) {
  if (!iso) return '–';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

/** Relative time with the exact local time as a tooltip. */
export const timeTag = (iso) =>
  iso ? `<time datetime="${esc(iso)}" title="${esc(new Date(iso).toLocaleString(LOCALE))}">${ago(iso)}</time>` : '–';

/** Local calendar date "2026-12-03" (stats.json keys days by the station's local date). */
export const localYmd = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** localStorage that never throws (private mode, blocked storage). */
export const store = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* not persisted */ }
  },
};
