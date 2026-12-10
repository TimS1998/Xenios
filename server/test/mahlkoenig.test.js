// Rezepte an die Mühle: Bezugszeit für die Mühle (Vermittler, DBL), Mahlkönig-Cloud mit nachgestellter Schnittstelle.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createMockXenia } from '../mock/mock-devices.js';
import { createApp } from '../src/index.js';
import { DEFAULTS, deepMerge, readConfigFile } from '../src/config.js';
import { hashPassword } from '../src/auth.js';
import { generateVapidKeys } from '../src/push.js';
import { setLogLevel } from '../src/log.js';
import { GbsProxy } from '../src/gbs.js';
import { DblBrew } from '../src/gbs-dbl.js';
import { SyncCloud, cloudReason } from '../src/mahlkoenig.js';
import { timeAtWeight, grinderRecipe } from '../web/shared/shot-analysis.js';
import { Emitter } from '../web/shared/emitter.js';

setLogLevel('error');

// Kurve wie in Xenios: [s, bar, g]; Waage meldet alle 2 s, ab 6 s 2 g/s, Pumpe bis stopS
function curve(stopS, { endS = stopS + 2 } = {}) {
  const c = [];
  for (let t = 0; t <= endS * 10; t += 2) {
    const s = t / 10;
    const scaleS = Math.floor(s / 2) * 2;
    const w = Math.max(0, (Math.min(scaleS, stopS) - 6) * 2);
    c.push([s, s <= stopS ? 9 : 0.2, w]);
  }
  return c;
}

test('Zeit bis zu einem Gewicht: interpoliert, hochgerechnet, sonst null', () => {
  const c = curve(24);
  // 30 g: Waage zeigt 28 g bei 20 s und 32 g bei 22 s
  assert.equal(timeAtWeight(c, 30), 21);
  // 40 g nie erreicht (Stopp bei 36 g nach 24 s): 2 g/s weiter → 26 s
  assert.equal(timeAtWeight(c, 40), 26);
  // Nachtropfen nach dem Pumpenstopp zählt nicht mit
  const drip = c.map((p) => (p[1] < 0.5 ? [p[0], p[1], 37] : p));
  assert.equal(timeAtWeight(drip, 37), 24.5);
  assert.equal(timeAtWeight([], 30), null);
  assert.equal(timeAtWeight(c.map((p) => [p[0], p[1], null]), 30), null, 'ohne Waage');
  assert.equal(timeAtWeight(c, 200), null, 'zu weit hochgerechnet');
  assert.equal(timeAtWeight(curve(8), 40), null, 'zu wenig Durchfluss am Ende');
});

test('Rezept für die Mühle aus dem Rezept der Bohne', () => {
  const r = { doseG: 18, targetG: 36, singleDoseG: 9.5, singleG: 19, timeS: 28, tempC: 93, grind: '210 µm' };
  assert.deepEqual(grinderRecipe(r, 'double'), { size: 'double', grindWeightG: 18, brewWeightG: 36, brewTimeS: 28, coarseness: 210, tempC: 93, ratio: 2, missing: [] });
  assert.equal(grinderRecipe(r, 'single').grindWeightG, 9.5);
  assert.deepEqual(grinderRecipe({ doseG: 18, targetG: 36, grind: '2,5' }, 'double').missing, ['brewTimeS', 'coarseness']);
  assert.equal(grinderRecipe({ grind: '450' }, 'double').coarseness, null, 'über dem Scheibenabstand der E64 WS');
});

// --- Vermittler (neue Xenia): mako mit der Zeit bis zum Gewicht der Mühle ----------------------------------------
class FakeXenia extends Emitter {
  constructor() {
    super();
    this.state = { shot: { running: false, curve: [] } };
    this.recipeTarget = (size) => (size === 'double' ? 36 : null);
  }
}
const bytes = (o) => new TextEncoder().encode(JSON.stringify(o));
const parse = (b) => JSON.parse(typeof b === 'string' ? b : new TextDecoder().decode(b));

