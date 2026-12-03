// Daten für die Android-Widgets (GET /api/widget): Zustand, laufender und letzter Bezug, Bezüge der letzten Tage,
// Bezugszeiten, Pflege und der Verlauf der letzten 10 Minuten. Kompakt gehalten (Widgets laden das oft).
import { shotMetrics, shotSeconds, liveSeconds, shotTimeMode } from '../web/shared/shot-analysis.js';
import { tRaw } from '../web/shared/i18n.js';

const r1 = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10 ** d) / 10 ** d);

// Das Widget „Verlauf“ zeigt die letzten 10 Minuten (die Aufzeichnung kann länger sein, siehe live-history.js)
const WIDGET_HISTORY_MS = 10 * 60e3;
// Dem Widget genügt ein Wert je 5 s, auch wenn der Server feiner aufzeichnet (Widgets laden oft)
const WIDGET_STEP_MS = 5000;

// Kurve auf höchstens n Punkte ausdünnen (Zeit, Druck, Gewicht)
function thin(curve, n = 90) {
  const c = (curve || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]));
  if (c.length <= n) return c.map((p) => [p[0], p[1] ?? null, p[2] ?? null]);
  const step = c.length / n;
  const out = [];
  for (let i = 0; i < n; i++) { const p = c[Math.floor(i * step)]; out.push([p[0], p[1] ?? null, p[2] ?? null]); }
  const last = c[c.length - 1];
  out.push([last[0], last[1] ?? null, last[2] ?? null]);
  return out;
}

export function widgetExtras({ m, shots = [], maintenance = null, history = null, now = Date.now() }) {
  const out = {
    pump: r1(m?.pressure?.pump), pumpSet: r1(m?.pressure?.pumpSet),
    gaugeStyle: null,
  };
  // Zeiten wie global eingestellt (Gesamtzeit oder ohne Vorbrühen, siehe shotTimeMode)
  const mode = shotTimeMode(m?.shotTime);
  // laufender Bezug (für „Espressomaschine groß“ während eines Bezugs)
  if (m?.shot?.running) {
    out.live = {
      timeS: r1(liveSeconds(m.shot, mode).s), pressure: r1(m.pressure?.pump), weight: r1(m.scale?.weight), rate: r1(m.scale?.rate || m.flow?.rate),
      title: m.shot.script?.title ?? null, curve: thin(m.shot.curve, 60),
    };
  }
  // letzter Bezug
  const ls = shots[0] || m?.lastShot || null;
  if (ls) {
    const met = shotMetrics(ls);
    out.lastShot = { at: Date.parse(ls.endedAt) || null, timeS: r1(shotSeconds(ls, mode)), yieldG: met.yieldG, ratio: met.ratio, maxPressure: ls.maxPressure ?? null, curve: thin(ls.curve, 70) };
  }
  // Bezüge pro Tag (7 Tage, ältester zuerst) und die letzten 12 Bezugszeiten
  const day = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const today = day(now);
  const names = tRaw('common.weekdaysShort');
  out.days = Array.from({ length: 7 }, (_, i) => {
    // Kalendertag zurückrechnen (nicht 24 h): über eine Zeitumstellung hinweg trifft das sonst nicht Mitternacht
    const d = new Date(today);
    d.setDate(d.getDate() - (6 - i));
    const start = day(d.getTime());
    return { label: names[new Date(start).getDay()], count: shots.filter((s) => day(Date.parse(s.endedAt)) === start).length };
  });
  out.times = shots.filter((s) => !s.estimated).slice(0, 12).reverse().map((s) => {
    const t = new Date(Date.parse(s.endedAt));
    return { label: `${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`, s: r1(shotSeconds(s, mode), 0) };
  }).filter((x) => x.s);
  if (maintenance?.backflush) {
    const b = maintenance.backflush;
    // Backflush wie bisher (ältere Apps); items: eingeschaltete Aufgaben, die dringendste zuerst
    out.care = { due: Boolean(b.due), daysSince: b.daysSince, intervalDays: b.intervalDays, lastAt: b.lastAt };
    if (maintenance.tasks) {
      out.care.items = maintenance.tasks.filter((x) => x.on)
        .sort((a, c) => Number(c.due) - Number(a.due) || c.progress - a.progress)
        .slice(0, 4)
        .map((x) => ({ name: x.name, unit: x.unit, every: x.every, left: x.left, due: x.due }));
    }
  }
  if (history) {
    // höchstens etwa ein Wert je 5 s; der neueste bleibt immer dabei
    const all = history.list(now, WIDGET_HISTORY_MS);
    const rows = [];
    all.forEach((r, i) => {
      const prev = rows[rows.length - 1];
      if (!prev || r[0] - prev[0] >= WIDGET_STEP_MS - 250 || i === all.length - 1) rows.push(r);
    });
    out.history = rows.map(([at, ...v]) => [Math.round((at - now) / 1000), ...v]);
  }
  return out;
}
