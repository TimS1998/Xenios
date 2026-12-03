import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { widgetExtras } from '../src/widget.js';
import { LiveHistory } from '../src/live-history.js';

test('Widget-Daten: Verlauf, letzter Bezug, Tage, Zeiten, Pflege, laufender Bezug', () => {
  const now = Date.parse('2026-11-17T12:00:00');
  const h = new LiveHistory();
  for (let i = 0; i < 180; i++) h.add({ online: true, temp: { group: 90, boiler: 91 }, pressure: { pump: 0, steam: 1.5 } }, now - 15 * 60e3 + i * 5000);
  const curve = [[0, 2, 0], [6, 9, 0.2], [8, 9, 1.4], [30, 9, 36]];
  const shots = [
    { endedAt: new Date(now - 3600e3).toISOString(), timeMs: 30000, weight: 36, curve, doseDefaultG: 18, maxPressure: 9 },
    { endedAt: new Date(now - 86400e3).toISOString(), timeMs: 25000, weight: 40 },
  ];
  const m = { online: true, pressure: { pump: 9, pumpSet: 9 }, scale: { weight: 12.3, rate: 1.5 }, shot: { running: true, timeMs: 14000, curve: [[0, 2, 0], [14, 9, 12.3]], script: { title: 'Einfach' } } };
  const w = widgetExtras({ m, shots, maintenance: { backflush: { due: false, daysSince: 3, intervalDays: 7, lastAt: null } }, history: h, now });
  assert.equal(w.pump, 9);
  assert.equal(w.live.timeS, 14);
  assert.equal(w.live.title, 'Einfach');
  assert.equal(w.lastShot.timeS, 30, 'ab Werk Gesamtzeit');
  assert.equal(w.lastShot.ratio, 2);
  assert.equal(w.days.length, 7);
  assert.equal(w.days[6].count, 1, 'heute ein Bezug');
  assert.equal(w.days[5].count, 1, 'gestern ein Bezug');
  assert.deepEqual(w.times.map((t) => t.s), [25, 30]);
  // global „ohne Vorbrühen“: letzter Bezug, Zeiten und laufender Bezug (noch im Vorbrühen bis 4 bar bei 14 s)
  const wb = widgetExtras({ m: { ...m, shotTime: { all: 'brew', home: 'total' } }, shots, now });
  assert.equal(wb.lastShot.timeS, 24, 'Bezugszeit ohne Vorbrühen');
  assert.deepEqual(wb.times.map((t) => t.s), [25, 24]);
  assert.equal(wb.live.timeS, 0);
  assert.equal(w.care.daysSince, 3);
  assert.equal(w.care.items, undefined, 'ohne Aufgabenliste wie bisher');
  const tasks = [
    { id: 'backflush', name: 'Backflush', on: true, every: 7, unit: 'days', left: 4, due: false, progress: 3 / 7 },
    { id: 'screen', name: 'Duschsieb reinigen', on: true, every: 50, unit: 'shots', left: 0, due: true, progress: 1 },
    { id: 'gasket', name: 'Dichtung tauschen', on: false, every: 365, unit: 'days', left: -3, due: true, progress: 1 },
  ];
  const w2 = widgetExtras({ m, shots, maintenance: { backflush: { due: false, daysSince: 3, intervalDays: 7, lastAt: null }, tasks }, now });
  assert.deepEqual(w2.care.items.map((x) => x.name), ['Duschsieb reinigen', 'Backflush'], 'fällige zuerst, ausgeschaltete nicht');
  assert.deepEqual(w2.care.items[0], { name: 'Duschsieb reinigen', unit: 'shots', every: 50, left: 0, due: true });
  assert.ok(w.history.length >= 119 && w.history.length <= 121, `10 min à 5 s: ${w.history.length}`);
  assert.ok(w.history.every((s) => s[0] <= 0 && s[0] >= -600));
});

test('Verlauf: eingestellte Dauer, Widget nur 10 min, übersteht Neustart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenios-verlauf-'));
  const file = path.join(dir, 'live-history.json');
  try {
    let minutes = 60;
    const now = Date.parse('2026-12-03T12:00:00');
    const m = { online: true, temp: { group: 92.04, boiler: 95 }, pressure: { pump: 0, steam: 1.234 } };
    const h = new LiveHistory({ spanMs: () => minutes * 60e3, file });
    for (let t = now - 90 * 60e3; t <= now; t += 1000) h.add(m, t);
    // alle 5 s ein Wert, nur die letzte Stunde
    assert.equal(h.list(now).length, 721);
    assert.ok(h.list(now)[0][0] >= now - 60 * 60e3);
    assert.deepEqual(h.list(now).at(-1), [now, 92, 95, 0, 1.23]);
    h.add({ online: false }, now + 5000);
    assert.equal(h.samples.length, 721, 'offline: kein Wert');
    // Widget bleibt bei 10 Minuten
    const w = widgetExtras({ m, history: h, now });
    assert.equal(w.history.length, 121);
    assert.deepEqual(w.history.at(-1), [0, 92, 95, 0, 1.23]);
    // Neustart: Datei wird beim Beenden geschrieben und wieder gelesen
    h.flush();
    const again = new LiveHistory({ spanMs: () => minutes * 60e3, file });
    assert.equal(again.list(now).length, 721);
    // kürzere Dauer gilt sofort
    minutes = 10;
    assert.equal(again.list(now).length, 121);
    // Uhr zurückgestellt: Werte „aus der Zukunft“ fallen weg, die Aufzeichnung läuft weiter
    again.add(m, now - 30 * 60e3);
    assert.equal(again.samples.at(-1)[0], now - 30 * 60e3);
    assert.ok(again.samples.every((s) => s[0] <= now - 30 * 60e3));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Verlauf: eingestellter Takt (1 s), Widget bleibt bei etwa einem Wert je 5 s', () => {
  const now = Date.parse('2026-11-17T12:00:00');
  let every = 1000;
  const h = new LiveHistory({ everyMs: () => every });
  const m = { online: true, temp: { group: 90, boiler: 91 }, pressure: { pump: 0, steam: 1.5 } };
  // Abfragen etwa jede Sekunde, mit Schwankung: keiner fällt weg
  let at = now - 10 * 60e3;
  for (let i = 0; i < 600; i++) { h.add(m, at); at += i % 2 ? 950 : 1050; }
  assert.equal(h.samples.length, 600);
  h.add(m, at - 600); // zu dicht am letzten Wert
  assert.equal(h.samples.length, 600);
  const w = widgetExtras({ m, history: h, now: at });
  assert.ok(w.history.length >= 119 && w.history.length <= 122, `Widget: ${w.history.length} Werte`);
  every = 10000;
  h.add(m, at + 5000);
  assert.equal(h.samples.length, 600, 'neuer Takt gilt sofort');
});
