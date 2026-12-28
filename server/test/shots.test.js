// Bezugs-Protokoll: Abgleich mit dem Bezugszähler der Maschine (MA_EXTRACTIONS) ohne doppelte Einträge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Machine, DRIP } from '../web/shared/machine-core.js';
import { orderedCurve, shotMetrics, weightLine, thinCurve, cupSize, cupAdvice, CUP, beanStock, roastAge, ROAST, smoothCurve, recipeWarnings } from '../web/shared/shot-analysis.js';
import { MemoryStore } from '../web/shared/emitter.js';
import { DEFAULTS } from '../src/config.js';
import { setLogLevel } from '../src/log.js';

setLogLevel('error');

function machine(shots = []) {
  const m = new Machine({ machine: { ...DEFAULTS.machine, url: 'http://127.0.0.1:9' }, features: DEFAULTS.features }, { history: new MemoryStore({ shots }) });
  m._stopped = true; // keine echten Abfragen
  return m;
}
const diag = (status, ms = 0, extra = {}) => ({ MA_STATUS: status, EXTRACTION_TIME_MS: ms, PU_SENS_PRESS: status === 3 ? 9 : 0, ...extra });

test('Zählerabgleich mitten im Bezug: ein Eintrag mit Kurve und richtiger Nummer', () => {
  const m = machine();
  m._checkCounter(354);
  m.state.counters = { extractions: 354 };
  m.state.temp.groupSet = 93;
  m._applyLive(diag(1));
  m._applyLive(diag(3, 1000));
  m._applyLive(diag(3, 15000, { PU_LOADCELL_VOLUME: 20 }));
  m._checkCounter(354); // Abgleich während des Bezugs: die Maschine hat noch nicht gezählt
  m._applyLive(diag(3, 28500, { PU_LOADCELL_VOLUME: 39.5 }));
  m._applyLive(diag(4, 28500, { PU_LOADCELL_VOLUME: 39.5 }));
  m._checkCounter(355); // jetzt zählt die Maschine
  m.state.counters = { extractions: 355 };
  m._checkCounter(355);
  const shots = m.history.data.shots;
  assert.equal(shots.length, 1, 'kein „nachträglicher“ Doppeleintrag');
  assert.equal(shots[0].no, 355);
  assert.equal(shots[0].estimated, undefined);
  assert.ok(shots[0].curve.length >= 3);
  assert.equal(shots[0].groupSet, 93, 'Soll-Temperatur am Bezug');
  assert.equal(m.state.lastShot, shots[0]);
});

test('Bezugsbeginn: noch gemeldete Zeit des vorigen Bezugs zählt nicht', () => {
  const m = machine();
  m._applyLive(diag(1, 29300));
  m._applyLive(diag(3, 29300));
  assert.ok(m.state.shot.timeMs < 1000, 'eigene Uhr statt alter Zeit');
  m._applyLive(diag(3, 700));
  m._applyLive(diag(3, 29300)); // derselbe Wert später ist echt
  assert.deepEqual(m.state.shot.curve.map((p) => p[0]), [0, 0.7, 29.3]);
  // Abbruch, bevor die Maschine eine neue Zeit meldet
  const a = machine();
  a._applyLive(diag(1, 29300));
  a._applyLive(diag(3, 29300));
  a._applyLive(diag(1, 29300));
  assert.ok(!a.history.data.shots.some((x) => x.timeMs >= 1000), 'kein Bezug mit alter Dauer');
});

test('Kurve: Punkte vor einem Zeitsprung zurück fallen weg', () => {
  assert.deepEqual(orderedCurve([[29.3, 0], [0.4, 0], [1, 2], [1, 3]]), [[0.4, 0], [1, 2], [1, 3]]);
  const ok = [[0, 0], [1, 2]];
  assert.equal(orderedCurve(ok), ok);
});

test('Wirklich verpasster Bezug: Eintrag ohne Werte eines schon protokollierten Bezugs', () => {
  const m = machine();
  m._checkCounter(10);
  m.state.counters = { extractions: 10 };
  m._applyLive(diag(1));
  m._applyLive(diag(3, 1000));
  m._applyLive(diag(4, 27000, { PU_LOADCELL_VOLUME: 36 }));
  m._checkCounter(11);
  m._checkCounter(12, '42'); // Zähler steigt, ohne dass ein Bezug live zu sehen war
  const [missed, live] = m.history.data.shots;
  assert.equal(m.history.data.shots.length, 2);
  assert.equal(live.no, 11);
  assert.equal(missed.estimated, true);
  assert.equal(missed.no, 12);
  assert.equal(missed.timeMs, null, 'keine Zeit des vorigen Bezugs übernehmen');
  assert.equal(missed.weight, null);
  assert.equal(missed.volumeMl, null);
});

test('Kurzes Spülen, das die Maschine nicht zählt, verfälscht spätere Abgleiche nicht dauerhaft', () => {
  const m = machine();
  m._checkCounter(5);
  m.state.counters = { extractions: 5 };
  m._applyLive(diag(1));
  m._applyLive(diag(3, 500));
  m._applyLive(diag(1, 1500)); // 1,5 s: wird nicht protokolliert
  assert.equal(m.history.data.shots.length, 0);
  m._liveStarts[0] -= 4 * 60e3; // vier Minuten später …
  m._checkCounter(6); // … ein ungesehener Bezug
  assert.equal(m.history.data.shots.length, 1);
  assert.equal(m.history.data.shots[0].estimated, true);
});

test('Doppelte Einträge aus älteren Versionen werden beim Start zusammengeführt', () => {
  const live = { endedAt: '2026-10-24T12:07:40.000Z', timeMs: 28500, weight: 39.5, no: 354, curve: [[1, 2, 0, 0], [2, 9, 1, 1]] };
  const dup = { endedAt: '2026-10-24T12:08:20.000Z', timeMs: 28500, weight: 39.5, no: 355, estimated: true };
  const older = { endedAt: '2026-10-23T08:00:00.000Z', timeMs: 30000, no: 353 };
  const m = machine([dup, live, older]);
  const shots = m.history.data.shots;
  assert.equal(shots.length, 2);
  assert.ok(shots[0].curve, 'der live erfasste mit Kurve bleibt');
  assert.equal(shots[0].no, 355);
  assert.equal(shots[1].no, 353);
  assert.equal(m.state.lastShot, shots[0]);
  // ein echter nachträglicher Bezug Stunden später bleibt
  const later = { endedAt: '2026-10-24T18:00:00.000Z', timeMs: 28500, no: 356, estimated: true };
  assert.equal(machine([later, live]).history.data.shots.length, 2);
});

