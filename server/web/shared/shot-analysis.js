// Auswertung eines Bezugs: Zielkurve aus den Skript-Schritten, Kennzahlen aus der Kurve und ein Mahlgrad-Tipp.
// Läuft im Browser (Detailansicht) und in den Tests. Kurvenpunkte: [Zeit s, Druck bar, Gewicht g, Menge ml].
import { t } from './i18n.js';

// Soll-Druck über die Zeit aus Skript-Schritten (Anzeigeeinheiten wie im Editor: bar, s).
// Pumpendruck (4) gibt den Druck für eine Dauer vor; Warten (12) nach „Pumpe aus“ ist drucklos.
// Schritte ohne bekannten Druck (Pumpenleistung, Durchfluss) unterbrechen die Kurve → null.
export function targetCurve(steps) {
  if (!Array.isArray(steps) || !steps.some((s) => Number(s.op) === 4)) return null;
  const pts = [];
  let t = 0;
  let pumpOn = false;
  for (const s of steps) {
    const op = Number(s.op);
    const [a, b] = (s.args || []).map(Number);
    if (op === 4 && b > 0) {
      pts.push([t, a], [t + b, a]);
      t += b;
      pumpOn = true;
    } else if (op === 3 && b > 0) {
      pts.push(null);
      t += b;
      pumpOn = true;
    } else if (op === 5 && b > 0) {
      pts.push(null);
      t += b;
      pumpOn = true;
    } else if (op === 6) {
      pumpOn = false;
    } else if (op === 12 && a > 0) {
      if (!pumpOn) pts.push([t, 0], [t + a, 0]);
      t += a;
    }
  }
  return pts.length ? pts : null;
}

// Druckprofil-Baukasten → Skript-Schritte (Anzeigeeinheiten): Brühventil auf → Vorbrühen → optional Pause
// (Pumpe aus) → Hauptdruck → optional Abfall in vier Stufen → Pumpe aus. Ergibt ein normales Skript der Maschine.
// Geplante Laufzeit eines Skripts in Sekunden (Schritte mit Dauer: Pumpe 3/4/5, Warten 12); null, wenn unbekannt
export function scriptDuration(steps) {
  if (!Array.isArray(steps) || !steps.length) return null;
  let t = 0;
  for (const st of steps) {
    const op = Number(st.op);
    const a = (st.args || []).map(Number);
    if ([3, 4, 5].includes(op) && a[1] > 0) t += a[1];
    else if (op === 12 && a[0] > 0) t += a[0];
  }
  return t > 0 ? t : null;
}

