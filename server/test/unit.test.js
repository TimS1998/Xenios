// Einheitentests: Passwort, Sperre, Push-Verschlüsselung, Skript-Format, Zeit-Codierung, SQLite-Leser, Zertifikat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword, LoginLimiter, parseCookies, sessionCookie } from '../src/auth.js';
import { encryptPayload, vapidHeader, generateVapidKeys } from '../src/push.js';
import { parseScript, buildScript, isScriptNameValid, clockToIso, timerToMinutes, scriptType } from '../src/machine.js';
import { openSqlite } from '../src/sqlite-read.js';
import { createSelfSignedCert } from '../src/tls.js';
import { unzip } from '../src/grinder.js';
import { Grinder } from '../web/shared/grinder-core.js';
import { makeZip, packBackup, readBackup } from '../src/backup.js';
import { JsonStore } from '../src/store.js';
import { Wake } from '../src/wake.js';
import { logger } from '../src/log.js';
import { compareVersions, helperAlive, requestUpdate, readUpdate, resetLatestCache, fetchLatest } from '../src/update.js';
import { tunnelTokenFromPaste, requestTunnelToken, tunnelTokenFile, waitForTunnelApplied } from '../src/tunnel-token.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('Passwort-Hash: richtig/falsch, Salz zufällig', () => {
  const a = hashPassword('kaffee-ist-gut');
  const b = hashPassword('kaffee-ist-gut');
  assert.notEqual(a, b);
  assert.ok(verifyPassword('kaffee-ist-gut', a));
  assert.ok(!verifyPassword('kaffee-ist-gut ', a));
  assert.ok(!verifyPassword('', a));
  assert.ok(!verifyPassword('x', 'kaputt'));
});

test('Login-Sperre greift nach 5 Fehlversuchen und verdoppelt sich', () => {
  const l = new LoginLimiter();
  for (let i = 0; i < 4; i++) l.fail('1.2.3.4');
  assert.equal(l.retryAfter('1.2.3.4'), 0);
  l.fail('1.2.3.4');
  const w1 = l.retryAfter('1.2.3.4');
  assert.ok(w1 > 55e3 && w1 <= 60e3);
  l.fail('1.2.3.4');
  assert.ok(l.retryAfter('1.2.3.4') > 110e3);
  assert.equal(l.retryAfter('5.6.7.8'), 0);
  l.success('1.2.3.4');
  assert.equal(l.retryAfter('1.2.3.4'), 0);
});

test('Cookies', () => {
  assert.deepEqual(parseCookies('a=1; xs=abc%20d; b=2'), { a: '1', xs: 'abc d', b: '2' });
  assert.match(sessionCookie('t', { secure: true, maxAgeDays: 1 }), /^__Host-xs=t; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=86400$/);
  assert.doesNotMatch(sessionCookie('t', { secure: false }), /Secure/);
});

// Gegenstück (Browser-Seite) zu RFC 8291, um die Verschlüsselung unabhängig zu prüfen
function decryptAes128gcm(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  assert.equal(rs, 4096);
  const shared = uaEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaEcdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2);
  return plain.subarray(0, -1).toString();
}

