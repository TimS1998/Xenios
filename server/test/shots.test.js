// Bezugs-Protokoll: Abgleich mit dem Bezugszähler der Maschine (MA_EXTRACTIONS) ohne doppelte Einträge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Machine, DRIP } from '../web/shared/machine-core.js';
import { shotMetrics, weightLine, thinCurve } from '../web/shared/shot-analysis.js';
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
  assert.equal(m.state.lastShot, shots[0]);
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
  assert.equal(m._pollMs(), m.shotPollMs, 'währenddessen schnell abfragen');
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
  assert.equal(m._pollMs(), 150);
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