export function profileSteps(p) {
  const r1 = (v) => Math.round(v * 10) / 10;
  const steps = [{ op: 13, args: [] }];
  if (p.basket === 'single') steps.push({ op: 32, args: [] });
  if (p.basket === 'double') steps.push({ op: 33, args: [] });
  if (p.preT > 0) steps.push({ op: 4, args: [p.preP, p.preT] });
  if (p.pauseT > 0) steps.push({ op: 6, args: [] }, { op: 12, args: [p.pauseT] });
  steps.push({ op: 4, args: [p.mainP, p.mainT] });
  if (p.declineT > 0 && p.endP !== p.mainP) {
    for (let i = 1; i <= 4; i++) steps.push({ op: 4, args: [r1(p.mainP + ((p.endP - p.mainP) * i) / 4), r1(p.declineT / 4)] });
  }
  steps.push({ op: 6, args: [] });
  return steps;
}
// Zeiten eines Bezugs. Wie an der Xenia zählt als Bezugszeit nur die eigentliche Extraktion: das Vorbrühen (Phase mit
// niedrigem Druck am Anfang) wird von der Gesamtzeit abgezogen. Vorbrühen = Zeit bis zum ersten Mal ≥ 4 bar, wenn
// das mindestens 3 s dauert (kürzer ist es nur der normale Druckaufbau). Erster Tropfen = 1 g mehr auf der Waage als
// bisher am wenigsten (so auch bei nicht genau tarierter Waage). Neue Bezüge speichern die Werte; ältere werden aus
// der Kurve berechnet, ohne Kurve gilt die Gesamtzeit.
const MAIN_BAR = 4;
const PRE_MIN_S = 3;
export function shotPhases(shot) {
  const totalMs = Number.isFinite(shot?.timeMs) ? shot.timeMs : null;
  if (Number.isFinite(shot?.brewMs)) {
    return { totalMs, preMs: shot.preinfusionMs || 0, brewMs: shot.brewMs, firstDropMs: Number.isFinite(shot.firstDropMs) ? shot.firstDropMs : null };
  }
  const c = (shot?.curve || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]));
  let preS = 0;
  let firstS = null;
  if (c.length) {
    const reach = c.find((p) => p[1] >= MAIN_BAR)?.[0];
    if (reach != null && reach >= PRE_MIN_S) preS = reach;
    let min = Infinity;
    for (const p of c) {
      const w = Number(p[2]);
      if (p[2] == null || !Number.isFinite(w)) continue;
      if (w - min >= 1) { firstS = p[0]; break; }
      min = Math.min(min, w);
    }
  }
  const preMs = Math.round(preS * 1000);
  return { totalMs, preMs, brewMs: totalMs !== null ? Math.max(0, totalMs - preMs) : null, firstDropMs: firstS !== null ? Math.round(firstS * 1000) : null };
}
// Welche Zeit eines Bezugs gezeigt und für Tipps bewertet wird, einstellbar global und je Tab (Startseite, Bezüge):
// 'total' = Gesamtzeit ab Pumpenstart wie der Timer der Xenia ab Werk, 'brew' = Bezugszeit ohne Vorbrühen.
// cfg = { all, home, shots } aus den Bezugs-Einstellungen; ein Tab ohne eigene Wahl (null) folgt `all`.
export const SHOT_TIME_MODES = ['total', 'brew'];
export const SHOT_TIME_PLACES = ['home', 'shots'];
export function shotTimeMode(cfg, place = null) {
  return ((place && cfg?.[place]) || cfg?.all) === 'brew' ? 'brew' : 'total';
}
// Angezeigte Zeit eines Bezugs in Sekunden; null ohne Zeit
export function shotSeconds(shot, mode) {
  const ph = shotPhases(shot);
  const ms = mode === 'brew' ? ph.brewMs : ph.totalMs;
  return ms ? ms / 1000 : null;
}
// Laufender Bezug: Gesamtzeit läuft durch; ohne Vorbrühen zählt im Vorbrühen dessen Dauer, danach die Bezugszeit.
// pre = das Vorbrühen läuft noch
export function liveSeconds(shot, mode) {
  const lt = liveTimes(shot);
  return { pre: lt.pre, s: mode === 'brew' ? (lt.pre ? lt.preS : lt.brewS) : (shot?.timeMs || 0) / 1000 };
}
// Laufender Bezug: im Vorbrühen dessen Dauer, danach die Bezugszeit ab Ende des Vorbrühens
export function liveTimes(shot) {
  const t = (shot?.timeMs || 0) / 1000;
  const c = (shot?.curve || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]));
  const reach = c.find((p) => p[1] >= MAIN_BAR)?.[0];
  if (reach == null) return t >= PRE_MIN_S ? { pre: true, preS: t, brewS: 0 } : { pre: false, preS: 0, brewS: t };
  const preS = reach >= PRE_MIN_S ? reach : 0;
  return { pre: false, preS, brewS: Math.max(0, t - preS) };
}

