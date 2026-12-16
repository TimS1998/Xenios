// Wecker-Automatik: Die Android-App meldet den nächsten Wecker ihres Handys; der Server schaltet die Maschine
// eine einstellbare Zeit vor dem frühesten (berücksichtigten) Wecker ein.
import path from 'node:path';
import { JsonStore } from './store.js';
import { logger } from './log.js';
import { httpError } from './machine.js';
import { t, textEvent } from '../web/shared/i18n.js';

const log = logger('wecker');
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const p2 = (n) => String(n).padStart(2, '0');
const clock = (ms) => `${p2(new Date(ms).getHours())}:${p2(new Date(ms).getMinutes())}`;
const MIN = 60e3;
// Schlummern meldet Android als neuen Wecker kurz nach dem alten: so lange gilt er als derselbe Wecker.
const SNOOZE_MS = 2 * 3600e3;
// So lange muss ein Wecker unverändert stehen, bevor er einschaltet: Beim Stellen ist oft kurz eine andere Zeit aktiv.
const SETTLE_MS = 2 * MIN;
// Ein Handy meldet jeden neuen Wecker sofort. Liegt sein letzter so lange zurück, ist die Meldung tot (App neu installiert).
const STALE_MS = 24 * 3600e3;

export const WAKE_DEFAULTS = {
  enabled: false,
  leadMin: 15,          // so viele Minuten vor dem Wecker einschalten
  steam: null,          // true/false: Dampfkessel mit an/aus; null = wie Startmodus der Maschine
  from: '03:00',        // nur Wecker in diesem Zeitfenster zählen (keine Mittagsschlaf-Wecker)
  to: '11:00',
  days: [0, 1, 2, 3, 4, 5, 6], // Montag = 0
};

// Die Uhr von Xiaomi (MIUI/HyperOS) trägt bei Android nicht den Wecker ein, sondern Vorstufen: mehr als 60 min vorher
// Wecker − 60 min, dann Wecker − 15 min, erst in der letzten Viertelstunde die echte Zeit. Google Uhr ist nicht betroffen.
const isXiaomiClock = ({ source, maker }) => source === 'com.android.deskclock' && /^(xiaomi|redmi|poco)$/i.test(maker || '');
// Android führt als „nächsten Wecker“ auch Einträge anderer Apps: Die Sicherheits-App von Xiaomi stellte sich nachts
// mehrmals einen auf 10 min später, Kalender tragen Termine ein. Beides soll die Maschine nicht einschalten.
const isNoAlarm = (source) => source === 'com.miui.securitycenter' || /\.calendar$/.test(source || '');
const near = (a, b) => Math.abs(a - b) < MIN / 2;

const deviceName = (name) => String(name || t('server.wake.defaultDevice')).slice(0, 60);

// Echte Weckerzeit zur gemeldeten Vorstufe. prev = letzter Stand des Handys (reported = Vorstufe, next = Wecker dazu).
// Ist ein Wecker in weniger als einer Stunde neu gestellt, lässt sich die Stufe nicht erkennen: dann gilt die späteste
// Möglichkeit (nie zu früh einschalten); die nächste Stufe stellt es richtig.
export function xiaomiAlarm(reported, prev, now) {
  if (prev?.reported && prev.next) {
    if (near(reported, prev.reported)) return prev.next;
    if (now > prev.reported - MIN / 2) { // Vorstufe erreicht: jetzt meldet die Uhr die nächste Stufe desselben Weckers
      if (near(reported, prev.next - 15 * MIN) || near(reported, prev.next)) return prev.next;
      if (near(reported, prev.reported + 15 * MIN)) return reported; // es war die 15-Minuten-Stufe
    }
    // Kurz nach dem Klingeln: geschlummert oder der nächste Wecker gleich danach
    const rang = now - prev.next;
    if (rang > -MIN / 2 && rang < 30 * MIN && reported - now <= 15 * MIN) return reported;
  }
  return reported + 60 * MIN;
}