test('Kurze Pumpvorgänge kommen nicht ins Protokoll', () => {
  const m = machine();
  m._checkCounter(400);
  m.state.counters = { extractions: 400 };
  // Rückspülen von Hand: 8 s, zählt nicht
  m._applyLive(diag(1));
  m._applyLive(diag(3, 1000));
  m._applyLive(diag(1, 8000));
  m._checkCounter(401); // der Zähler zählt ihn mit, das ergibt keinen „verpassten“ Eintrag
  assert.equal(m.history.data.shots.length, 0);
  // Echter Bezug zählt
  m._applyLive(diag(3, 1000));
  m._applyLive(diag(1, 27000));
  assert.equal(m.history.data.shots.length, 1);
});

test('Alte zu kurze Einträge ohne Notizen werden aufgeräumt', () => {
  const m = machine([
    { id: 'a', endedAt: '2026-10-30T15:10:00.000Z', timeMs: 6300 },
    { id: 'b', endedAt: '2026-10-30T15:09:00.000Z', timeMs: 5500, notes: { text: 'behalten' } },
    { id: 'c', endedAt: '2026-10-30T08:00:00.000Z', timeMs: 28000 },
  ]);
  assert.deepEqual(m.history.data.shots.map((s) => s.id), ['b', 'c']);
});

test('Mindestdauer einstellbar: kürzere Bezüge werden weder protokolliert noch gelistet', () => {
  const m = machine([
    { id: 'kurz', endedAt: '2026-11-01T08:00:00.000Z', timeMs: 16000 },
    { id: 'lang', endedAt: '2026-11-01T07:00:00.000Z', timeMs: 28000 },
    { id: 'notiert', endedAt: '2026-11-01T06:00:00.000Z', timeMs: 17000, notes: { rating: 4 } },
  ]);
  assert.equal(m.shotSettings().minShotS, 15);
  assert.equal(m.shots(10).length, 3);
  m.setShotSettings({ minShotS: 20 });
  assert.deepEqual(m.shots(10).map((s) => s.id), ['lang', 'notiert'], 'zu kurz ausgeblendet, bewertete bleiben');
  assert.equal(m.history.data.shots.length, 3, 'nichts gelöscht');
  assert.equal(m.state.lastShot.id, 'lang');
  // Neuer Bezug mit 18 s: unter 20 s → nicht protokolliert
  m._checkCounter(1);
  m.state.counters = { extractions: 1 };
  m._applyLive(diag(1));
  m._applyLive(diag(3, 1000));
  m._applyLive(diag(1, 18000));
  assert.equal(m.history.data.shots.length, 3);
  // Mindestdauer 10 s: ein 12-s-Bezug kommt ins Protokoll
  m.setShotSettings({ minShotS: 10 });
  m._applyLive(diag(3, 1000));
  m._applyLive(diag(1, 12000));
  assert.equal(m.history.data.shots.length, 4);
  assert.throws(() => m.setShotSettings({ minShotS: 99 }), /zwischen/);
  // Standard-Dosis: wird neuen Bezügen mitgegeben, Mindestdauer bleibt
  assert.ok(m.history.data.shots.every((x) => x.doseDefaultG == null));
  m.setShotSettings({ defaultDoseG: 18 });
  assert.equal(m.shotSettings().defaultDoseG, 18);
  assert.ok(m.history.data.shots.every((x) => x.doseDefaultG === 18), 'bisherige Bezüge ohne Dosis bekommen die Standard-Dosis');
  assert.equal(m.shotSettings().minShotS, 10);
  m._applyLive(diag(3, 1000));
  m._applyLive(diag(1, 15000));
  const last = m.history.data.shots[0];
  assert.equal(last.doseDefaultG, 18);
  assert.equal(last.brewMs, 15000, 'ohne Vorbrühen: Bezugszeit = Gesamtzeit');
  // Nachträglich über den Zähler erfasster Bezug bekommt sie ebenfalls
  m._checkCounter(9);
  assert.equal(m.history.data.shots[0].estimated, true);
  assert.equal(m.history.data.shots[0].doseDefaultG, 18);
  assert.throws(() => m.setShotSettings({ defaultDoseG: 99 }), /Standard-Dosis/);
  m.setShotSettings({ defaultDoseG: null });
  assert.equal(m.shotSettings().defaultDoseG, null);
});

test('Angezeigte Zeit: global und je Tab, im Zustand für App und Widgets, Tipp nach dem Tab Bezüge', () => {
  const m = machine([{ id: 'v', endedAt: '2026-11-01T08:00:00.000Z', timeMs: 24400, preinfusionMs: 7100, brewMs: 17300, weight: 36, dose: { g: 18 } }]);
  assert.deepEqual(m.shotSettings().shotTime, { all: 'total', home: null, shots: null }, 'ab Werk Gesamtzeit wie der Timer der Xenia');
  assert.deepEqual(m.snapshot().shotTime, { all: 'total', home: null, shots: null });
  assert.equal(m.shotDetail('v').advice, null, '24,4 s gesamt: kein Zeit-Tipp');
  const r = m.setShotSettings({ shotTime: { all: 'total', home: null, shots: 'brew' } });
  assert.deepEqual(r.shotTime, { all: 'total', home: null, shots: 'brew' });
  assert.equal(m.shotDetail('v').advice.dir, 'finer', '17,3 s ohne Vorbrühen: zu schnell');
  assert.match(m.shotDetail('v').advice.text, /17,3 s/);
  assert.throws(() => m.setShotSettings({ shotTime: { all: null } }), /angezeigte Zeit/);
  assert.throws(() => m.setShotSettings({ shotTime: { all: 'total', home: 'egal' } }), /angezeigte Zeit/);
  m.setShotSettings({ minShotS: 12 });
  assert.equal(m.shotSettings().shotTime.shots, 'brew', 'andere Einstellungen lassen die Zeit-Wahl stehen');
});