// Gewicht vor dem Tarieren verwerfen: Manche Waagen (Bookoo an der DBL) melden zu Beginn des Bezugs noch kurz den
// alten Wert (z. B. 290 g), bevor sie auf 0 springen. Ab dem ersten Wert unter 1 g zählt die Kurve; davor 0.
// Nur in den ersten Sekunden: fällt das Gewicht erst später unter 1 g (Tasse abgenommen), ist das kein Tarieren.
const TARE_WINDOW_S = 5;
export function taredCurve(curve) {
  const c = Array.isArray(curve) ? curve : [];
  const i0 = c.findIndex((p) => Array.isArray(p) && Number(p[0]) < TARE_WINDOW_S && p[2] != null && Number(p[2]) < 1);
  if (i0 <= 0) return c;
  return c.map((p, i) => (i < i0 && Array.isArray(p) && p[2] != null ? [p[0], p[1], 0, ...p.slice(3)] : p));
}
// Punkte verwerfen, nach denen die Zeit zurückspringt: In älteren Bezügen trägt der erste Punkt mitunter noch die Zeit
// des vorigen Bezugs, die Linie liefe sonst quer durchs Diagramm.
export function orderedCurve(curve) {
  let min = Infinity;
  const keep = curve.map(() => true);
  for (let i = curve.length - 1; i >= 0; i--) {
    if (curve[i][0] > min) keep[i] = false;
    else min = curve[i][0];
  }
  return keep.includes(false) ? curve.filter((_, i) => keep[i]) : curve;
}
// Ausbeute aus der Kurve: höchstes Gewicht nach dem Tarieren (null ohne Gewichtswerte)
export function curveYield(curve) {
  const w = taredCurve(curve).filter((p) => Array.isArray(p) && p[2] != null).map((p) => Number(p[2])).filter(Number.isFinite);
  const max = w.length ? Math.max(...w) : 0;
  return max > 0 ? Math.round(max * 10) / 10 : null;
}
// Gemessene Ausbeute: höchstes Gewicht der Kurve, sonst das gespeicherte. Kam nach dem Pumpenstopp noch etwas dazu
// (dripG, siehe DRIP in machine-core.js), zählt das gespeicherte Endgewicht. Ohne dripG nicht: In älteren Einträgen
// steckt dort mitunter der Wert vor dem Tarieren (z. B. 293 g).
export function shotYield(shot) {
  const curve = curveYield(shot?.curve);
  const stored = Number(shot?.weight) > 0 ? Math.round(Number(shot.weight) * 10) / 10 : null;
  if (shot?.dripG > 0 && stored !== null) return Math.max(curve ?? 0, stored);
  return curve ?? stored;
}

// Zeitpunkt (s), zu dem der Bezug `weight` g erreichte. Für Grind-by-Sync: Stoppt der Bezug am Zielgewicht der Bohne,
// lernt die Mühle aus der Zeit bis zum Zielgewicht ihres eigenen Rezepts. Gezählt wird bis zum Pumpenstopp (Druck
// unter 0,5 bar), Nachtropfen nicht. Zwischen zwei neuen Werten der Waage (etwa alle 2 s) linear; blieb der Bezug
// darunter, aus dem Durchfluss der letzten rateS Sekunden hochgerechnet, höchstens maxExtraS weiter. null, wenn die
// Kurve es nicht hergibt (keine Waage, kaum Durchfluss, Gewicht schon beim ersten Wert erreicht).
export function timeAtWeight(curve, weight, { rateS = 3, maxExtraS = 15 } = {}) {
  if (!(weight > 0)) return null;
  const c = taredCurve(curve).filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])));
  let stop = c.length - 1;
  while (stop > 0 && c[stop][1] != null && Number(c[stop][1]) < 0.5) stop--;
  const pts = [];
  for (const p of c.slice(0, stop + 1)) {
    const w = p[2] == null ? NaN : Number(p[2]);
    if (Number.isFinite(w) && w !== pts.at(-1)?.[1]) pts.push([Number(p[0]), w]);
  }
  const i = pts.findIndex((p) => p[1] >= weight);
  if (i === 0 || pts.length < 2) return null;
  if (i > 0) {
    const [t0, w0] = pts[i - 1];
    const [t1, w1] = pts[i];
    return t0 + ((weight - w0) / (w1 - w0)) * (t1 - t0);
  }
  const [tE, wE] = pts.at(-1);
  const from = pts.find((p) => p[0] >= tE - rateS);
  if (tE - from[0] < 1) return null;
  const rate = (wE - from[1]) / (tE - from[0]);
  if (!(rate >= 0.3)) return null;
  const extra = (weight - wE) / rate;
  return extra <= maxExtraS ? tE + extra : null;
}

// Kurve auf höchstens n Punkte ausdünnen (gleichmäßig über den ganzen Bezug, erster und letzter bleiben)
export function thinCurve(curve, n) {
  if (!Array.isArray(curve) || curve.length <= n) return curve;
  const step = (curve.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => curve[Math.round(i * step)]);
}