test('Vermittler: Mühle bekommt die Zeit bis zu ihrem Zielgewicht', () => {
  const m = new FakeXenia();
  const store = { data: { lastGrind: { weight: 30, filter: '2' } }, save() {} };
  const g = new GbsProxy({ dataDir: os.tmpdir(), gbs: {} }, m, { store });
  g._conv = g._conversion();
  assert.deepEqual([g._conv.grinderW, g._conv.targetW], [30, 36]);
  // Bezug läuft: Status 3 wird unverändert durchgereicht, die Kurve gemerkt
  m.state.shot = { running: true, curve: curve(24) };
  const running = bytes({ MA_STATUS: 3, REAL_EXTRACTION_TIME_MS: 12000 });
  assert.equal(g._makoBody(running), running);
  m.state.shot = { running: false, curve: [] };
  // Status 4: 24,8 s bis 36 g (Kurve endet bei 26 s) → 30 g nach 21 s ⇒ 24,8 − 5 = 19,8 s
  const done = parse(g._makoBody(bytes({ MA_STATUS: 4, REAL_EXTRACTION_TIME_MS: 24800, TANK_LEVEL: 1 })));
  assert.equal(done.REAL_EXTRACTION_TIME_MS, 19800);
  assert.equal(done.TANK_LEVEL, 1);
  assert.equal(parse(g._makoBody(bytes({ MA_STATUS: 4, REAL_EXTRACTION_TIME_MS: 24800 }))).REAL_EXTRACTION_TIME_MS, 19800, 'jede Abfrage mit Status 4 gleich');
  assert.equal(g.view().lastTime.reportMs, 19800);
  // Danach Ruhe: Umrechnung vorbei
  g._makoBody(bytes({ MA_STATUS: 1 }));
  assert.equal(g._conv, null);
  // Gleiches Gewicht wie die Mühle: nichts umzurechnen
  store.data.lastGrind.weight = 36;
  assert.equal(g._conversion(), null);
});

test('Vermittler: ohne Kurve bleibt die echte Zeit', () => {
  const m = new FakeXenia();
  const g = new GbsProxy({ dataDir: os.tmpdir(), gbs: {} }, m, { store: { data: { lastGrind: { weight: 40, filter: '2' } }, save() {} } });
  g._conv = g._conversion();
  const raw = bytes({ MA_STATUS: 4, REAL_EXTRACTION_TIME_MS: 25000 });
  assert.equal(g._makoBody(raw), raw);
  assert.equal(g.view().lastTime.reportMs, null);
});

// --- Alte Xenia (DBL): Xenios meldet die umgerechnete Zeit selbst ------------------------------------------------
class FakeDbl extends Emitter {
  constructor() {
    super();
    this.state = { online: true, status: 1, scale: { weight: 0 }, shot: { running: false }, temp: { group: 93, groupSet: 93 }, tankOk: true, scaleLink: { connected: true } };
    this.client = { get: async () => ({}) };
  }

  async runScript() {}
  noteScript() {}
  async stopScript() { this.stopped = true; return { ok: true, stopped: true }; }
  feed(patch) { Object.assign(this.state, patch); this.emit('state'); }
}

async function dblShot(grinderWeight) {
  const m = new FakeDbl();
  let now = 1_000_000;
  const brew = new DblBrew(m, { now: () => now });
  await brew.start({ scriptId: 2, weight: 36, title: 'Espresso endlos', grinderWeight });
  const t0 = now;
  m.feed({ status: 3, shot: { running: true }, scale: { weight: 0 } });
  for (let ms = 300; ms <= 40000 && !m.stopped; ms += 300) {
    now = t0 + ms;
    m.feed({ scale: { weight: ms < 6000 ? 0 : ((ms - 6000) / 1000) * 2 } });
  }
  now += 400;
  m.feed({ status: 4, shot: { running: false } });
  return brew;
}

test('DBL: Zeit bis zum Gewicht der Mühle, darunter interpoliert, darüber hochgerechnet', async () => {
  // Bohne 36 g, Mühle 30 g: 30 g nach 21 s (Stopp ~23 s)
  let b = await dblShot(30);
  assert.ok(b.last.timeMs > 22000, `Bezug ${b.last.timeMs} ms`);
  assert.equal(b.last.reportMs, 21000);
  assert.equal(b.mako().REAL_EXTRACTION_TIME_MS, 21000);
  // Mühle 40 g: hochgerechnet mit 2 g/s
  b = await dblShot(40);
  assert.ok(Math.abs(b.last.reportMs - 26000) <= 400, `${b.last.reportMs} ms`);
  // Ohne Gewicht der Mühle: die echte Bezugszeit
  b = await dblShot(null);
  assert.equal(b.last.reportMs, b.last.timeMs);
});