// Benachrichtigung, wenn die Maschine für einen Wecker eingeschaltet wurde
export function wakeEventText(time, device, lang) {
  return { title: t('server.wake.title', null, lang), body: t('server.wake.fired', { time, device }, lang) };
}

export class Wake {
  constructor(cfg, machine, { onEvent, sessionExists } = {}) {
    this.machine = machine;
    this.onEvent = onEvent || (() => {});
    this.sessionExists = sessionExists || (() => true);
    this.store = new JsonStore(path.join(cfg.dataDir, 'wake.json'), { config: { ...WAKE_DEFAULTS }, devices: {}, fired: null });
    this.store.data.config = { ...WAKE_DEFAULTS, ...this.store.data.config };
    this.timer = null;
  }

  // Meldung eines Handys. id = Sitzungs-ID (gekürzt), reported = Zeitpunkt in ms oder null (kein Wecker gestellt),
  // source/maker = Paket der App, die den Wecker gestellt hat, und Hersteller des Handys (ältere Apps melden beides nicht).
  report(id, name, reported, { source, maker } = {}, now = Date.now()) {
    if (reported !== null && !(Number.isFinite(reported) && reported > 0)) throw httpError(400, t('server.wake.badNext'));
    const devices = this.store.data.devices;
    const prev = devices[id];
    if (reported !== null && isNoAlarm(source)) {
      // Android nennt nur den frühesten Eintrag. Der echte Wecker dahinter steht noch, also bleibt der letzte Stand; ist
      // der fremde Eintrag vorbei, meldet das Handy den echten wieder.
      if (prev?.ignored !== reported) log.info(`${prev?.name ?? name}: ${clock(reported)} von ${source} ist kein Wecker, ignoriert`);
      devices[id] = { name: deviceName(name), next: null, since: now, enabled: true, ...prev, ignored: reported, updated: now };
      this.store.save();
      return this.plan(now);
    }
    const staged = reported !== null && isXiaomiClock({ source, maker });
    const next = staged ? xiaomiAlarm(reported, prev, now) : reported;
    const same = prev && prev.next === next;
    devices[id] = {
      name: deviceName(name),
      next,
      ...(staged ? { reported } : {}),
      since: same ? prev.since ?? prev.updated : now, // seit wann genau dieser Wecker gemeldet ist
      updated: now,
      enabled: prev ? prev.enabled : true,
    };
    if (!same) {
      const from = /^[\w.]{1,100}$/.test(source || '') ? `, ${source}` : '';
      log.info(`${devices[id].name}: ${next ? `nächster Wecker ${clock(next)}${staged ? ` (Vorstufe ${clock(reported)})` : ''}${from}` : 'kein Wecker gestellt'}`);
    }
    // höchstens 20 Geräte, älteste Meldungen fliegen raus
    const ids = Object.keys(devices).sort((a, b) => devices[b].updated - devices[a].updated);
    for (const old of ids.slice(20)) delete devices[old];
    this.store.save();
    return this.plan(now);
  }

