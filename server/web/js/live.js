// Verlauf der Live-Werte für die Kachel „Verlauf“. Der Server zeichnet im Hintergrund auf, auch ohne offene App
// (Dauer: Einstellungen → System → Verlauf). Beim Verbinden holt die App, was ihr fehlt; solange sie offen ist, ergänzt
// sie feinere eigene Werte (auch während andere Seiten offen sind). Im Direkt-Modus gibt es keinen Server: dann nur
// die letzten 10 Minuten, die die App selbst gesehen hat.
import { store, subscribe, api, directMode } from './api.js';
import { t } from '../shared/i18n.js';

export const SERIES = [
  { key: 'bg', get label() { return t('home.live.series.bg'); }, unit: '°C', digits: 1, axis: 'temp', cls: 'bg' },
  { key: 'bb', get label() { return t('home.live.series.bb'); }, unit: '°C', digits: 1, axis: 'temp', cls: 'bb' },
  { key: 'pu', get label() { return t('home.live.series.pu'); }, unit: 'bar', digits: 1, axis: 'bar', cls: 'pu' },
  { key: 'sb', get label() { return t('home.live.series.sb'); }, unit: 'bar', digits: 2, axis: 'bar', cls: 'sb' },
];

// Sichtbarer Ausschnitt der Kachel; ältere eigene Werte werden auf den Takt des Servers ausgedünnt
// (Einstellungen → System → Verlauf, Standard 5 s)
export const WINDOW_MS = 10 * 60e3;
const coarseMs = () => (store.server?.history?.everyS || 5) * 1000;

// [{t, bg, bb, pu, sb}], nach t sortiert
export const liveHistory = [];
const spanMs = () => (store.server?.history?.minutes || 10) * 60e3;

const listeners = new Set();
// Für Ansichten, die neu zeichnen sollen, wenn Werte vom Server nachgeladen wurden
export function onHistory(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

subscribe((part) => {
  if (part !== 'machine' && part !== 'all') return;
  const now = Date.now();
  const last = liveHistory[liveHistory.length - 1];
  // Snapshot nach dem (Neu-)Verbinden: was der Server in der Zwischenzeit aufgezeichnet hat
  if (part === 'all') backfill(last?.t ?? null, now);
  const m = store.machine;
  if (!m?.online) return;
  if (last && now - last.t < 400) return;
  liveHistory.push({ t: now, bg: m.temp.group, bb: m.temp.boiler, pu: m.pressure.pump, sb: m.pressure.steam });
  tidy(now);
});

let loading = false;
async function backfill(lastT, now) {
  if (directMode || loading) return;
  const span = spanMs();
  // Ganz laden, wenn ältere Werte fehlen (erster Start, Dauer verlängert), sonst nur die Lücke seit dem letzten Wert
  const full = !liveHistory.length || liveHistory[0].t > now - span + 60e3;
  if (!full && now - lastT < 2 * coarseMs()) return;
  loading = true;
  try {
    const d = await api(`/api/history?s=${Math.ceil((full ? span : now - lastT) / 1000) + 5}`);
    const at = Date.now();
    merge((d.samples || []).map(([age, bg, bb, pu, sb]) => ({ t: at + age * 1000, bg, bb, pu, sb })));
    tidy(at);
    for (const fn of listeners) fn();
  } catch { /* ohne Server-Verlauf weiter */ } finally {
    loading = false;
  }
}

// Werte vom Server einsortieren; wo die App selbst schon einen Wert hat (näher als ein halber Takt), gilt ihrer
function merge(incoming) {
  const out = [];
  const half = coarseMs() / 2;
  let i = 0;
  for (const s of incoming) {
    while (i < liveHistory.length && liveHistory[i].t <= s.t) out.push(liveHistory[i++]);
    const prev = out[out.length - 1];
    const next = liveHistory[i];
    if ((prev && s.t - prev.t < half) || (next && next.t - s.t < half)) continue;
    out.push(s);
  }
  while (i < liveHistory.length) out.push(liveHistory[i++]);
  liveHistory.length = 0;
  for (const s of out) liveHistory.push(s);
}

// Älteres als die eingestellte Dauer verwerfen; eigene Werte außerhalb des sichtbaren Ausschnitts ausdünnen
// (sonst sammelt ein dauernd offenes Tablet in 24 h über 100 000 Werte)
let thinnedTo = 0;
function tidy(now) {
  const from = now - spanMs();
  let old = 0;
  while (old < liveHistory.length && liveHistory[old].t < from) old++;
  if (old) liveHistory.splice(0, old);
  const until = now - WINDOW_MS;
  if (until - thinnedTo < 60e3) return;
  const keep = [];
  const step = coarseMs() - 250;
  let kept = null;
  for (const s of liveHistory) {
    if (s.t > thinnedTo && s.t < until && kept && s.t - kept.t < step) continue;
    keep.push(s);
    kept = s;
  }
  liveHistory.length = 0;
  for (const s of keep) liveHistory.push(s);
  thinnedTo = until;
}
