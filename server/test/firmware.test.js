// Firmware-Prüfung: Versionen aus der Mahlkönig-Seite lesen, mit der Maschine vergleichen, Hinweis je Version ausblenden
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseFirmwarePage, firmwareNewer, firmwareLabel, FirmwareCheck, FIRMWARE_PAGE } from '../src/firmware.js';

const PAGE = `<ul><li><a href="https://downloads.mahlkoenig.de/Service/Xenia-Software-Files-3.110-3.110-5.8.zip" target="_blank">
  Download Mahlkönig Xenia Brew-by-Sync Home Software update [3.110 / 3.110 / 5.8]</a></li></ul>`;

test('Firmware: Versionen aus der Produktseite', () => {
  assert.deepEqual(parseFirmwarePage(PAGE), { esp: '3.110', ui: '3.110', board: '5.8' });
  assert.equal(parseFirmwarePage('<html>ohne Link</html>'), null);
  assert.equal(firmwareLabel({ esp: '3.110', ui: '3.110', board: '5.8' }), '3.110 / 3.110 / 5.8');
});

test('Firmware: neuer als installiert (ESP oder Steuerplatine, numerisch)', () => {
  const latest = { esp: '3.110', ui: '3.110', board: '5.8' };
  assert.equal(firmwareNewer(latest, { esp: '3.87', board: '4.226' }), true); // 110 > 87, nicht als Text
  assert.equal(firmwareNewer(latest, { esp: '3.110', board: '5.8' }), false);
  assert.equal(firmwareNewer(latest, { esp: '3.110', board: '4.226' }), true);
  assert.equal(firmwareNewer(latest, { esp: null, board: null }), false); // Maschine meldet nichts
  assert.equal(firmwareNewer(null, { esp: '3.87', board: '4.226' }), false);
});

function setup({ api = 'bbs', info = { esp: '3.87', firmware: '4.226' }, respond } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xenios-fw-'));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return respond ? respond() : { ok: true, status: 200, text: async () => PAGE };
  };
  const machine = { apiId: api, state: { info } };
  const fw = new FirmwareCheck({ dataDir, firmware: { check: true } }, machine, { fetchImpl, version: 'test' });
  return { fw, calls, dataDir, machine };
}

test('Firmware: Prüfen, Hinweis je Version ausblenden, gespeichert', async () => {
  const { fw, calls, dataDir } = setup();
  const s = await fw.check();
  assert.equal(calls[0].url, FIRMWARE_PAGE);
  assert.match(calls[0].init.headers['User-Agent'], /^Xenios\/test/);
  assert.equal(s.newer, true);
  assert.equal(s.dismissed, false);
  assert.equal(s.latest.label, '3.110 / 3.110 / 5.8');
  assert.deepEqual(s.installed, { esp: '3.87', board: '4.226' });
  assert.equal(fw.dismiss('3.110 / 3.110 / 5.8').dismissed, true);
  fw.stop();
  // nach Neustart noch ausgeblendet; eine neuere Version erscheint wieder
  const again = new FirmwareCheck({ dataDir, firmware: { check: true } }, { apiId: 'bbs', state: { info: { esp: '3.87', firmware: '4.226' } } },
    { fetchImpl: async () => ({ ok: true, status: 200, text: async () => PAGE.replaceAll('3.110', '3.120') }) });
  assert.equal(again.status().dismissed, true);
  const s2 = await again.check();
  assert.equal(s2.latest.label, '3.120 / 3.120 / 5.8');
  assert.equal(s2.dismissed, false);
  again.stop();
});

test('Firmware: alte DBL, ausgeschaltet oder Seite ohne Link', async () => {
  const dbl = setup({ api: 'classic' });
  const s = await dbl.fw.check();
  assert.equal(s.enabled, false);
  assert.equal(dbl.calls.length, 0); // gar nicht erst nachsehen
  const off = setup();
  off.fw.cfg.firmware.check = false;
  assert.equal((await off.fw.check()).enabled, false);
  assert.equal(off.calls.length, 0);
  const broken = setup({ respond: () => ({ ok: true, status: 200, text: async () => '<html></html>' }) });
  const b = await broken.fw.check();
  assert.equal(b.latest, null);
  assert.equal(b.newer, false);
  assert.ok(b.error);
  const down = setup({ respond: () => ({ ok: false, status: 503, text: async () => '' }) });
  assert.match((await down.fw.check()).error, /503/);
});

test('Firmware: beim Abruf nur nachsehen, wenn lange nicht geprüft; nie doppelt gleichzeitig', async () => {
  const { fw, calls } = setup();
  fw.refreshIfStale();
  fw.refreshIfStale(); // läuft schon: kein zweiter Abruf
  await fw.running;
  assert.equal(calls.length, 1);
  fw.refreshIfStale(); // gerade geprüft
  assert.equal(calls.length, 1);
  fw.refreshIfStale(Date.now() + 13 * 3600e3);
  await fw.running;
  assert.equal(calls.length, 2);
});