test('Ausbeute: Bluetooth-Waage der DBL (SCALE_WEIGHT) und Waage, die am Ende schon zurücksetzt', async () => {
  const { normalizeLive } = await import('../web/shared/machine-api.js');
  // interne Waage fehlt (0), die Bluetooth-Waage misst
  assert.equal(normalizeLive({ PU_SENS_SCALE_VOLUME: 0, SCALE_WEIGHT: 36.4 }).PU_LOADCELL_VOLUME, 36.4);
  assert.equal(normalizeLive({ PU_SENS_SCALE_VOLUME: 0, SCALE_WEIGHT: 0 }).PU_LOADCELL_VOLUME, 0);
  assert.equal(normalizeLive({ PU_LOADCELL_VOLUME: 20, SCALE_WEIGHT: 0 }).PU_LOADCELL_VOLUME, 20);
  // Waage steht nach dem Bezug schon wieder auf 0: der höchste Wert während des Bezugs zählt
  const m = machine();
  m._applyLive(diag(1));
  m._applyLive(diag(3, 1000, { PU_LOADCELL_VOLUME: 0 }));
  m._applyLive(diag(3, 12000, { PU_LOADCELL_VOLUME: 18 }));
  m._applyLive(diag(3, 26000, { PU_LOADCELL_VOLUME: 37.2 }));
  m._applyLive(diag(1, 26000, { PU_LOADCELL_VOLUME: 0 }));
  assert.equal(m.history.data.shots[0].weight, 37.2);
});

test('Nachtropfen: Ausbeute wächst nach dem Pumpenstopp weiter, „Bezug fertig“ kommt mit dem Endgewicht', () => {
  const m = machine();
  const events = [];
  m.on('event', (e) => events.push(e));
  m._applyLive(diag(1));
  m._applyLive(diag(3, 1000, { PU_LOADCELL_VOLUME: 0 }));
  m._applyLive(diag(3, 14000, { PU_LOADCELL_VOLUME: 12 }));
  m._applyLive(diag(3, 25000, { PU_LOADCELL_VOLUME: 35.9 }));
  m._applyLive(diag(4, 25300, { PU_LOADCELL_VOLUME: 35.9 }));
  const shot = m.history.data.shots[0];
  assert.equal(shot.weight, 35.9);
  assert.ok(m._drip, 'wartet auf das Nachtropfen');
  assert.equal(m._interval(), m.shotPollMs, 'währenddessen schnell abfragen');
  assert.equal(events.filter((e) => e.topic === 'shot').length, 0, 'noch keine Meldung');
  m._applyLive(diag(4, 25300, { PU_LOADCELL_VOLUME: 38.1 }));
  m._applyLive(diag(1, 25300, { PU_LOADCELL_VOLUME: 39.8 }));
  m._applyLive(diag(1, 25300, { PU_LOADCELL_VOLUME: 39.7 })); // Rauschen
  assert.equal(shot.weight, 39.8);
  assert.equal(m.state.lastShot.weight, 39.8, 'auch der letzte Bezug im Zustand');
  assert.equal(events.filter((e) => e.topic === 'shot').length, 0);
  m._drip.changedAt -= DRIP.quietMs; // Gewicht steht still
  m._applyLive(diag(1, 25300, { PU_LOADCELL_VOLUME: 39.8 }));
  assert.equal(m._drip, null);
  const done = events.filter((e) => e.topic === 'shot');
  assert.equal(done.length, 1);
  assert.match(done[0].body, /39,8 g/);
  assert.equal(shotMetrics(shot).yieldG, 39.8, 'Kennzahlen nehmen das Endgewicht, nicht nur die Kurve');
});

test('Nachtropfen endet sofort: Tasse abgenommen, neuer Bezug, keine Waage', () => {
  const run = (m, end = 30) => {
    m._applyLive(diag(1));
    m._applyLive(diag(3, 1000, { PU_LOADCELL_VOLUME: 0 }));
    m._applyLive(diag(3, 20000, { PU_LOADCELL_VOLUME: end ? end - 2 : 0 }));
    m._applyLive(diag(1, 20000, { PU_LOADCELL_VOLUME: end }));
  };
  let m = machine();
  let events = [];
  m.on('event', (e) => events.push(e.topic));
  run(m);
  m._applyLive(diag(1, 20000, { PU_LOADCELL_VOLUME: 32 }));
  m._applyLive(diag(1, 20000, { PU_LOADCELL_VOLUME: 0.4 })); // Tasse weg
  assert.equal(m._drip, null);
  assert.equal(m.history.data.shots[0].weight, 32);
  assert.deepEqual(events.filter((e) => e === 'shot'), ['shot']);

  m = machine();
  events = [];
  m.on('event', (e) => events.push(e.topic));
  run(m);
  m._applyLive(diag(3, 500, { PU_LOADCELL_VOLUME: 0 })); // gleich der nächste Bezug
  assert.equal(m._drip, null);
  assert.equal(m.history.data.shots[0].weight, 30);
  assert.equal(events.filter((e) => e === 'shot').length, 1);

  m = machine();
  events = [];
  m.on('event', (e) => events.push(e.topic));
  run(m, 0);
  assert.ok(!m._drip, 'ohne Waage nichts abzuwarten');
  assert.equal(events.filter((e) => e === 'shot').length, 1);

  m = machine();
  events = [];
  m.on('event', (e) => events.push(e.topic));
  run(m);
  m._drip.until = Date.now() - 1; // tropft und tropft: spätestens nach DRIP.maxMs
  m._applyLive(diag(1, 20000, { PU_LOADCELL_VOLUME: 31 }));
  assert.equal(m._drip, null);
  assert.equal(m.history.data.shots[0].weight, 31);
});

test('Abfrage beim Bezug einstellbar', () => {
  const m = machine();
  const st = m.shotSettings();
  assert.equal(st.shotPollMs, DEFAULTS.machine.pollActiveMs, 'ab Werk wie der Server');
  assert.equal(st.defaultShotPollMs, DEFAULTS.machine.pollActiveMs);
  assert.equal(m.setShotSettings({ shotPollMs: 150 }).shotPollMs, 150);
  m.state.shot.running = true;
  assert.equal(m._interval(), 150);
  m.state.shot.running = false;
  assert.throws(() => m.setShotSettings({ shotPollMs: 20 }), /zwischen 100 und 1000 ms/);
  assert.throws(() => m.setShotSettings({ shotPollMs: 'schnell' }), /zwischen 100 und 1000 ms/);
  m.setShotSettings({ minShotS: 10 });
  assert.equal(m.shotPollMs, 150, 'andere Einstellungen lassen den Takt stehen');
  assert.equal(m.setShotSettings({ shotPollMs: null }).shotPollMs, DEFAULTS.machine.pollActiveMs, 'null = Standard');
});