// Linie ohne Treppen: Waage (etwa alle 2 s) und Drucksensor der Xenia melden nicht bei jeder Abfrage einen neuen Wert,
// dazwischen steht er still. Die Linie verbindet die Zeitpunkte, an denen ein neuer Wert kam. Steht ein Wert länger als
// holdS (vor dem ersten Tropfen, echtes Halten), bleibt sie dort flach. Live endet sie am letzten neuen Wert.
// Ergebnis: [[t, Wert], …]
export function stepLine(curve, idx, { live = false, holdS = 3 } = {}) {
  const out = [];
  let first = null;
  let last = null;
  for (const p of curve || []) {
    const v = p?.[idx] == null ? NaN : Number(p[idx]);
    if (!Number.isFinite(v) || !Number.isFinite(p[0])) continue;
    if (first && v === first[1]) { last = [p[0], v]; continue; }
    if (last && last[0] - first[0] >= holdS) out.push(last);
    first = [p[0], v];
    last = first;
    out.push(first);
  }
  if (last && last !== first && (!live || last[0] - first[0] >= holdS)) out.push(last);
  return out;
}

export const weightLine = (curve, { live = false, holdS = 3 } = {}) => stepLine(curve, 2, { live, holdS });

// Druck geglättet: erst die Stufen zur Linie (stepLine, kürzer gehaltene Werte), dann gleitender Mittelwert über
// ±halfS Sekunden gegen Zittern. Die Form bleibt. Gibt eine Kopie zurück; Punkte ohne Wert bleiben ohne.
export function smoothCurve(curve, { idx = 1, holdS = 2, halfS = 0.4, live = false } = {}) {
  if (!Array.isArray(curve) || curve.length < 3) return curve;
  const knots = stepLine(curve, idx, { live, holdS });
  const val = (p) => (p?.[idx] == null ? NaN : Number(p[idx]));
  let k = 0;
  const line = curve.map((p) => {
    const v = val(p);
    if (!Number.isFinite(v) || !knots.length) return v;
    while (k < knots.length - 1 && knots[k + 1][0] <= p[0]) k++;
    const [t0, v0] = knots[k];
    const next = knots[k + 1];
    if (!next || p[0] <= t0) return p[0] < t0 ? v : v0;
    return v0 + ((next[1] - v0) * (p[0] - t0)) / (next[0] - t0);
  });
  const out = new Array(curve.length);
  let lo = 0;
  let hi = 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < curve.length; i++) {
    const t0 = curve[i][0];
    for (; hi < curve.length && curve[hi][0] <= t0 + halfS; hi++) {
      if (Number.isFinite(line[hi])) { sum += line[hi]; n++; }
    }
    for (; curve[lo][0] < t0 - halfS; lo++) {
      if (Number.isFinite(line[lo])) { sum -= line[lo]; n--; }
    }
    const p = curve[i].slice();
    if (n && Number.isFinite(line[i])) p[idx] = Math.round((sum / n) * 100) / 100;
    out[i] = p;
  }
  return out;
}

// Kennzahlen aus der Kurve und den Notizen
export function shotMetrics(shot) {
  const c = taredCurve(shot?.curve || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]));
  const yieldG = shot?.notes?.yieldG ?? shotYield(shot);
  const doseG = shot?.notes?.doseG ?? shot?.dose?.g ?? shot?.doseDefaultG ?? null;
  const ph = shotPhases(shot);
  const main = c.filter((p) => p[1] >= MAIN_BAR);
  const avgPressure = main.length ? main.reduce((s, p) => s + p[1], 0) / main.length : null;
  const end = c[c.length - 1];
  const firstDropS = ph.firstDropMs !== null ? ph.firstDropMs / 1000 : null;
  const flowStart = firstDropS ?? (ph.preMs ? ph.preMs / 1000 : null);
  const avgFlow = end && flowStart !== null && end[0] - flowStart > 2 && end[2] > 0 ? end[2] / (end[0] - flowStart) : null;
  const round = (v, d = 1) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
  return {
    timeS: ph.brewMs ? round(ph.brewMs / 1000) : null, // Bezugszeit ohne Vorbrühen
    totalS: ph.totalMs ? round(ph.totalMs / 1000) : null,
    yieldG: round(yieldG),
    doseG: round(doseG),
    doseAssumed: shot?.notes?.doseG == null && shot?.dose?.g == null && shot?.doseDefaultG != null,
    ratio: doseG && yieldG ? round(yieldG / doseG) : null,
    preinfusionS: ph.preMs ? round(ph.preMs / 1000) : null,
    firstDropS: round(firstDropS),
    avgPressure: round(avgPressure),
    maxPressure: shot?.maxPressure ?? null,
    avgFlow: round(avgFlow),
  };
}