test('Web Push: Verschlüsselung (RFC 8291) und VAPID-Signatur', () => {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const msg = JSON.stringify({ title: 'Xenia ist bereit', body: '93,0 °C ☕' });
  const enc = encryptPayload(msg, { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') });
  assert.equal(decryptAes128gcm(enc, ua, auth), msg);

  const keys = generateVapidKeys();
  const hdr = vapidHeader('https://fcm.googleapis.com/fcm/send/x', { subject: 'mailto:a@b.c', ...keys });
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(hdr);
  assert.equal(k, keys.publicKey);
  const [h, p, s] = jwt.split('.');
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, 'https://fcm.googleapis.com');
});

test('Skript-Format: Lesen und Schreiben (Einheiten wie Original-UI)', () => {
  const content = '1;13;3 40 2000;12 4000;4 9000 25000;27 36;6;7;';
  const steps = parseScript(content);
  assert.deepEqual(steps, [
    { op: 13, args: [] }, { op: 3, args: [40, 2] }, { op: 12, args: [4] }, { op: 4, args: [9, 25] }, { op: 27, args: [36] }, { op: 6, args: [] },
  ]);
  assert.equal(buildScript(steps), content);
  // Grenzen werden eingehalten
  assert.equal(buildScript([{ op: 4, args: [15, 100] }]), '1;4 10000 45000;7;');
  assert.throws(() => buildScript([{ op: 99, args: [] }]));
  assert.throws(() => buildScript([{ op: 1, args: [] }]));
  assert.ok(isScriptNameValid('Blooming 9#bar_1'));
  assert.ok(!isScriptNameValid(' führend'));
  assert.ok(!isScriptNameValid('Kaffee ä'));
  assert.equal(scriptType(12), 'standard');
  assert.equal(scriptType(160), 'pressure');
  assert.equal(scriptType(201), 'paddle');
  assert.equal(scriptType(8), 'builtin');
});

test('Zeit-Codierung der Firmware', () => {
  // Echte Werte aus der Maschine: MA_CLOCK 589844, MA_CALENDAR 117966826
  assert.equal(clockToIso(589844, 117966826), '2026-08-07T09:00:20');
  assert.equal(timerToMinutes((7 << 16) | (45 << 8)), 7 * 60 + 45);
  assert.equal(timerToMinutes(0), null);
});

test('SQLite-Leser liest die Mühlen-Datenbank vollständig', () => {
  const db = openSqlite(fs.readFileSync(path.join(HERE, '../mock/fixtures/grinder-mock.db')));
  assert.ok(db.tables.includes('grind_log'));
  const grinds = db.rows('grind_log');
  assert.equal(grinds.length, 180);
  assert.equal(grinds[0].grind_id, 1);
  assert.equal(grinds.at(-1).grind_id, 180);
  assert.equal(db.rows('recipe_icons').find((r) => r.recipe_icon_name === 'DoubleCup').recipe_icon_id, 3);
  assert.equal(db.rows('recipe_entries').length, 6); // WITHOUT ROWID
  assert.ok(db.rows('recipe_entries')[1].recipe_gbs_data instanceof Uint8Array);
  assert.equal(grinds.filter((g) => g.grind_debug_data && g.grind_debug_data.length === 2000).length > 0, true); // Überlaufseiten
  assert.throws(() => openSqlite(Buffer.from('kein sqlite')));
});

test('Mühle: gewähltes Rezept zählt ab 0, Rezeptplätze ab 1', () => {
  const fixture = fs.readFileSync(path.join(HERE, '../mock/fixtures/grinder-mock.db'));
  const key = Buffer.from('Grinding.SelectedRecipeIndex');
  const at = fixture.indexOf(key) + key.length; // Wert direkt hinter dem Schlüssel: Text mit einem Zeichen
  const selectedWith = (raw) => {
    const db = Buffer.from(fixture);
    if (raw !== undefined) db[at] = raw.charCodeAt(0);
    const g = new Grinder({ grinder: {} });
    g._applyDatabase(db);
    return { marked: g.state.recipes.filter((r) => r.selected).map((r) => r.index), setting: g.state.settings.selectedRecipe };
  };
  assert.deepEqual(selectedWith(), { marked: [2], setting: 2 }); // Simulation wie die echte Mühle: '1' = Platz 2
  assert.deepEqual(selectedWith('0'), { marked: [1], setting: 1 });
  assert.deepEqual(selectedWith('2'), { marked: [3], setting: 3 }); // Fall aus der Meldung: an der Mühle Rezept 3 gewählt
  assert.deepEqual(selectedWith('x'), { marked: [], setting: null });
});

test('ZIP lesen (wie im Browser: DecompressionStream)', async () => {
  const zip = makeZip({ 'a.csv': Buffer.from('x,y\n1,2\n'), 'b.txt': Buffer.alloc(5000, 65) });
  const files = await unzip(zip);
  assert.equal(new TextDecoder().decode(files['a.csv']), 'x,y\n1,2\n');
  assert.equal(files['b.txt'].length, 5000);
});

test('Versionsvergleich und Update-Dateien', async () => {
  assert.equal(compareVersions('2.1.0', '2.2.0'), -1);
  assert.equal(compareVersions('v2.2.0', '2.2.0'), 0);
  assert.equal(compareVersions('2.10.0', '2.9.1'), 1);
  assert.equal(helperAlive({ at: Date.now() - 10e3 }), true);
  assert.equal(helperAlive({ at: Date.now() - 120e3 }), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenia-upd-'));
  try {
    const r = requestUpdate(dir);
    assert.equal(r.requested, true);
    assert.equal(r.job.state, 'queued');
    assert.equal(readUpdate(dir).requested, true);
    resetLatestCache();
    const latest = await fetchLatest({
      version: '2.1.0',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ tag_name: 'v2.2.0', name: '2.2.0', html_url: 'https://github.com/TimS1998/Xenios/releases/tag/v2.2.0' }) }),
    });
    assert.equal(latest.latest.version, '2.2.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    resetLatestCache();
  }
});