test('Gewichtslinie ohne Treppen, Kurve ausdünnen', () => {
  // Waage meldet alle ~2 s: Treppe mit Halt vor dem ersten Tropfen und am Ende
  const c = [[0, 0, 0], [4, 9, 0], [8, 9, 0], [8.5, 9, 6], [9, 9, 6], [10, 9, 6], [10.5, 9, 12], [11, 9, 12], [12.5, 9, 18], [13, 9, 18], [17, 0, 18]];
  assert.deepEqual(weightLine(c), [[0, 0], [8, 0], [8.5, 6], [10.5, 12], [12.5, 18], [17, 18]]);
  assert.deepEqual(weightLine(c.slice(0, -1), { live: true }), [[0, 0], [8, 0], [8.5, 6], [10.5, 12], [12.5, 18]], 'live endet am letzten neuen Wert');
  assert.deepEqual(weightLine([[0, 0, null], [1, 2, null]]), []);
  const long = Array.from({ length: 1000 }, (_, i) => [i / 10, 9, i / 20]);
  const thin = thinCurve(long, 300);
  assert.equal(thin.length, 300);
  assert.equal(thin[0], long[0]);
  assert.equal(thin.at(-1), long.at(-1), 'Ende des Bezugs bleibt');
  assert.equal(thinCurve(c, 300), c);
});

test('Nachtropf-Lernen: Taste erkennen, Tasse gegen Ziel, neues Ziel', () => {
  const targets = { single: 18, double: 40 };
  assert.equal(cupSize({ script: { id: 8 }, weight: 30 }, targets), 'double', 'Skript 8 = Doppelt');
  assert.equal(cupSize({ script: { id: 7 }, weight: 30 }, targets), 'single');
  assert.equal(cupSize({ script: { id: 31 }, weight: 40 }, targets), null, 'eigenes Skript stoppt nicht über das Ziel');
  assert.equal(cupSize({ weight: 41.3 }, targets), 'double', 'Taste an der Maschine: Ziel nahe der Ausbeute');
  assert.equal(cupSize({ weight: 19.5 }, targets), 'single');
  assert.equal(cupSize({ weight: 29 }, targets), null, 'weit weg von beiden Zielen');
  const now = Date.parse('2026-12-09T12:00:00Z');
  const shot = (weight, dripG, ago = 1, targetG = 40) => ({ weight, dripG, endedAt: new Date(now - ago * 3600e3).toISOString(), cup: { size: 'double', targetG } });
  const shots = [shot(42.4, 3.4), shot(41.8, 3.0), shot(42.1, 3.2), shot(35, 0, 1, 44)];
  const a = cupAdvice(shots, { size: 'double', targetG: 40, now });
  assert.deepEqual(a, { size: 'double', targetG: 40, cupG: 40, n: 3, meanG: 42.1, dripG: 3.2, suggestG: 38 });
  assert.equal(cupAdvice(shots.slice(0, 2), { size: 'double', targetG: 40, now }), null, `erst ab ${CUP.minShots} Bezügen`);
  // Nach dem Senken auf 38 g zählt die gewünschte Tasse (40 g), nicht das neue Ziel
  const after = [38, 39.6, 40.3, 40.1].map((w) => shot(w, 2, 1, 38));
  assert.equal(cupAdvice(after, { size: 'double', targetG: 38, cup: { cupG: 40, targetG: 38 }, now }).suggestG, null, 'passt jetzt');
  const old = [shot(42.4, 3, 24 * (CUP.days + 1)), shot(42, 3, 24 * (CUP.days + 2)), shot(42, 3, 24 * (CUP.days + 3))];
  assert.equal(cupAdvice(old, { size: 'double', targetG: 40, now }), null, 'zu alte Bezüge zählen nicht');
  const fixed = [shot(42, 3), shot(42, 3), { ...shot(42, 3), notes: { yieldG: 40 } }];
  assert.equal(cupAdvice(fixed, { size: 'double', targetG: 40, now }).meanG, 41.3, 'korrigierte Ausbeute zählt');
});

test('Nachtropf-Lernen in der Maschine: Ziel am Bezug, Hinweis, Ziel übernehmen', async () => {
  const m = machine();
  const writes = [];
  let targets = { singleDoseG: 18, doubleDoseG: 40 };
  m.switches = async () => (m.state.switches = { ...targets });
  m.setSwitches = async (b) => { writes.push(b); targets = { ...targets, ...b }; return { ok: true }; };
  for (let i = 0; i < 3; i++) {
    m._applyLive(diag(1));
    m._applyLive(diag(3, 1000, { PU_LOADCELL_VOLUME: 0 }));
    m._applyLive(diag(3, 25000, { PU_LOADCELL_VOLUME: 38.2 }));
    m._applyLive(diag(4, 25300, { PU_LOADCELL_VOLUME: 38.2 }));
    m._applyLive(diag(1, 25300, { PU_LOADCELL_VOLUME: 42.2 }));
    m._drip.changedAt -= DRIP.quietMs;
    m._applyLive(diag(1, 25300, { PU_LOADCELL_VOLUME: 42.2 }));
    await new Promise((r) => setImmediate(r));
  }
  const shot = m.history.data.shots[0];
  assert.deepEqual(shot.cup, { size: 'double', targetG: 40 });
  assert.equal(shot.dripG, 4);
  const a = await m.cupAdvice(shot);
  assert.equal(a.suggestG, 38);
  assert.equal(a.meanG, 42.2);
  await assert.rejects(m.setCupTarget({ size: 'triple', targetG: 38, cupG: 40 }), /Taste/);
  await assert.rejects(m.setCupTarget({ size: 'double', targetG: 0, cupG: 40 }), /zwischen 1 und 199/);
  assert.deepEqual(await m.setCupTarget({ size: 'double', targetG: 38, cupG: 40 }), { ok: true, size: 'double', targetG: 38, cupG: 40 });
  assert.deepEqual(writes, [{ doubleDoseG: 38 }]);
  assert.deepEqual(m.history.data.settings.cup.double, { cupG: 40, targetG: 38 });
  assert.equal(await m.cupAdvice(shot), null, 'Ziel geändert: alte Bezüge geben keinen Hinweis mehr');
});