// Einfacher Tipp in Richtung Mahlgrad. Geschmack zählt vor Zeit und Verhältnis; Zielbereich klassischer Espresso
// (25–32 s, 1:1,8–1:2,5). Kein Ersatz für die eigene Zunge, nur ein Anhaltspunkt.
export function grindAdvice(shot, m = shotMetrics(shot)) {
  const taste = shot?.notes?.taste;
  const fast = m.timeS !== null && m.timeS < 23;
  const slow = m.timeS !== null && m.timeS > 35;
  const long = m.ratio !== null && m.ratio > 2.6;
  const short = m.ratio !== null && m.ratio < 1.7;
  if (taste === 'sour') {
    if (short) return { dir: 'longer', text: t('shots.analysis.grind.sourShort') };
    return { dir: 'finer', text: t('shots.analysis.grind.sour') };
  }
  if (taste === 'bitter') {
    if (long) return { dir: 'shorter', text: t('shots.analysis.grind.bitterLong') };
    return { dir: 'coarser', text: t('shots.analysis.grind.bitter') };
  }
  if (taste === 'balanced') return { dir: 'keep', text: t('shots.analysis.grind.balanced') };
  if (fast) return { dir: 'finer', text: t('shots.analysis.grind.fast', { s: m.timeS }) };
  if (slow) return { dir: 'coarser', text: t('shots.analysis.grind.slow', { s: m.timeS }) };
  return null;
}

// --- Einstell-Assistent --------------------------------------------------------------
// Wie der „Coffee Compass“: Geschmack (sauer ↔ bitter) sagt, ob mehr oder weniger extrahiert werden muss (Mahlgrad),
// Stärke (dünn ↔ kräftig) sagt, ob das Verhältnis passt (Ausbeute/Dosis). Dazu die Zeit und der Verlauf der letzten
// bewerteten Bezüge derselben Bohne: zweimal sauer → mutiger feiner; von bitter nach sauer → halber Schritt zurück.
// Bezeichnungen erst beim Lesen (Sprache je Gerät); Schlüssel, `in` und Object.entries wie bei einem festen Objekt
export const STRENGTH = {
  get weak() { return t('shots.analysis.strength.weak'); },
  get ok() { return t('shots.analysis.strength.ok'); },
  get strong() { return t('shots.analysis.strength.strong'); },
};

const DIAL_TITLE = () => ({
  finer: [t('shots.analysis.dialTitle.slightlyFiner'), t('shots.analysis.dialTitle.finer'), t('shots.analysis.dialTitle.muchFiner')],
  coarser: [t('shots.analysis.dialTitle.slightlyCoarser'), t('shots.analysis.dialTitle.coarser'), t('shots.analysis.dialTitle.muchCoarser')],
  keep: Array(3).fill(t('shots.analysis.dialTitle.keep')),
  longer: Array(3).fill(t('shots.analysis.dialTitle.longer')),
  shorter: Array(3).fill(t('shots.analysis.dialTitle.shorter')),
  puck: Array(3).fill(t('shots.analysis.dialTitle.puck')),
});

// Pumpzeit des Skripts (für lange Profile wie Blooming gelten andere Zeiten)
function plannedSeconds(steps) {
  const tc = targetCurve(steps);
  const last = tc?.filter(Boolean).at(-1);
  return last ? last[0] : null;
}