// --- Mahlkönig-Cloud (nachgestellt) ------------------------------------------------------------------------------
// home = normales Konto: Dashboard-Geräteliste und Store-Plätze gesperrt, Mühle über die Geräteliste der App;
// deviceSlots = Plätze der Mühle selbst (null = gibt es nicht); denySlotCreate = Store-Platz anlegen verboten
function fakeSync() {
  const s = { calls: [], recipes: {}, slots: [], nextId: 500, nextSlot: 70, password: 'geheim', deny: false, home: false, deviceSlots: null, putMany: [], denySlotCreate: false };
  s.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/api/, '');
    const body = opts.body ? JSON.parse(opts.body) : null;
    s.calls.push(`${opts.method} ${p}${u.search}`);
    const reply = (status, data) => new Response(data === undefined ? '' : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (p === '/security-service/auth/token') {
      s.login = body;
      return body.password === s.password ? reply(200, { access_token: 'tok', refresh_token: 'r', expires_in: 600 }) : reply(401, { error: 'bad' });
    }
    if (opts.headers?.Authorization !== 'Bearer tok') return reply(401, {});
    if (s.deny && p.startsWith('/admin-service/cloud-recipe')) return reply(403, {});
    if (s.home && ['/admin-service/device/query', '/admin-service/cloud-recipe-slot/query'].includes(p)) return reply(403, {});
    // Store-Nummer des Company-Kontos, angemeldet im normalen Modus (so am 10.12.2026 an der echten Cloud gesehen)
    if (s.foreignStore) {
      if (p === '/admin-service/device/query') return reply(403, {});
      if (p === '/admin-service/cloud-recipe-slot/query') return reply(200, { rows: 0, items: [] });
      if (p === '/admin-service/cloud-recipe-slot/create') return reply(400, { code: '400 BAD_REQUEST', type: 'jakarta.persistence.EntityNotFoundException', level: 3, text: 'null' });
    }
    if (p === '/mobile-service/device/query') return reply(200, { items: [{ deviceId: 'dev-1', serial: 'E64-1', type: 'E64WS' }] });
    if (p === '/admin-service/cloud-recipe-slot/find-device-slots') {
      return s.deviceSlots && u.searchParams.get('deviceId') === 'dev-1' ? reply(200, s.deviceSlots) : reply(404, {});
    }
    if (p === '/admin-service/cloud-recipe-slot/put-many') {
      s.putMany.push(...body);
      return reply(200, body);
    }
    if (p === '/admin-service/cloud-recipe-slot/create' && s.denySlotCreate) return reply(403, {});
    if (p === '/admin-service/cloud-recipe-slot/create' && s.rejectSlot) return reply(400, { messages: [{ type: 'ERROR', text: s.rejectSlot }] });
    if (p === '/admin-service/device/query') return reply(200, { rows: 1, items: [{ deviceId: 1, serial: 'E64-1', type: 'E64WS', storeId: 10035, store: { info: { name: 'Zuhause' } } }] });
    if (p === '/admin-service/cloud-recipe-slot/query') return reply(200, { rows: s.slots.length, items: s.slots });
    if (p === '/admin-service/cloud-recipe/create') {
      const id = s.nextId++;
      s.recipes[id] = { ...body, cloudRecipeId: id, status: 'DRAFT' };
      return reply(200, s.recipes[id]);
    }
    if (p === '/admin-service/cloud-recipe/status') {
      s.recipes[u.searchParams.get('recipeId')].status = u.searchParams.get('status');
      return reply(200, {});
    }
    if (p === '/admin-service/cloud-recipe-slot/create') {
      s.slots.push({ slot: body.slot, slotId: s.nextSlot++, storeId: body.storeId, recipe: s.recipes[body.recipe.cloudRecipeId] });
      return reply(200, {});
    }
    if (p === '/admin-service/cloud-recipe-slot/' && opts.method === 'DELETE') {
      s.slots = s.slots.filter((x) => String(x.slotId) !== u.searchParams.get('key'));
      return reply(200, {});
    }
    return reply(404, {});
  };
  return s;
}

const BEAN = { name: 'Ikarus', roaster: 'Rösterei', recipe: { doseG: 18, targetG: 36, singleDoseG: 9, singleG: 18, timeS: 27, tempC: 93, grind: '210' } };
const memStore = () => ({ data: { sent: {} }, save() {} });