test('Bohnen: Vorrat, Röstdatum, Foto', () => {
  const at = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const m = machine([
    { id: 'c', endedAt: at(1), timeMs: 28000, notes: { bean: 'Kenia' } }, // ohne Dosis: Schnitt der Bohne
    { id: 'b', endedAt: at(2), timeMs: 28000, dose: { g: 18 }, notes: { bean: 'Kenia' } },
    { id: 'a', endedAt: at(30), timeMs: 28000, dose: { g: 18 }, notes: { bean: 'Kenia' } }, // vor der Packung
  ]);
  m.saveBean({ name: 'Kenia', roaster: 'Röst & Co', roastedAt: '2026-11-30', stockG: 250 });
  let b = m.listBeans()[0];
  assert.equal(b.roastedAt, '2026-11-30');
  assert.equal(b.stockG, 250);
  assert.equal(b.stock.shots, 0, 'Bezüge vor der Packung zählen nicht');
  const kenia = m.history.data.beans.find((x) => x.name === 'Kenia');
  kenia.stockAt = at(3);
  b = m.listBeans()[0];
  assert.deepEqual(b.stock, { usedG: 36, restG: 214, shots: 2, leftShots: 11, low: false });
  // Packungsgröße ändern: Zähler bleibt; neue Packung (refill) setzt ihn zurück
  const since = kenia.stockAt;
  m.saveBean({ name: 'Kenia', stockG: 500 });
  assert.equal(kenia.stockAt, since);
  assert.equal(m.listBeans()[0].stock.restG, 464);
  m.saveBean({ name: 'Kenia', stockG: 250, refill: true });
  assert.equal(m.listBeans()[0].stock.shots, 0);
  assert.equal(m.listBeans()[0].stock.restG, 250);
  assert.throws(() => m.saveBean({ name: 'Kenia', stockG: 0 }), /zwischen 1 und 5000 g/);
  assert.throws(() => m.saveBean({ name: 'Kenia', roastedAt: '2099-01-01' }), /Röstdatum/);
  assert.throws(() => m.saveBean({ name: 'Kenia', roastedAt: '30.11.2026' }), /Röstdatum/);
  assert.throws(() => m.saveBean({ name: 'Kenia', photo: 'javascript:alert(1)' }), /Foto/);
  assert.throws(() => m.saveBean({ name: 'Kenia', photo: `data:image/jpeg;base64,${'A'.repeat(70000)}` }), /Foto/);
  m.saveBean({ name: 'Kenia', photo: 'data:image/jpeg;base64,AAAA' });
  assert.equal(m.listBeans()[0].photo, 'data:image/jpeg;base64,AAAA');
  assert.equal(m.shotDetail('b').beans[0].photo, undefined, 'Detailansicht ohne Fotos');
  m.saveBean({ name: 'Kenya AA', rename: 'Kenia' });
  assert.equal(m.listBeans()[0].photo, 'data:image/jpeg;base64,AAAA', 'Umbenennen behält Foto und Vorrat');
  assert.equal(m.listBeans()[0].stockG, 250);
  assert.equal(m.listBeans()[0].active, true, 'Umbenennen behält die aktive Bohne');
  m.saveBean({ name: 'Kenya AA', photo: null, stockG: null, roastedAt: '' });
  assert.deepEqual(Object.keys(m.history.data.beans.find((x) => x.name === 'Kenya AA')).sort(), ['name', 'roaster']);
});

test('Kaffeeregal: Nachfüllen, Rest korrigieren, Rezept', () => {
  const at = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const m = machine([{ id: 'a', endedAt: at(1), timeMs: 28000, dose: { g: 18 }, notes: { bean: 'Kenia' } }]);
  m.saveBean({ name: 'Kenia', stockG: 250 });
  const kenia = m.history.data.beans.find((x) => x.name === 'Kenia');
  kenia.stockAt = at(2);
  assert.equal(m.listBeans()[0].stock.restG, 232);
  m.saveBean({ name: 'Kenia', addG: 250 });
  assert.equal(kenia.baseG, 482, 'Nachfüllen: Rest + neue Menge');
  assert.equal(m.listBeans()[0].stock.restG, 482, 'ab jetzt gezählt');
  assert.equal(kenia.stockG, 250, 'Packungsgröße bleibt');
  m.saveBean({ name: 'Kenia', restG: 120 });
  assert.equal(m.listBeans()[0].stock.restG, 120, 'Rest korrigiert');
  assert.throws(() => m.saveBean({ name: 'Kenia', restG: -1 }), /zwischen 0 und 5000 g/);
  m.saveBean({ name: 'Kenia', refill: true });
  assert.equal(kenia.baseG, undefined, 'neue Packung: wieder voll');
  assert.equal(m.listBeans()[0].stock.restG, 250);
  // Rest ohne Packung startet den Vorrat
  m.saveBean({ name: 'Brasil', restG: 300 });
  assert.equal(m.listBeans().find((x) => x.name === 'Brasil').stock.restG, 300);
  // Rezept
  m.saveBean({ name: 'Kenia', recipe: { doseG: '18.25', targetG: 36.4, tempC: 93.04, grind: ' 250 ' } });
  assert.deepEqual(kenia.recipe, { doseG: 18.3, targetG: 36, tempC: 93, grind: '250' });
  assert.throws(() => m.saveBean({ name: 'Kenia', recipe: { tempC: 120 } }), /60 und 96/);
  assert.throws(() => m.saveBean({ name: 'Kenia', recipe: { doseG: 50 } }), /3 bis 40/);
  assert.throws(() => m.saveBean({ name: 'Kenia', recipe: 'x' }), /Rezept/);
  m.saveBean({ name: 'Kenia', recipe: { doseG: '', grind: '' } });
  assert.equal(kenia.recipe, undefined, 'leeres Rezept löscht');
});

