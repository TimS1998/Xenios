// Abfrage der Maschine: ein einzelner Aussetzer gilt noch nicht als offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Machine, XeniaClient, statePollMs } from '../web/shared/machine-core.js';
import { MemoryStore } from '../web/shared/emitter.js';
import { DEFAULTS } from '../src/config.js';
import { setLogLevel } from '../src/log.js';

setLogLevel('error');

test('Erst der zweite Fehlschlag in Folge meldet die Maschine offline', async () => {
  const m = new Machine({ machine: { ...DEFAULTS.machine, url: 'http://127.0.0.1:9' }, features: DEFAULTS.features }, { history: new MemoryStore({ shots: [] }) });
  m._stopped = true; // _loop nur von Hand, nichts neu einplanen
  m._slowAt = Infinity;
  let fail = false;
  m.client = { get: async () => { if (fail) throw new Error('Zeitüberschreitung'); return { MA_STATUS: 0 }; } };
  const poll = async (f) => { fail = f; await m._loop(); return m.state.online; };

  assert.equal(await poll(false), true);
  assert.equal(await poll(true), true, 'ein Aussetzer: noch online');
  assert.equal(await poll(true), false, 'zweiter in Folge: offline');
  assert.match(m.state.error, /Zeitüberschreitung/);
  assert.equal(await poll(true), false, 'bleibt offline');
  assert.equal(await poll(false), true);
  assert.equal(await poll(true), true, 'nach Erfolg wieder ein Aussetzer frei');
  assert.equal(await poll(false), true);
  assert.equal(await poll(true), true);
});

test('Nach dem Einschalten ohne offene App eine Weile schnell abfragen (Widget sieht die Bestätigung)', async () => {
  const m = new Machine({ machine: { ...DEFAULTS.machine, url: 'http://127.0.0.1:9', api: 'classic' }, features: DEFAULTS.features }, { history: new MemoryStore({ shots: [] }) });
  m._stopped = true;
  m.state.status = 0;
  const posts = [];
  m.client = { post: async (p, b) => { posts.push(b.action); return {}; } };
  assert.equal(m._interval(), 10000, 'aus, keine App: selten');
  await m.power('on');
  assert.deepEqual(posts, ['1']);
  assert.equal(m._interval(), DEFAULTS.machine.pollActiveMs, 'nach der Aktion schnell, obwohl noch „aus“ gemeldet');
  m._burstUntil = Date.now() - 1;
  assert.equal(m._interval(), 10000, 'danach wieder selten');
});

test('Pause je Zustand: eigene Wahl gilt immer, automatisch nie seltener als der Verlauf', () => {
  const auto = DEFAULTS.machine;
  const states = [{ open: true, on: true }, { open: true, on: false }, { open: false, on: true }, { open: false, on: false }];
  const all = (cfg, every) => states.map((s) => statePollMs(cfg, s, every));
  assert.deepEqual(all(auto), [300, 2000, 5000, 10000]);
  assert.deepEqual(all(auto, 5000), [300, 2000, 5000, 5000], 'ab Werk');
  assert.deepEqual(all(auto, 1000), [300, 1000, 1000, 1000]);
  const own = { pollActiveMs: 2000, pollIdleMs: 5000, pollBackgroundOnMs: 10000, pollBackgroundMs: 30000 };
  assert.deepEqual(all(own, 1000), [2000, 5000, 10000, 30000]);
});

test('Langer Takt bremst weder Bezug noch Schalten; Paddle und Backflush bremsen die Abfrage', () => {
  const m = new Machine({ machine: { ...DEFAULTS.machine, url: 'http://127.0.0.1:9', pollActiveMs: 5000, pollBackgroundOnMs: 30000 }, features: DEFAULTS.features }, { history: new MemoryStore({ shots: [] }) });
  m.state.status = 1;
  assert.equal(m._interval(), 30000);
  m.viewers = 1;
  assert.equal(m._interval(), 5000);
  m.state.shot.running = true;
  assert.equal(m._interval(), 300, 'Bezug');
  m.state.shot.running = false;
  m._burstUntil = Date.now() + 5000;
  assert.equal(m._interval(), 300, 'nach dem Schalten');
  m.cfg.pollActiveMs = 300;
  m._paddleUntil = Date.now() + 5000;
  assert.equal(m._interval(), 2000, 'Paddle');
  m._paddleUntil = 0;
  m._backflush = {};
  assert.equal(m._interval(), 2000, 'Backflush');
});