  setConfig(config = {}, deviceToggles = {}) {
    const c = { ...this.store.data.config };
    if ('enabled' in config) c.enabled = Boolean(config.enabled);
    if ('leadMin' in config) {
      const n = Math.round(Number(config.leadMin));
      if (!(n >= 1 && n <= 120)) throw httpError(400, t('server.wake.badLead'));
      c.leadMin = n;
    }
    if ('steam' in config) c.steam = typeof config.steam === 'boolean' ? config.steam : null;
    for (const k of ['from', 'to']) {
      if (k in config) {
        if (!HHMM.test(String(config[k]))) throw httpError(400, t('server.wake.badTime', { field: k }));
        c[k] = String(config[k]);
      }
    }
    if ('days' in config) {
      const days = [...new Set((Array.isArray(config.days) ? config.days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
      c.days = days;
    }
    this.store.data.config = c;
    for (const [id, on] of Object.entries(deviceToggles || {})) {
      if (this.store.data.devices[id]) this.store.data.devices[id].enabled = Boolean(on);
    }
    this.store.save(0);
    return this.state();
  }

  removeDevice(id) {
    delete this.store.data.devices[id];
    this.store.save(0);
    return this.state();
  }

  // Einträge entfernen, deren Sitzung weg ist (abgemeldet, App neu eingerichtet) oder die seit einem Tag nichts mehr gemeldet haben.
  // Abgewählte Handys bleiben bei bestehender Sitzung, sonst zählten sie nach der nächsten Meldung wieder mit.
  _prune(now = Date.now()) {
    const { devices } = this.store.data;
    let changed = false;
    for (const [id, d] of Object.entries(devices)) {
      const stale = d.enabled && !(d.next > now) && now - d.updated > STALE_MS;
      if (stale || !this.sessionExists(id)) {
        delete devices[id];
        changed = true;
      }
    }
    if (changed) this.store.save();
  }

  // Zählt ein Wecker nach Tag und Zeitfenster?
  _counts(at) {
    const c = this.store.data.config;
    const d = new Date(at);
    const day = (d.getDay() + 6) % 7;
    if (!c.days.includes(day)) return false;
    const m = d.getHours() * 60 + d.getMinutes();
    const from = minutesOf(c.from);
    const to = minutesOf(c.to);
    return from <= to ? m >= from && m <= to : m >= from || m <= to; // Fenster über Mitternacht erlaubt
  }

  // Frühester berücksichtigter Wecker in der Zukunft und der Einschaltzeitpunkt dazu.
  plan(now = Date.now()) {
    const c = this.store.data.config;
    let best = null;
    for (const [id, dev] of Object.entries(this.store.data.devices)) {
      if (!dev.enabled || !dev.next || dev.next <= now) continue;
      if (!this._counts(dev.next)) continue;
      if (!best || dev.next < best.alarm) best = { alarm: dev.next, device: dev.name, id };
    }
    if (!best) return null;
    const since = this.store.data.devices[best.id].since ?? 0;
    return { ...best, at: Math.max(best.alarm - c.leadMin * MIN, since + SETTLE_MS) };
  }

  state() {
    this._prune();
    return {
      config: this.store.data.config,
      devices: Object.entries(this.store.data.devices).map(([id, d]) => ({ id, ...d })),
      plan: this.store.data.config.enabled ? this.plan() : null,
    };
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.tick().catch((e) => log.warn(e.message)), 15000);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  // War der neue Wecker schon gestellt, bevor der alte klingelte, wurde er verschoben statt geschlummert (1 min Spiel
  // für abweichende Uhren).
  _snoozed(p, f) {
    if (!f || f.id !== p.id || p.alarm < f.alarm || p.alarm - f.alarm >= SNOOZE_MS) return false;
    const { since, updated } = this.store.data.devices[p.id];
    return p.alarm === f.alarm || (since ?? updated) >= f.alarm - MIN;
  }

  // Einschalten, sobald der Vorlauf vor dem Wecker erreicht ist (auch wenn der Wecker kurzfristig gestellt wurde).
  async tick(now = Date.now()) {
    this._prune(now);
    if (!this.store.data.config.enabled) return;
    const p = this.plan(now);
    if (!p || now < p.at) return;
    // Schon für diesen Wecker eingeschaltet (auch geschlummert)? Dann nicht erneut, auch wenn inzwischen jemand ausgeschaltet hat.
    if (this._snoozed(p, this.store.data.fired)) return;
    const m = this.machine.snapshot();
    if (!m.online) return; // nächster Versuch in 15 s
    const when = clock(p.alarm);
    try {
      if (m.statusKey === 'off' || m.statusKey === 'eco') {
        await this.machine.power('on', this.store.data.config.steam ?? undefined);
        log.info(`Eingeschaltet für Wecker ${when} (${p.device})`);
        this.onEvent(textEvent({ topic: 'power', tag: 'wake', at: new Date(now).toISOString() }, () => wakeEventText(when, p.device)));
      }
      this.store.data.fired = { id: p.id, alarm: p.alarm };
      this.store.save(0);
    } catch (e) {
      log.warn(`Einschalten für Wecker ${when} fehlgeschlagen: ${e.message}`);
    }
  }
}