test('Kaffeeregal: aktive Bohne zieht ab, Rezept an die Maschine', async () => {
  const m = machine();
  const writes = [];
  m.switches = async () => ({});
  m.setSwitches = async (b) => { writes.push(['switches', b]); return { ok: true, applied: true }; };
  m.setTemperature = async (g) => { writes.push(['temp', g]); throw new Error('Maschine offline'); };
  m.saveBean({ name: 'Kenia', stockG: 250, recipe: { doseG: 17, targetG: 36, tempC: 93, grind: '250' } });
  m.saveBean({ name: 'Brasil', stockG: 500 });
  assert.equal(m.listBeans().some((b) => b.active), false, 'ohne Bezüge keine aktive');
  const r = await m.setActiveBean('Kenia');
  assert.deepEqual(writes, [['switches', { doubleDoseG: 36 }], ['temp', 93]]);
  assert.deepEqual(r.recipe, { applied: ['targetG'], failed: [{ part: 'tempC', error: 'Maschine offline' }] });
  assert.equal(r.beans.find((b) => b.name === 'Kenia').active, true);
  // Neuer Bezug trägt die aktive Bohne und die Dosis ihres Rezepts
  m._log({ id: 'x', endedAt: new Date().toISOString(), timeMs: 28000 });
  const shot = m.history.data.shots[0];
  assert.equal(shot.notes.bean, 'Kenia');
  assert.equal(shot.doseDefaultG, 17);
  assert.deepEqual(m.listBeans().find((b) => b.name === 'Kenia').stock, { usedG: 17, restG: 233, shots: 1, leftShots: 13, low: false });
  // Nur die eingetragene Bohne hält einen kurzen Bezug nicht in der Liste
  m._log({ id: 'y', endedAt: new Date().toISOString(), timeMs: 4000 });
  assert.equal(m.history.data.shots[0].notes.bean, 'Kenia');
  assert.equal(m.listedShots().some((s) => s.id === 'y'), false);
  // Ohne Übertragen und ohne aktive Bohne
  writes.length = 0;
  assert.equal((await m.setActiveBean('Brasil', { apply: false })).recipe, null);
  assert.equal((await m.setActiveBean(null)).beans.some((b) => b.active), false);
  assert.deepEqual(writes, []);
  m._log({ id: 'z', endedAt: new Date().toISOString(), timeMs: 28000 });
  assert.equal(m.history.data.shots[0].notes, undefined, 'keine aktive: keine Bohne');
  await assert.rejects(m.setActiveBean('Gibt es nicht'), /nicht gefunden/);
  await m.setActiveBean('Kenia', { apply: false });
  m.deleteBean('Kenia');
  assert.equal(m.history.data.activeBean, null, 'entfernt: keine aktive mehr');
});

test('Kaffeeregal: Druckprofil im Rezept, Grind-by-Sync, Referenz-Bezug', async () => {
  const m = machine();
  m.switches = async () => ({});
  m.setSwitches = async () => ({ ok: true, applied: true });
  m.setTemperature = async () => ({ ok: true });
  let machineScripts = [{ id: 12, title: 'Blooming' }, { id: 15, title: 'Slayer' }];
  m.scripts = async () => machineScripts;
  // Profil: Nummer 10–199, Titel bleibt; nur der Titel reicht auch (Rezept aus einem GbS-Bezug)
  assert.throws(() => m.saveBean({ name: 'Kenia', recipe: { scriptId: 8 } }), /Skript-Nummer 10 bis 199/);
  m.saveBean({ name: 'Kenia', recipe: { targetG: 36, scriptId: 12, scriptTitle: 'Blooming' } });
  m.saveBean({ name: 'Brasil', recipe: { scriptTitle: 'Slayer' } });
  assert.deepEqual(m.listBeans().find((b) => b.name === 'Brasil').recipe, { scriptTitle: 'Slayer' });
  // Ohne Grind-by-Sync bleibt das Profil im Rezept (Profil starten), übertragen wird es nicht
  assert.deepEqual((await m.setActiveBean('Kenia')).recipe, { applied: ['targetG'], failed: [] });
  const chosen = [];
  let gbsOn = true;
  m.profileTarget = { available: () => gbsOn, apply: async (id) => { chosen.push(id); } };
  assert.deepEqual((await m.setActiveBean('Kenia')).recipe, { applied: ['targetG', 'scriptId'], failed: [] });
  assert.deepEqual((await m.setActiveBean('Brasil')).recipe, { applied: ['scriptId'], failed: [] });
  assert.deepEqual(chosen, [12, 15], 'nur Titel: über den Titel gefunden');
  // Neu importiert unter anderer Nummer: über den Titel finden und im Rezept nachziehen
  machineScripts = [{ id: 12, title: 'Turbo' }, { id: 21, title: 'Blooming' }];
  await m.setActiveBean('Kenia');
  assert.equal(chosen.at(-1), 21);
  assert.equal(m.listBeans().find((b) => b.name === 'Kenia').recipe.scriptId, 21);
  machineScripts = [];
  const gone = await m.setActiveBean('Kenia');
  assert.deepEqual(gone.recipe.failed, [{ part: 'scriptId', error: 'Profil „Blooming“ ist nicht mehr auf der Maschine' }]);
  gbsOn = false;

  // Referenz je Bohne: der neueste markierte mit Kurve; Sollwert statt gemessener Temperatur, GbS-Profil über den Titel
  const curve = [[0, 0, 0], [5, 9, 1], [28, 9, 36]];
  const at = (min) => new Date(Date.now() - min * 60e3).toISOString();
  m._log({ id: 'r1', endedAt: at(30), timeMs: 28000, weight: 36, groupTemp: 91.2, groupSet: 93, curve, cup: { size: 'double', targetG: 36 },
    script: { id: 31, title: 'GbS: Blooming' }, notes: { bean: 'Kenia', reference: true, grind: '240' }, dose: { g: 18 } });
  m._log({ id: 'r2', endedAt: at(10), timeMs: 30000, weight: 38, curve, notes: { bean: 'Kenia' } });
  m._log({ id: 'b1', endedAt: at(5), timeMs: 25000, weight: 40, script: { id: 8, title: 'Doppelt' }, notes: { bean: 'Brasil', reference: true } });
  const beans = m.listBeans({ refs: true });
  const ref = beans.find((b) => b.name === 'Kenia').reference;
  assert.equal(ref.id, 'r1');
  assert.deepEqual({ size: ref.size, doseG: ref.doseG, yieldG: ref.yieldG, targetG: ref.targetG, tempC: ref.tempC, grind: ref.grind, scriptId: ref.scriptId, scriptTitle: ref.scriptTitle },
    { size: 'double', doseG: 18, yieldG: 36, targetG: 36, tempC: 93, grind: '240', scriptId: null, scriptTitle: 'Blooming' });
  assert.equal(ref.curve.length, 3);
  const b1 = beans.find((b) => b.name === 'Brasil').reference;
  assert.deepEqual([b1.scriptId, b1.scriptTitle, b1.curve, b1.tempC], [null, null, null, null], 'eingebautes Skript ist kein Profil');
  assert.equal(m.listBeans().find((b) => b.name === 'Kenia').reference, undefined, 'ohne refs keine Referenz');
  assert.equal(m.activeBean().name, 'Kenia');
  assert.equal(m.activeBean().reference.id, 'r1');
  assert.equal(m.activeBean().photo, undefined);

  // Referenz-Bezüge behalten ihre Kurve, auch wenn sie aus den neuesten 100 rutschen
  for (let i = 0; i < 101; i++) m._log({ id: `n${i}`, endedAt: at(1), timeMs: 28000, curve });
  const kept = m.history.data.shots;
  assert.equal(kept.find((s) => s.id === 'r1').curve.length, 3);
  assert.equal(kept.find((s) => s.id === 'r2').curve, undefined);
});