test('kick() während einer laufenden Abfrage: eine Schleife, nie zwei Anfragen gleichzeitig', async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let total = 0;
  let active = 0;
  let max = 0;
  const m = new Machine({ machine: { ...DEFAULTS.machine, url: 'http://127.0.0.1:9', pollActiveMs: 40 }, features: DEFAULTS.features }, {
    history: new MemoryStore({ shots: [] }),
    fetch: async () => {
      total++;
      max = Math.max(max, ++active);
      await wait(60); // Antwort dauert länger als die Pause: genau dann verdoppelte sich die Schleife
      active--;
      return new Response('{"MA_STATUS":1}', { headers: { 'content-type': 'application/json' } });
    },
  });
  m._slowAt = Infinity;
  m.viewers = 1;
  m.start();
  for (let i = 0; i < 4; i++) { await wait(15); m.kick(); }
  await wait(300);
  const from = total;
  const t0 = Date.now();
  await wait(1000);
  m.stop();
  const most = (Date.now() - t0) / 100 + 2; // 60 ms Antwort + 40 ms Pause
  assert.ok(total - from <= most, `${total - from} Anfragen, höchstens ${Math.round(most)}`);
  assert.ok(total - from >= 4, 'die Schleife läuft weiter');
  assert.equal(max, 1);
});

test('Nach einer Zeitüberschreitung wartet die nächste Anfrage, nach anderen Fehlern nicht', async () => {
  const at = [];
  const c = new XeniaClient({
    url: 'http://127.0.0.1:9',
    timeoutMs: 50,
    fetch: (url, { signal }) => {
      at.push(Date.now());
      if (url.endsWith('/hang')) return new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason)); });
      if (url.endsWith('/weg')) return Promise.reject(new Error('ECONNREFUSED'));
      return Promise.resolve(new Response('{"ok":1}', { headers: { 'content-type': 'application/json' } }));
    },
  });
  const keep = setTimeout(() => {}, 5000); // AbortSignal.timeout hält Node nicht am Leben
  const r = await Promise.allSettled([c.get('/weg'), c.get('/hang'), c.get('/gut')]);
  clearTimeout(keep);
  assert.deepEqual(r.map((x) => x.status), ['rejected', 'rejected', 'fulfilled']);
  assert.ok(at[1] - at[0] < 500, 'nach einem anderen Fehler sofort weiter');
  assert.ok(at[2] - at[1] >= 1000, `${at[2] - at[1]} ms nach der hängenden Anfrage`);
  assert.equal(c.pending, 0);
});

test('Solange das Paddle pumpt, schieben sich die langsamen Abfragen nicht dazwischen', async () => {
  const m = new Machine({ machine: { ...DEFAULTS.machine, url: 'http://127.0.0.1:9' }, features: DEFAULTS.features }, { history: new MemoryStore({ shots: [] }) });
  m._stopped = true; // keine eigene Schleife
  const seen = [];
  m.client = { get: async (p) => { seen.push(p); return { MA_STATUS: 5 }; }, post: async (p) => { seen.push(p); return {}; } };
  const slow = () => seen.includes('/api/v2/overview_single');
  m._slowAt = 0;
  await m.paddlePower(35);
  await m._loop();
  assert.ok(seen.includes(m.livePath), 'normale Abfrage läuft');
  assert.equal(slow(), false, 'Pumpe läuft: verschoben');
  await m.paddlePower(0);
  await m._loop();
  assert.equal(slow(), true, 'Pumpe steht: nachgeholt');
});