// shot: der bewertete Bezug; earlier: ältere Bezüge (neueste zuerst); mode: Zeit wie im Tab Bezüge (shotTimeMode).
// → { dir, size, title, text, anchor, trail } oder null
export function dialIn(shot, earlier = [], mode = 'total') {
  const n = shot?.notes || {};
  const secs = (s) => { const r = shotSeconds(s, mode); return r === null ? null : Math.round(r * 10) / 10; };
  const timeS = secs(shot);
  const bean = n.bean || null;
  const end = Date.parse(shot?.endedAt) || Date.now();
  // Vergleich: bewertete Bezüge derselben Bohne der letzten 14 Tage (ohne Bohne: der letzten 2 Tage)
  const span = (bean ? 14 : 2) * 86400e3;
  const rated = earlier.filter((s) => s !== shot && (s.notes?.taste || s.notes?.strength)
    && (s.notes?.bean || null) === bean && end - Date.parse(s.endedAt) <= span && Date.parse(s.endedAt) <= end);
  const prev = rated[0] || null;
  const anchorShot = rated.find((s) => (s.notes.taste === 'balanced' || s.notes.reference) && s.notes.grind);
  const anchor = anchorShot ? { grind: anchorShot.notes.grind, at: anchorShot.endedAt, timeS: secs(anchorShot) } : null;
  const trail = [shot, ...rated.slice(0, 3)].reverse().map((s) => ({ at: s.endedAt, grind: s.notes?.grind ?? null, taste: s.notes?.taste ?? null, timeS: secs(s) }));

  const planned = plannedSeconds(shot?.script?.steps);
  const long = planned !== null && planned > 32; // Profil mit langer Pumpzeit: Zeitregeln gelten nicht
  const fast = !long && timeS !== null && timeS < 22;
  const slow = !long && timeS !== null && timeS > 35;
  const time = timeS !== null ? `${String(timeS).replace('.', ',')} s` : '';
  const pt = prev?.notes?.taste;
  const out = (dir, size, text) => ({ dir, size, title: DIAL_TITLE()[dir][size], text, anchor, trail });

  if (n.taste === 'sour') {
    if (n.strength === 'strong') return out('longer', 1, t('shots.analysis.dial.sourStrong'));
    if (slow) return out('puck', 1, t('shots.analysis.dial.sourSlow', { time }));
    if (pt === 'bitter') return out('finer', 0, t('shots.analysis.dial.sourAfterBitter'));
    if (pt === 'sour') return out('finer', 2, t('shots.analysis.dial.sourAgain'));
    if (fast) return out('finer', 2, t('shots.analysis.dial.sourFast', { time }));
    return out('finer', 1, n.strength === 'weak' ? t('shots.analysis.dial.sourWeak') : t('shots.analysis.dial.sour'));
  }
  if (n.taste === 'bitter') {
    if (n.strength === 'weak') return out('shorter', 1, t('shots.analysis.dial.bitterWeak'));
    if (fast) return out('puck', 1, t('shots.analysis.dial.bitterFast', { time }));
    if (pt === 'sour') return out('coarser', 0, t('shots.analysis.dial.bitterAfterSour'));
    if (pt === 'bitter' || slow) return out('coarser', 2, slow ? t('shots.analysis.dial.bitterSlow', { time }) : t('shots.analysis.dial.bitterAgain'));
    return out('coarser', 1, t('shots.analysis.dial.bitter'));
  }
  if (n.taste === 'balanced') {
    if (n.strength === 'weak') return out('shorter', 1, t('shots.analysis.dial.balancedWeak'));
    if (n.strength === 'strong') return out('longer', 1, t('shots.analysis.dial.balancedStrong'));
    return out('keep', 1, t('shots.analysis.dial.balanced'));
  }
  if (n.strength === 'weak') return out('shorter', 1, t('shots.analysis.dial.weak'));
  if (n.strength === 'strong') return out('longer', 1, t('shots.analysis.dial.strong'));
  // ohne Bewertung: nur die Zeit
  if (fast) return out('finer', 1, t('shots.analysis.dial.fast', { time }));
  if (slow) return out('coarser', 1, t('shots.analysis.dial.slow', { time }));
  return null;
}

const r1 = (v) => Math.round(v * 10) / 10;
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;