test('Kaffeeregal: Einfach und Doppelt, Profil mit Stopp am Zielgewicht, Plausibilität', async () => {
  const m = machine();
  const writes = [];
  m.switches = async () => ({});
  m.setSwitches = async (b) => { writes.push(b); return { ok: true }; };
  m.saveBean({ name: 'Kenia', recipe: { singleDoseG: 9, singleG: 19, doseG: 18, targetG: 38, scriptId: 15, scriptTitle: 'Slayer' } });
  const r = await m.setActiveBean('Kenia');
  assert.deepEqual(writes, [{ singleDoseG: 19, doubleDoseG: 38 }], 'beide Tasten in einem Aufruf');
  assert.deepEqual(r.recipe, { applied: ['singleG', 'targetG'], failed: [] });
  assert.deepEqual([m.recipeTarget('single'), m.recipeTarget('double'), m.recipeTarget(undefined)], [19, 38, null]);
  // Dosis je Größe: Taste, sonst Gewicht nahe am Zielgewicht, sonst Doppelt
  const now = new Date().toISOString();
  const dose = (shot) => { m._log({ endedAt: now, timeMs: 25000, ...shot }); return m.history.data.shots[0].doseDefaultG; };
  assert.deepEqual([dose({ id: 'a', script: { id: 7 } }), dose({ id: 'b', script: { id: 8 } }), dose({ id: 'c', weight: 20 }), dose({ id: 'd', weight: 37 }), dose({ id: 'e' })],
    [9, 18, 9, 18, 18]);

  // Profil starten: Kopie mit Stopp bei 38 g im Hilfsskript, das Profil selbst bleibt
  const scripts = [{ id: 15, title: 'Slayer' }];
  m.scripts = async () => scripts;
  m.readScript = async (id) => ({ id, title: 'Slayer', steps: [{ op: 13, args: [] }, { op: 4, args: [6, 20] }, { op: 27, args: [50] }, { op: 6, args: [] }] });
  const written = [];
  m.writeScript = async ({ id, name, instruction }) => {
    written.push({ id, name, instruction });
    if (id === undefined) scripts.push({ id: 40, title: name });
    return { ok: true };
  };
  const executed = [];
  m.client = { post: async (p, b) => { executed.push([p, b]); return {}; } };
  assert.deepEqual(await m.startBeanProfile(), { ok: true, id: 15, title: 'Slayer', stopG: 38 });
  assert.deepEqual(written, [{ id: undefined, name: 'Xenios Rezept', instruction: '1;13;4 6000 20000;4 6000 30000;27 38;6;7;' }]);
  assert.deepEqual(executed, [['/api/v2/scripts/execute', { ID: 40 }]]);
  assert.deepEqual(m._pendingScript.profile, { id: 15, title: 'Slayer' });
  await m.startBeanProfile();
  assert.equal(written.length, 1, 'unverändert: nicht neu geschrieben');
  // Ohne Zielgewicht Doppelt läuft das Profil selbst; ohne Profil gibt es nichts zu starten
  const ran = [];
  m.runScript = async (id) => { ran.push(id); return { ok: true }; };
  m.saveBean({ name: 'Kenia', recipe: { singleG: 19, scriptId: 15, scriptTitle: 'Slayer' } });
  assert.deepEqual(await m.startBeanProfile(), { ok: true, id: 15, stopG: null });
  assert.deepEqual(ran, [15]);
  m.saveBean({ name: 'Kenia', recipe: { doseG: 18 } });
  await assert.rejects(m.startBeanProfile(), /kein Druckprofil/);

  // Referenz aus einer Kopie (Hilfsskript): Profil und Größe des Bezugs
  m._log({ id: 'ref', endedAt: now, timeMs: 27000, weight: 19, curve: [[0, 0, 0], [27, 9, 19]], cup: { size: 'single', targetG: 19 },
    script: { id: 40, title: 'Slayer', profile: { id: 15, title: 'Slayer' } }, notes: { bean: 'Kenia', reference: true } });
  const ref = m.listBeans({ refs: true })[0].reference;
  assert.deepEqual([ref.size, ref.targetG, ref.scriptId, ref.scriptTitle], ['single', 19, 15, 'Slayer']);

  // Plausibilität: nur Hinweise
  assert.deepEqual(recipeWarnings({ singleDoseG: 9, singleG: 19, doseG: 18, targetG: 38, tempC: 93 }), []);
  assert.deepEqual(recipeWarnings({ doseG: 18, targetG: 80 }), [{ key: 'ratio', size: 'double', ratio: 4.4 }]);
  assert.deepEqual(recipeWarnings({ singleDoseG: 10, singleG: 9 }), [{ key: 'ratio', size: 'single', ratio: 0.9 }]);
  assert.deepEqual(recipeWarnings({ singleDoseG: 18, doseG: 18, singleG: 40, targetG: 36, tempC: 70 }).map((w) => w.key), ['singleDose', 'singleTarget', 'temp']);
  assert.deepEqual(recipeWarnings(null), []);
});