test('Cloud: anlegen, veröffentlichen, Platz belegen, altes Rezept veraltet', async () => {
  const sync = fakeSync();
  sync.slots.push({ slot: 1, slotId: 60, recipe: { cloudRecipeId: 9, name: 'Alt' } });
  const cloud = new SyncCloud({ dataDir: os.tmpdir(), mahlkoenig: { email: ' Ich@Example.de ', password: 'geheim', storeId: null } }, { fetchImpl: sync.fetch, store: memStore() });
  const v = await cloud.view();
  assert.equal(v.storeId, 10035);
  assert.equal(v.storeName, 'Zuhause');
  assert.deepEqual(v.slots.map((x) => x.name), [null, 'Alt', null, null, null, null]);
  assert.deepEqual(sync.login, { username: 'ich@example.de', password: 'geheim' });

  const r = await cloud.send(BEAN, 'double', { slot: 1 });
  assert.deepEqual([r.cloudRecipeId, r.slot, r.name], [500, 1, 'Ikarus 2x']);
  assert.deepEqual(sync.recipes[500], {
    model: 'E64WS', name: 'Ikarus 2x', bean: 'Rösterei – Ikarus', type: 'DoubleShot', icon: 'DoublePortafilter', mode: 'Gbw',
    grindWeight: 18000, grindTime: 0, coarseness: 210, brewWeight: 36000, brewTime: 27000, brewTemperature: 93, brewRatio: 2,
    cloudRecipeId: 500, status: 'PUBLISHED',
  });
  assert.ok(sync.calls.includes('DELETE /admin-service/cloud-recipe-slot/?key=60'), 'belegter Platz wird erst freigegeben');
  assert.deepEqual(sync.slots.map((x) => [x.slot, x.recipe.cloudRecipeId]), [[1, 500]]);
  assert.equal(sync.calls.filter((c) => c.startsWith('POST /security-service')).length, 1, 'eine Anmeldung reicht');

  // Erneut senden: neues Rezept, das vorige wird veraltet; Einfach ohne Platz
  await cloud.send({ ...BEAN, recipe: { ...BEAN.recipe, targetG: 38 } }, 'double', { slot: 1 });
  assert.equal(sync.recipes[500].status, 'OBSOLETE');
  assert.equal(sync.recipes[501].brewWeight, 38000);
  const single = await cloud.send(BEAN, 'single');
  assert.equal(single.slot, null);
  assert.equal(sync.recipes[502].type, 'SingleShot');
  assert.equal(sync.slots.length, 1);

  // Fehlende Werte, falsche Größe/Platz
  await assert.rejects(cloud.send({ name: 'X', recipe: { doseG: 18, targetG: 36 } }, 'double'), /Zielzeit, Mahlgrad in µm/);
  await assert.rejects(cloud.send(BEAN, 'triple'), (e) => e.status === 400);
  await assert.rejects(cloud.send(BEAN, 'double', { slot: 6 }), (e) => e.status === 400);
});

test('Cloud: falsches Passwort, Konto ohne Rechte, abgelaufene Anmeldung', async () => {
  const sync = fakeSync();
  const account = { email: 'ich@example.de', password: 'falsch', storeId: 7 };
  const cloud = new SyncCloud({ dataDir: os.tmpdir(), mahlkoenig: account }, { fetchImpl: sync.fetch, store: memStore() });
  await assert.rejects(cloud.view(), (e) => e.status === 502 && /E-Mail oder Passwort falsch/.test(e.message));
  account.password = 'geheim';
  cloud.reset();
  assert.equal((await cloud.where()).storeId, 7, 'eingetragene Store-Nummer gilt');
  sync.deny = true;
  await assert.rejects(cloud.send(BEAN, 'double'), (e) => e.status === 403 && /Business-Konto/.test(e.message));
  sync.deny = false;
  // Zugang abgelaufen (401): einmal neu anmelden, dann klappt es
  cloud._token.access = 'alt';
  await cloud.slots();
  assert.equal(sync.calls.filter((c) => c.startsWith('POST /security-service')).length, 3);
  assert.deepEqual(await new SyncCloud({ dataDir: os.tmpdir(), mahlkoenig: {} }, { fetchImpl: sync.fetch }).view(), { configured: false });
});