// --- Nachtropf-Lernen: Tasse gegen Zielgewicht der Waage ---
// Die Xenia stoppt die Pumpe kurz vor dem Zielgewicht der Taste (MA_BEVERAGE_WEIGHT_*_INT_SCALE); was danach nachläuft,
// landet trotzdem in der Tasse. Aus den letzten Bezügen mit demselben Ziel ergibt sich, wie weit die Tasse daneben liegt.
export const CUP = { minShots: 3, maxShots: 8, days: 21, minDiffG: 1 };
const CUP_SIZES = ['single', 'double'];

// Welche Taste hat den Bezug über die Waage beendet? Skript 7/8 sicher, eigenes Skript nie, sonst (Taste an der
// Maschine) das Ziel nahe der Ausbeute.
// Plausibilität eines Rezepts (Kaffeeregal), nur Hinweise: Verhältnis je Größe außerhalb 1:1 … 1:4, Einfach nicht
// kleiner als Doppelt, Temperatur unter 85 °C. → [{ key: 'ratio', size, ratio } | { key: 'singleDose' | 'singleTarget' | 'temp' }]
export function recipeWarnings(r) {
  const out = [];
  for (const [size, dose, target] of [['single', r?.singleDoseG, r?.singleG], ['double', r?.doseG, r?.targetG]]) {
    if (!(dose > 0 && target > 0)) continue;
    const ratio = target / dose;
    if (ratio < 1 || ratio > 4) out.push({ key: 'ratio', size, ratio: Math.round(ratio * 10) / 10 });
  }
  if (r?.singleDoseG > 0 && r?.doseG > 0 && r.singleDoseG >= r.doseG) out.push({ key: 'singleDose' });
  if (r?.singleG > 0 && r?.targetG > 0 && r.singleG >= r.targetG) out.push({ key: 'singleTarget' });
  if (r?.tempC > 0 && r.tempC < 85) out.push({ key: 'temp' });
  return out;
}

// Rezept für die Mühle (Mahlkönig E64 WS, „Weight based“) aus dem Rezept einer Bohne, je Größe: Mahlgewicht = Dosis,
// Getränkegewicht = Zielgewicht, Bezugszeit = Zielzeit (Grind-by-Sync mahlt darauf hin), Mahlgrad = Scheibenabstand in
// µm (ganze Zahl im Feld „Mahlgrad“, 0–400). missing: Pflichtwerte, die fehlen.
export const GRINDER_DDD_MAX = 400;
export function grinderRecipe(r, size) {
  const single = size === 'single';
  const pos = (v) => (Number(v) > 0 ? Number(v) : null);
  const m = String(r?.grind ?? '').match(/\d+([.,]\d+)?/);
  const um = m && !m[1] ? Number(m[0]) : null;
  const out = {
    size,
    grindWeightG: pos(single ? r?.singleDoseG : r?.doseG),
    brewWeightG: pos(single ? r?.singleG : r?.targetG),
    brewTimeS: pos(r?.timeS),
    coarseness: um !== null && um <= GRINDER_DDD_MAX ? um : null,
    tempC: pos(r?.tempC),
  };
  out.ratio = out.grindWeightG && out.brewWeightG ? Math.round((out.brewWeightG / out.grindWeightG) * 10) / 10 : null;
  out.missing = ['grindWeightG', 'brewWeightG', 'brewTimeS', 'coarseness'].filter((k) => out[k] === null);
  return out;
}

export function cupSize(shot, targets = {}) {
  const id = shot?.script?.id;
  if (id === 7 || id === 8) return targets[id === 7 ? 'single' : 'double'] > 0 ? (id === 7 ? 'single' : 'double') : null;
  if (id !== undefined && id !== null) return null;
  const w = Number(shot?.weight);
  if (!(w > 0)) return null;
  const near = CUP_SIZES.filter((k) => targets[k] > 0 && Math.abs(w - targets[k]) <= Math.max(6, targets[k] * 0.2))
    .sort((a, b) => Math.abs(w - targets[a]) - Math.abs(w - targets[b]));
  return near[0] ?? null;
}

