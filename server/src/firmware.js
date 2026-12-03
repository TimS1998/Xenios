// Neue Firmware der Xenia (Brew-by-Sync) erkennen. Mahlkönig verlinkt sie auf der Produktseite als
// Xenia-Software-Files-<ESP>-<Oberfläche>-<Steuerplatine>.zip (Reihenfolge wie die Dateien im Paket, siehe
// docs/API-Xenia.md „Firmware-Update“). Der Server sieht zweimal am Tag nach und vergleicht mit dem, was die Maschine
// meldet (ESP_FW_*, FW_VERSION_*). Installiert wird weiter nur über die Original-Oberfläche der Maschine.
import path from 'node:path';
import { JsonStore } from './store.js';
import { compareVersions, GITHUB_REPO } from './update.js';
import { logger } from './log.js';
import { t } from '../web/shared/i18n.js';

const log = logger('firmware');

export const FIRMWARE_PAGE = 'https://www.mahlkoenig.com/en-de/products/xenia-brew-by-sync';
const CHECK_EVERY_MS = 12 * 3600e3;
const FIRST_CHECK_MS = 60e3;
const VER = '(\\d+(?:\\.\\d+)+)';
const FILE_RE = new RegExp(`Xenia-Software-Files-${VER}-${VER}-${VER}\\.zip`, 'i');

/** Versionen aus der Produktseite: { esp, ui, board } oder null */
export function parseFirmwarePage(html) {
  const m = FILE_RE.exec(String(html || ''));
  return m ? { esp: m[1], ui: m[2], board: m[3] } : null;
}

/** So schreibt Mahlkönig die Versionen auch: „3.110 / 3.110 / 5.8“ */
export const firmwareLabel = (v) => (v ? `${v.esp} / ${v.ui} / ${v.board}` : null);

/** Neuer als installiert? WLAN-Modul (ESP) oder Steuerplatine; was die Maschine nicht meldet, zählt nicht */
export function firmwareNewer(latest, installed) {
  if (!latest || !installed) return false;
  const older = (have, avail) => Boolean(have && avail) && compareVersions(have, avail) < 0;
  return older(installed.esp, latest.esp) || older(installed.board, latest.board);
}

export class FirmwareCheck {
  constructor(cfg, machine, { fetchImpl = globalThis.fetch, version = '' } = {}) {
    this.cfg = cfg;
    this.machine = machine;
    this.fetchImpl = fetchImpl;
    this.version = version;
    this.store = new JsonStore(path.join(cfg.dataDir, 'firmware.json'), { latest: null, checkedAt: null, error: null, dismissed: null });
    this.timer = null;
    this.running = null;
  }

  /** Nur für die Xenia mit Brew-by-Sync-Firmware (die Seite gilt nicht für die alte DBL) und wenn eingeschaltet */
  get enabled() {
    return this.cfg.firmware?.check !== false && this.machine.apiId !== 'classic';
  }

  installed() {
    const i = this.machine.state.info;
    const ok = (v) => (/^\d+\.\d+$/.test(String(v || '')) ? v : null);
    if (!i) return null;
    return { esp: ok(i.esp), board: ok(i.firmware) };
  }

  /**
   * Gerade eingeschaltet oder lange nicht geprüft: beim Abruf des Stands nachsehen. Noch nie geprüft: auf das Ergebnis
   * warten (sonst fehlt der Hinweis beim ersten Öffnen), sonst im Hintergrund.
   */
  async refreshIfStale(now = Date.now()) {
    const at = Date.parse(this.store.data.checkedAt || '') || 0;
    if (!this.enabled || now - at <= CHECK_EVERY_MS) return this.status();
    const run = this.running || this.check();
    if (!at) return run.catch(() => this.status());
    run.catch(() => {});
    return this.status();
  }

  check() {
    if (!this.enabled) return Promise.resolve(this.status());
    this.running ??= this._check().finally(() => { this.running = null; });
    return this.running;
  }

  async _check() {
    const d = this.store.data;
    try {
      const res = await this.fetchImpl(FIRMWARE_PAGE, {
        headers: { Accept: 'text/html', 'User-Agent': `Xenios/${this.version} (+https://github.com/${GITHUB_REPO})` },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(t('server.firmware.httpStatus', { status: res.status }));
      const found = parseFirmwarePage(await res.text());
      if (!found) throw new Error(t('server.firmware.noLink'));
      if (firmwareLabel(found) !== firmwareLabel(d.latest)) log.info(`Firmware auf der Mahlkönig-Seite: ${firmwareLabel(found)}`);
      d.latest = found;
      d.error = null;
    } catch (e) {
      d.error = e.name === 'TimeoutError' ? t('server.firmware.noAnswer') : (e.cause?.code || e.message);
      log.debug(`Firmware-Prüfung: ${d.error}`);
    }
    d.checkedAt = new Date().toISOString();
    this.store.save();
    return this.status();
  }

  status() {
    const d = this.store.data;
    const installed = this.installed();
    const latest = firmwareLabel(d.latest);
    const newer = this.enabled && firmwareNewer(d.latest, installed);
    return {
      enabled: this.enabled,
      page: FIRMWARE_PAGE,
      latest: d.latest ? { ...d.latest, label: latest } : null,
      installed,
      newer,
      // ausgeblendet gilt nur für genau diese Version; eine neuere erscheint wieder
      dismissed: Boolean(latest) && d.dismissed === latest,
      checkedAt: d.checkedAt,
      error: d.error,
    };
  }

  dismiss(label) {
    if (typeof label !== 'string' || label.length > 40) return this.status();
    this.store.data.dismissed = label;
    this.store.save();
    return this.status();
  }

  start() {
    if (this.timer) return;
    const tick = (delayMs) => {
      this.timer = setTimeout(() => {
        this.check().catch(() => {}).finally(() => { if (this.timer) tick(CHECK_EVERY_MS); });
      }, delayMs);
      this.timer.unref?.();
    };
    tick(FIRST_CHECK_MS);
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.store.flush();
  }
}