test('Cloud: normales Konto legt an, Plätze nur wenn lesbar, Platz-Fehler lässt das Rezept stehen', async () => {
  const sync = fakeSync();
  sync.home = true;
  const cloud = new SyncCloud({ dataDir: os.tmpdir(), mahlkoenig: { email: 'ich@example.de', password: 'geheim', storeId: null } }, { fetchImpl: sync.fetch, store: memStore() });
  let v = await cloud.view();
  assert.deepEqual([v.storeId, v.deviceId, v.serial, v.slots], [null, 'dev-1', 'E64-1', null]);
  assert.match((await cloud.probe()).detail, /Mahlkönig-App/);
  let r = await cloud.send(BEAN, 'double');
  assert.deepEqual([r.name, r.slot, r.slotError], ['Ikarus 2x', null, undefined]);
  assert.equal(sync.recipes[500].status, 'PUBLISHED');
  // Platz gewünscht, aber keiner lesbar: angelegt bleibt angelegt
  r = await cloud.send(BEAN, 'double', { slot: 0 });
  assert.equal(r.slot, null);
  assert.match(r.slotError, /nicht lesbar/);
  assert.equal(sync.recipes[501].status, 'PUBLISHED');
  assert.equal(sync.recipes[500].status, 'OBSOLETE');

  // Die Mühle lässt ihre eigenen Plätze lesen: belegt wird über put-many
  sync.deviceSlots = [{ slot: 0, deviceId: 'dev-1', recipe: { cloudRecipeId: 9, name: 'Alt' } }];
  v = await cloud.view();
  assert.equal(v.slotMode, 'device');
  assert.equal(v.slots[0].name, 'Alt');
  assert.match((await cloud.probe()).detail, /Mühle E64-1: Plätze werden direkt belegt/);
  r = await cloud.send(BEAN, 'double', { slot: 0 });
  assert.equal(r.slot, 0);
  assert.deepEqual(sync.putMany, [{ deviceId: 'dev-1', slot: 0, recipe: { cloudRecipeId: 502 } }]);
  assert.ok(!sync.calls.some((c) => c.includes('cloud-recipe-slot/create')), 'keine Store-Plätze');

  // Business-Konto, aber Platz anlegen verboten: Rezept bleibt, Hinweis auf die App
  const biz = fakeSync();
  biz.denySlotCreate = true;
  const c2 = new SyncCloud({ dataDir: os.tmpdir(), mahlkoenig: { email: 'ich@example.de', password: 'geheim' } }, { fetchImpl: biz.fetch, store: memStore() });
  r = await c2.send(BEAN, 'single', { slot: 3 });
  assert.equal(r.slot, null);
  assert.match(r.slotError, /Business-Konto.*Mahlkönig-App/);
  assert.equal(biz.recipes[500].status, 'PUBLISHED');
  // Cloud lehnt den Platz ab (400): ihre Begründung steht in der Meldung
  biz.denySlotCreate = false;
  biz.rejectSlot = 'Recipe does not belong to company';
  r = await c2.send(BEAN, 'single', { slot: 5 });
  assert.equal(r.slotError, 'Mahlkönig-Cloud antwortet mit HTTP 400 (cloud-recipe-slot/create): Recipe does not belong to company');
  assert.equal(cloudReason({ message: 'kaputt' }), 'kaputt');
  assert.equal(cloudReason(null), '');
  assert.equal(cloudReason({ code: '400 BAD_REQUEST', type: 'jakarta.persistence.EntityNotFoundException', text: 'null' }), 'EntityNotFoundException');
});

test('Cloud: Store gehört nicht zum Konto – Plätze der Mühle oder klarer Hinweis, Rezept bleibt', async () => {
  const sync = fakeSync();
  sync.foreignStore = true;
  const cloud = new SyncCloud({ dataDir: os.tmpdir(), mahlkoenig: { email: 'ich@example.de', password: 'geheim', storeId: 10035 } }, { fetchImpl: sync.fetch, store: memStore() });
  let v = await cloud.view();
  assert.deepEqual([v.storeId, v.slotMode], [10035, 'store'], 'leere Plätze-Abfrage sieht erst wie ein Store aus');
  let r = await cloud.send(BEAN, 'double', { slot: 5 });
  assert.equal(r.slot, null);
  assert.match(r.slotError, /Store 10035 für dieses Konto nicht.*Mahlkönig-App/);
  assert.equal(sync.recipes[500].status, 'PUBLISHED');
  v = await cloud.view();
  assert.equal(v.slots, null, 'Store wird danach gemieden: nur anlegen');

  // Mit lesbaren Plätzen der Mühle: gleich dorthin, ohne Store-Nummer
  const s2 = fakeSync();
  s2.foreignStore = true;
  s2.deviceSlots = [];
  const c2 = new SyncCloud({ dataDir: os.tmpdir(), mahlkoenig: { email: 'ich@example.de', password: 'geheim', storeId: 10035 } }, { fetchImpl: s2.fetch, store: memStore() });
  r = await c2.send(BEAN, 'double', { slot: 5 });
  assert.deepEqual([r.slot, r.slotError], [5, undefined]);
  assert.deepEqual(s2.putMany, [{ deviceId: 'dev-1', slot: 5, recipe: { cloudRecipeId: 500 } }]);
  assert.equal((await c2.view()).slotMode, 'device');
});