test('Tunnel-Token wird aus dem cloudflared-Befehl gelesen, der Befehl bleibt Text', () => {
  const token = Buffer.from(JSON.stringify({ a: 'acct', t: '11111111-1111-1111-1111-111111111111', s: 'secret' })).toString('base64');
  const cmd = `sudo cloudflared service install ${token}`;
  assert.equal(tunnelTokenFromPaste(cmd), token);
  assert.equal(tunnelTokenFromPaste(`docker run cloudflare/cloudflared tunnel run --token ${token}`), token);
  assert.equal(tunnelTokenFromPaste(token), token);
  assert.equal(tunnelTokenFromPaste(''), '');
  assert.equal(tunnelTokenFromPaste('sudo cloudflared service install nicht-der-token'), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenios-token-'));
  try {
    requestTunnelToken(dir, token);
    assert.equal(fs.readFileSync(tunnelTokenFile(dir), 'utf8'), `${token}\n`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Token übernehmen wartet, bis das Host-Skript die Datei löscht', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenios-token-wait-'));
  const token = Buffer.from(JSON.stringify({ a: 'acct', t: '11111111-1111-1111-1111-111111111111', s: 'secret' })).toString('base64');
  try {
    requestTunnelToken(dir, token);
    setTimeout(() => fs.rmSync(tunnelTokenFile(dir)), 50);
    assert.equal(await waitForTunnelApplied(dir, { timeoutMs: 1000, intervalMs: 20 }), true);
    requestTunnelToken(dir, token);
    assert.equal(await waitForTunnelApplied(dir, { timeoutMs: 80, intervalMs: 20 }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Selbstsigniertes Zertifikat ist gültig und enthält IPs', () => {
  const { cert } = createSelfSignedCert({ ips: ['192.168.178.20'], dnsNames: ['xenia.local'] });
  const x = new crypto.X509Certificate(cert);
  assert.ok(x.verify(x.publicKey));
  assert.equal(x.checkIP('192.168.178.20'), '192.168.178.20');
  assert.equal(x.checkHost('xenia.local'), 'xenia.local');
  assert.ok(new Date(x.validTo) > new Date(Date.now() + 365 * 86400e3));
});

test('JsonStore: Beschädigtes bleibt erhalten, Schreibfehler beenden den Server nicht', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenios-store-'));
  try {
    const file = path.join(dir, 'shots.json');
    assert.deepEqual(new JsonStore(file, { shots: [] }).data, { shots: [] }, 'fehlende Datei: Anfangswert');
    const broken = '{"shots":[{"id":"a"}';
    fs.writeFileSync(file, broken);
    const s = new JsonStore(file, { shots: [] });
    assert.deepEqual(s.data, { shots: [] });
    s.flush();
    const kept = fs.readdirSync(dir).filter((n) => n.startsWith('shots.json.defekt-'));
    assert.equal(kept.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), broken, 'Speichern lässt die beschädigte Datei in Ruhe');
    fs.writeFileSync(file, 'null');
    assert.deepEqual(new JsonStore(file, { shots: [] }).data, { shots: [] }, 'kein Objekt zählt als beschädigt');
    assert.throws(() => new JsonStore(dir, {}), /nicht lesbar/, 'andere Lesefehler brechen ab');

    // Ein Ordner als Zwischendatei lässt das Schreiben scheitern; eine nicht abgefangene Ausnahme ließe den Test durchfallen
    const blocked = path.join(dir, 'x.json');
    fs.mkdirSync(`${blocked}.tmp`);
    const b = new JsonStore(blocked, { a: 1 });
    b.save(0);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(b.timer, 'neuer Versuch ist geplant');
    fs.rmdirSync(`${blocked}.tmp`);
    b.flush();
    assert.deepEqual(JSON.parse(fs.readFileSync(blocked, 'utf8')), { a: 1 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Sicherung: ZIP packen und wieder lesen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenios-bak-'));
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ logLevel: 'warn', dataDir: '.' }) + '\n');
    fs.writeFileSync(path.join(dir, 'shots.json'), JSON.stringify({ shots: [{ id: 's1' }] }));
    fs.writeFileSync(path.join(dir, 'secret.key'), 'test-key\n');
    const { buffer, filename } = packBackup({ configFile: path.join(dir, 'config.json'), dataDir: dir, version: '2.1.0' });
    assert.match(filename, /^xenios-\d{4}-\d{2}-\d{2}\.zip$/);
    const parsed = await readBackup(buffer);
    assert.equal(parsed.manifest.kind, 'xenios-backup');
    assert.equal(parsed.manifest.app, '2.1.0');
    assert.equal(parsed.config.logLevel, 'warn');
    assert.ok(parsed.files['secret.key']);
    assert.match(parsed.files['shots.json'].toString('utf8'), /s1/);
    await assert.rejects(() => readBackup(Buffer.from('kein zip')), /Sicherung|ZIP/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Wecker-Automatik ohne Server: Uhrzeit von Hand, Maschine zählt nur die Einschaltbefehle
function wakeBench() {
  const on = [];
  const m = { status: 'off' };
  let now = 0;
  const wake = new Wake({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'xenios-wake-')) }, {
    snapshot: () => ({ online: true, statusKey: m.status }),
    power: async (mode) => { m.status = mode; on.push(new Date(now).toTimeString().slice(0, 5)); },
  });
  wake.setConfig({ enabled: true, leadMin: 15 });
  const at = (h, min, s = 0) => new Date(2026, 11, 15, h, min, s).getTime();
  return {
    wake, on, m, at,
    next: () => new Date(wake.store.data.devices.a.next).toTimeString().slice(0, 5),
    report: (t, next, from) => wake.report('a', 'Handy', next, from, t),
    // alle 15 s wie der Server
    run: async (from, to) => { for (now = from; now <= to; now += 15e3) await wake.tick(now); },
  };
}
const XIAOMI = { source: 'com.android.deskclock', maker: 'Xiaomi' };

test('Wecker: beim Stellen kurz aktive Zeit schaltet nicht ein, kurzfristiger Wecker nach 2 min', async () => {
  const b = wakeBench();
  // 15.12.2026: 05:34 kurz 05:43 gemeldet, Sekunden später der richtige Wecker
  b.report(b.at(5, 33, 50), b.at(5, 43));
  await b.run(b.at(5, 33, 55), b.at(5, 34, 30));
  b.report(b.at(5, 34, 35), b.at(7, 55));
  await b.run(b.at(5, 34, 40), b.at(7, 50));
  assert.deepEqual(b.on, ['07:40']);

  const c = wakeBench();
  c.report(c.at(5, 34), c.at(5, 45));
  await c.run(c.at(5, 34), c.at(5, 45));
  assert.deepEqual(c.on, ['05:36']);
});

test('Wecker: verschobener Wecker schaltet wieder ein, geschlummerter nicht', async () => {
  const b = wakeBench();
  b.report(b.at(5, 0), b.at(6, 0));
  await b.run(b.at(5, 44), b.at(5, 46));
  b.m.status = 'off';
  b.report(b.at(5, 50), b.at(7, 0)); // vor dem Klingeln auf 07:00 verschoben
  await b.run(b.at(5, 50), b.at(6, 46));
  assert.deepEqual(b.on, ['05:45', '06:45']);
  b.m.status = 'off';
  b.report(b.at(7, 0), b.at(7, 10)); // geschlummert
  await b.run(b.at(7, 0), b.at(7, 10));
  assert.equal(b.on.length, 2);
});

test('Wecker: Vorstufen der Xiaomi-Uhr (60/15 min vorher) ergeben die echte Weckerzeit', async () => {
  const b = wakeBench();
  b.report(b.at(5, 34), b.at(7, 46), XIAOMI);
  assert.equal(b.next(), '08:46');
  await b.run(b.at(7, 0), b.at(7, 46));
  b.report(b.at(7, 46), b.at(8, 31), XIAOMI);
  assert.equal(b.next(), '08:46');
  await b.run(b.at(7, 46), b.at(8, 31));
  b.report(b.at(8, 31), b.at(8, 46), XIAOMI);
  assert.equal(b.next(), '08:46');
  await b.run(b.at(8, 31), b.at(8, 46));
  assert.deepEqual(b.on, ['08:31']);
  // Danach Schlummern und ein zweiter Wecker: echte Zeit, kein erneutes Einschalten
  b.m.status = 'off';
  b.report(b.at(8, 46), b.at(8, 55), XIAOMI);
  assert.equal(b.next(), '08:55');
  await b.run(b.at(8, 46), b.at(8, 55));
  assert.equal(b.on.length, 1);

  // In weniger als einer Stunde gestellt: erst die späteste Möglichkeit, die nächste Stufe stellt es richtig
  const c = wakeBench();
  c.report(c.at(6, 0), c.at(6, 30), XIAOMI);
  assert.equal(c.next(), '07:30');
  c.report(c.at(6, 30), c.at(6, 45), XIAOMI);
  assert.equal(c.next(), '06:45');

  // Andere Uhr-App auf dem Xiaomi, andere Hersteller und ältere Apps ohne Quelle: unverändert
  for (const from of [{ source: 'com.google.android.deskclock', maker: 'Xiaomi' }, { source: 'com.android.deskclock', maker: 'Google' }, undefined]) {
    const d = wakeBench();
    d.report(d.at(5, 34), d.at(7, 46), from);
    assert.equal(d.next(), '07:46');
  }
});

test('Wecker: Einträge der Sicherheits-App und von Kalendern schalten nicht ein', async () => {
  const SECURITY = { source: 'com.miui.securitycenter', maker: 'Xiaomi' };
  const CALENDAR = { source: 'com.android.providers.calendar', maker: 'Xiaomi' };
  // Ablauf aus dem Log vom 16.12.2026: schaltete um 03:33, 03:36 und 03:38 ein
  const b = wakeBench();
  b.report(b.at(3, 20, 45), b.at(7, 46), XIAOMI);
  b.report(b.at(3, 20, 47), b.at(6, 27), CALENDAR);
  assert.equal(b.next(), '08:46', 'der echte Wecker bleibt');
  b.report(b.at(3, 20, 52), b.at(7, 46), XIAOMI);
  b.report(b.at(3, 31, 32), b.at(3, 41), SECURITY);
  await b.run(b.at(3, 31, 45), b.at(3, 33, 45));
  b.report(b.at(3, 33, 56), b.at(7, 46), XIAOMI);
  b.report(b.at(3, 34, 9), b.at(3, 44), SECURITY);
  await b.run(b.at(3, 34, 15), b.at(3, 44));
  // auch wenn der fremde Eintrag den echten Wecker bis zum Einschalten verdeckt
  b.report(b.at(8, 20), b.at(8, 40), SECURITY);
  await b.run(b.at(3, 44), b.at(8, 46));
  assert.deepEqual(b.on, ['08:31']);

  // Erste Meldung eines Handys ist ein fremder Eintrag: Gerät erscheint ohne Wecker
  const c = wakeBench();
  assert.equal(c.report(c.at(5, 0), c.at(6, 0), SECURITY), null);
  await c.run(c.at(5, 0), c.at(6, 0));
  assert.deepEqual(c.on, []);
  // Andere Wecker-Apps zählen weiter
  c.report(c.at(6, 0), c.at(7, 0), { source: 'com.urbandroid.sleep', maker: 'Xiaomi' });
  await c.run(c.at(6, 0), c.at(7, 0));
  assert.deepEqual(c.on, ['06:45']);
});

test('Log: Zeitstempel in der eingestellten Zeitzone', () => {
  const { TZ } = process.env;
  const { log } = console;
  const lines = [];
  console.log = (l) => lines.push(l);
  try {
    process.env.TZ = 'Asia/Tokyo';
    logger('test').info('Hallo');
  } finally {
    console.log = log;
    if (TZ === undefined) delete process.env.TZ; else process.env.TZ = TZ;
  }
  const logged = Date.parse(`${lines[0].slice(0, 19).replace(' ', 'T')}+09:00`);
  assert.ok(Math.abs(logged - Date.now()) < 5000, lines[0]);
});