// Hinweis für eine Taste: Tasse im Schnitt gegen gewünschte Menge. Gewünscht ist das Ziel der Maschine, außer Xenios
// hat das Ziel selbst gesenkt/erhöht (cup = { cupG, targetG }, gilt nur solange das Ziel noch so steht).
// shots: neueste zuerst. suggestG: neues Ziel, null = passt.
export function cupAdvice(shots, { size, targetG, cup = null, now = Date.now() } = {}) {
  if (!CUP_SIZES.includes(size) || !(targetG > 0)) return null;
  const cupG = cup?.targetG === targetG && cup.cupG > 0 ? cup.cupG : targetG;
  const recent = (shots || []).filter((s) => s.cup?.size === size && s.cup.targetG === targetG && (s.notes?.yieldG ?? s.weight) > 0
    && now - Date.parse(s.endedAt) <= CUP.days * 86400e3).slice(0, CUP.maxShots);
  if (recent.length < CUP.minShots) return null;
  const meanG = avg(recent.map((s) => s.notes?.yieldG ?? s.weight));
  const drips = recent.map((s) => s.dripG).filter((v) => v > 0);
  const diff = cupG - meanG;
  const next = Math.min(199, Math.max(1, targetG + Math.round(diff)));
  return { size, targetG, cupG, n: recent.length, meanG: r1(meanG), dripG: drips.length ? r1(avg(drips)) : null,
    suggestG: Math.abs(diff) >= CUP.minDiffG && next !== targetG ? next : null };
}

// --- Bohnen: Vorrat und Frische ---
// Röstung: die ersten Tage ausgasen lassen, nach einigen Wochen verliert die Bohne an Aroma
export const ROAST = { restDays: 7, oldDays: 42 };
export const LOW_SHOTS = 5;

export function roastAge(roastedAt, now = Date.now()) {
  const t0 = Date.parse(roastedAt);
  if (!roastedAt || !Number.isFinite(t0)) return null;
  const days = Math.max(0, Math.floor((now - t0) / 86400e3));
  return { days, state: days < ROAST.restDays ? 'rest' : days > ROAST.oldDays ? 'old' : 'good' };
}

// Verbrauch je Bohne seit dem eingetragenen Vorrat (ab stockAt): jeder Bezug mit dieser Bohne – die aktive Bohne trägt
// sich beim Bezug ein. Start: baseG (nachgefüllt oder korrigiert), sonst die Packung stockG. Ohne bekannte Dosis gilt der
// Schnitt der übrigen Bezüge dieser Bohne, sonst die Dosis ihres Rezepts, sonst die Standard-Dosis, sonst der Schnitt der
// letzten Bezüge mit Dosis.
// shots: neueste zuerst. Ergebnis: { [Name]: { usedG, restG, shots, leftShots, low } }
export function beanStock(beans, shots, { defaultDoseG = null } = {}) {
  const startOf = (b) => Number(b.baseG ?? b.stockG);
  const open = new Map((beans || []).filter((b) => startOf(b) >= 0 && Number.isFinite(Date.parse(b.stockAt)))
    .map((b) => [b.name, { since: Date.parse(b.stockAt), doses: [], unknown: 0 }]));
  if (!open.size) return {};
  const doseOf = (s) => Number(s.notes?.doseG ?? s.dose?.g ?? s.doseDefaultG);
  const recent = (shots || []).map(doseOf).filter((d) => d > 0).slice(0, 20);
  const fallback = defaultDoseG > 0 ? defaultDoseG : recent.length ? avg(recent) : null;
  for (const s of shots || []) {
    const u = open.get(s.notes?.bean);
    if (!u || !(Date.parse(s.endedAt) >= u.since)) continue;
    const dose = doseOf(s);
    if (dose > 0) u.doses.push(dose);
    else u.unknown++;
  }
  const out = {};
  for (const b of beans) {
    const u = open.get(b.name);
    if (!u) continue;
    const per = u.doses.length ? avg(u.doses) : b.recipe?.doseG > 0 ? b.recipe.doseG : fallback;
    const usedG = u.doses.reduce((x, y) => x + y, 0) + (per ? u.unknown * per : 0);
    const restG = Math.max(0, startOf(b) - usedG);
    const leftShots = per ? Math.floor(restG / per) : null;
    out[b.name] = { usedG: r1(usedG), restG: r1(restG), shots: u.doses.length + u.unknown, leftShots, low: leftShots !== null && leftShots <= LOW_SHOTS };
  }
  return out;
}