test('Kaffeeregal: Umstieg übernimmt die zuletzt notierte Bohne als aktive', () => {
  const at = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const shots = [
    { id: 'd', endedAt: at(1), timeMs: 28000, dose: { g: 18 } },
    { id: 'c', endedAt: at(2), timeMs: 28000, dose: { g: 18 }, notes: { bean: 'B' } },
    { id: 'b', endedAt: at(3), timeMs: 28000, dose: { g: 18 } },
    { id: 'a', endedAt: at(5), timeMs: 28000, dose: { g: 18 }, notes: { bean: 'A' } },
  ];
  const m = new Machine({ machine: { ...DEFAULTS.machine, url: 'http://127.0.0.1:9' }, features: DEFAULTS.features },
    { history: new MemoryStore({ shots, beans: [{ name: 'A', roaster: '', stockG: 250, stockAt: at(10) }, { name: 'B', roaster: '', stockG: 250, stockAt: at(2.5) }] }) });
  m._stopped = true;
  assert.equal(m.history.data.activeBean, 'B');
  const h = m.history.data.shots;
  assert.equal(h[0].notes.bean, 'B', 'bisher der zuletzt notierten zugerechnet');
  assert.equal(h[2].notes.bean, 'A');
  const list = m.listBeans();
  assert.equal(list.find((b) => b.name === 'A').stock.restG, 214);
  assert.equal(list.find((b) => b.name === 'B').stock.restG, 214);
});

test('Bohnen-Vorrat und Röstalter (Rechnung)', () => {
  const day = 86400e3;
  const now = Date.parse('2026-12-09T12:00:00Z');
  assert.deepEqual(roastAge('2026-12-05', now), { days: 4, state: 'rest' });
  assert.deepEqual(roastAge('2026-11-20', now), { days: 19, state: 'good' });
  assert.equal(roastAge(new Date(now - (ROAST.oldDays + 1) * day).toISOString().slice(0, 10), now).state, 'old');
  assert.equal(roastAge(null, now), null);
  const beans = [{ name: 'A', stockG: 100, stockAt: new Date(now - 10 * day).toISOString() }, { name: 'B', stockG: 250, stockAt: new Date(now - 10 * day).toISOString() }];
  const s = (d, bean, dose) => ({ endedAt: new Date(now - d * day).toISOString(), ...(bean ? { notes: { bean } } : {}), ...(dose ? { dose: { g: dose } } : {}) });
  // neueste zuerst
  const shots = [s(1, 'B', 18), s(2, 'B', 18), s(3, 'A', null), s(4, 'A', 17), s(5, null, 19), s(6, null, 19)];
  const st = beanStock(beans, shots);
  assert.deepEqual(st.B, { usedG: 36, restG: 214, shots: 2, leftShots: 11, low: false });
  assert.deepEqual(st.A, { usedG: 34, restG: 66, shots: 2, leftShots: 3, low: true }, 'ohne Dosis: Schnitt der Bohne; ohne Bohne zählt nicht');
  assert.deepEqual(beanStock([{ name: 'A', stockG: 100, stockAt: beans[0].stockAt }], [s(1, 'A', null)], { defaultDoseG: 18 }).A.usedG, 18, 'sonst Standard-Dosis');
  assert.deepEqual(beanStock([{ name: 'A', stockG: 100, stockAt: beans[0].stockAt, recipe: { doseG: 16 } }], [s(1, 'A', null)], { defaultDoseG: 18 }).A.usedG, 16, 'vorher Dosis des Rezepts');
  assert.deepEqual(beanStock([{ name: 'A', stockG: 100, baseG: 40, stockAt: beans[0].stockAt }], [s(1, 'A', 18)]).A.restG, 22, 'Start: nachgefüllt oder korrigiert');
  assert.deepEqual(beanStock([{ name: 'A' }], shots), {}, 'ohne Packung kein Vorrat');
  assert.equal(beanStock([{ name: 'C', stockG: 100, stockAt: beans[0].stockAt }], [s(1, 'C', null), s(20, 'X', 16)]).C.usedG, 16, 'sonst Schnitt der letzten Bezüge mit Dosis');
});

test('Druckkurve glätten: Stufen des Sensors werden zur Linie, Zittern wird gemittelt', () => {
  // Sensor meldet etwa jede Sekunde neu, abgefragt alle 0,25 s: Treppe 0 → 1 → 2 → 3 bar, ab 4 s 9 bar gehalten
  const c = [];
  for (let i = 0; i < 16; i++) c.push([i * 0.25, Math.floor(i / 4), i / 10]);
  for (let i = 16; i <= 40; i++) c.push([i * 0.25, 9, i / 10]);
  const line = smoothCurve(c, { halfS: 0 });
  assert.notEqual(line, c, 'Kopie');
  assert.equal(c[2][1], 0, 'Original bleibt');
  assert.equal(line[2][1], 0.5, 'zwischen zwei neuen Werten: Linie statt Stufe');
  assert.equal(line[6][1], 1.5);
  assert.equal(line[14][1], 6);
  assert.equal(line[32][1], 9, 'gehaltener Druck bleibt flach');
  assert.deepEqual(line.map((p) => p[2]), c.map((p) => p[2]), 'Gewicht unverändert');
  // Echtes Halten (Vorbrühen 3 s bei 2 bar) bleibt flach bis zum Anstieg
  const pre = [[0, 2], [0.5, 2], [1, 2], [1.5, 2], [2, 2], [2.5, 2], [3, 2], [3.5, 5], [4, 9], [4.5, 9]];
  assert.deepEqual(smoothCurve(pre, { halfS: 0 }).map((p) => p[1]), [2, 2, 2, 2, 2, 2, 2, 5, 9, 9]);
  // Kurze Spitze wird flacher, Punkt ohne Wert bleibt ohne
  const spike = smoothCurve([[0, 9], [0.25, 9.1], [0.5, 8.9], [0.75, 12], [1, 9], [1.25, 9.1], [1.5, 8.9], [2, null]]);
  assert.ok(spike[3][1] < 11 && spike[3][1] > 9);
  assert.equal(spike[7][1], null);
  assert.equal(smoothCurve([[0, 1]]).length, 1);
});