// --- Über die API (Einstellungen, Senden aus dem Kaffeeregal) ----------------------------------------------------
const PW = 'test-passwort-123';
let xenia, app, server, base, dataDir, sync, call;
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

before(async () => {
  xenia = createMockXenia({ speed: 8 });
  const xp = await listen(xenia.server);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenia-mk-'));
  const cfg = deepMerge(DEFAULTS, {
    auth: { passwordHash: hashPassword(PW) },
    machine: { url: `http://127.0.0.1:${xp}`, pollActiveMs: 200, pollIdleMs: 300, pollBackgroundMs: 300, slowPollMs: 2000 },
    grinder: { enabled: false, url: 'https://127.0.0.1:1' },
    push: { ...generateVapidKeys(), subject: 'mailto:test@example.com' },
    http: { enabled: false }, https: { enabled: false }, lan: { enabled: true, port: 18099 },
    dataDir,
  });
  sync = fakeSync();
  app = createApp(cfg, { cloudFetch: sync.fetch });
  server = http.createServer((q, s) => app.handle(q, s));
  base = `http://127.0.0.1:${await listen(server)}`;
  const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Xenia': '1' }, body: JSON.stringify({ password: PW }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  call = (method, p, body) => fetch(base + p, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Xenia': '1' }, body: body && JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, json: await r.json() }));
});

after(() => {
  server.close();
  xenia.server.close();
  xenia.stop();
  app.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('API: Konto einrichten und testen, Rezept der Bohne senden', async () => {
  let r = await call('GET', '/api/mahlkoenig');
  assert.deepEqual(r.json, { configured: false });
  // Test vor dem Speichern mit den eingegebenen Werten
  r = await call('POST', '/api/admin/probe', { kind: 'mahlkoenig', email: 'ich@example.de', password: 'geheim' });
  assert.equal(r.status, 200);
  assert.match(r.json.detail, /Zuhause, Mühle E64-1/);
  r = await call('PUT', '/api/admin/config', { changes: { 'mahlkoenig.email': 'kein-mail' } });
  assert.equal(r.status, 400);
  r = await call('PUT', '/api/admin/config', { changes: { 'mahlkoenig.email': 'ich@example.de', 'mahlkoenig.password': 'geheim', 'mahlkoenig.storeId': '' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.values['mahlkoenig.password'], '', 'Passwort geht nicht zurück an die App');
  assert.equal(r.json.secrets['mahlkoenig.password'], true);
  const raw = readConfigFile(path.join(dataDir, 'config.json'));
  assert.match(raw.mahlkoenig.password, /^enc:v1:/, 'verschlüsselt gespeichert');
  // Gespeichertes Passwort gilt auch für den Test
  r = await call('POST', '/api/admin/probe', { kind: 'mahlkoenig', email: 'ICH@example.de' });
  assert.equal(r.status, 200);

  r = await call('POST', '/api/beans', { name: 'Ikarus', roaster: 'Rösterei', recipe: { doseG: 18, targetG: 36, timeS: 27, grind: '210' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.beans[0].recipe.timeS, 27);
  r = await call('POST', '/api/beans', { name: 'Zu lang', recipe: { timeS: 95 } });
  assert.equal(r.status, 400);
  r = await call('GET', '/api/mahlkoenig');
  assert.equal(r.json.configured, true);
  assert.equal(r.json.slots.length, 6);
  r = await call('POST', '/api/mahlkoenig/recipes', { bean: 'Ikarus', sizes: { double: 2 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.sent[0].name, 'Ikarus 2x');
  assert.equal(r.json.slots[2].name, 'Ikarus 2x');
  r = await call('GET', '/api/mahlkoenig');
  assert.equal(r.json.sent['Ikarus\ndouble'].slot, 2);
  r = await call('POST', '/api/mahlkoenig/recipes', { bean: 'Ikarus', sizes: { single: 1 } });
  assert.equal(r.status, 400, 'Einfach ohne Dosis und Ziel');
  r = await call('POST', '/api/mahlkoenig/recipes', { bean: 'Ikarus', sizes: { double: 1, single: 1 } });
  assert.match(r.json.error, /verschiedene Plätze/);
  r = await call('POST', '/api/mahlkoenig/recipes', { bean: 'Gibt es nicht', sizes: { double: null } });
  assert.equal(r.status, 404);
});
