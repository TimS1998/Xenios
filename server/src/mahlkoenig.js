// Mahlkönig-Sync-Cloud: Rezepte aus dem Kaffeeregal als Cloud-Rezepte anlegen, veröffentlichen und (wenn das Konto die
// Plätze des Stores sieht) auf einen Platz der Mühle legen, wie im Web-Dashboard admin.sync.mahlkoenig.com. Ein normales
// Konto darf anlegen, aber keine Plätze belegen: das Rezept kommt dann über die Mahlkönig-App auf die Mühle. Die Schnittstelle ist nicht offiziell (aus dem Code des
// Dashboards gelesen, docs/API-Muehle-E64WS.md Abschnitt 7) und kann sich ohne Ankündigung ändern. Xenios ruft sie nur
// auf, wenn jemand ein Rezept sendet oder das Konto testet.
import path from 'node:path';
import { httpError } from './machine.js';
import { JsonStore } from './store.js';
import { logger } from './log.js';
import { t } from '../web/shared/i18n.js';
import { grinderRecipe } from '../web/shared/shot-analysis.js';

const log = logger('mahlkoenig');

export const SYNC_API = 'https://sync.mahlkoenig.com/api';
const MODEL = 'E64WS';
const SLOTS = 6;
// Zugang gilt laut Dashboard einige Minuten; spätestens dann neu anmelden
const TOKEN_MAX_S = 600;

// Begründung der Cloud aus einer Fehlerantwort: messages[] wie in den Abfragen des Dashboards, sonst message/error,
// sonst {type: Java-Ausnahme, text} (z. B. jakarta.persistence.EntityNotFoundException mit text "null")
export function cloudReason(data) {
  if (!data || typeof data !== 'object') return '';
  const list = Array.isArray(data.messages) ? data.messages : [];
  const texts = list.map((m) => (typeof m === 'string' ? m : m?.text || m?.message || m?.description || m?.key || m?.code || ''))
    .filter(Boolean);
  if (!texts.length) for (const k of ['message', 'error_description', 'error', 'detail', 'title']) if (typeof data[k] === 'string' && data[k]) texts.push(data[k]);
  if (!texts.length) {
    if (typeof data.type === 'string' && data.type) texts.push(data.type.split('.').pop());
    if (typeof data.text === 'string' && data.text && data.text !== 'null') texts.push(data.text);
  }
  return texts.join('; ').replace(/\s+/g, ' ').slice(0, 200);
}

export class SyncCloud {
  constructor(cfg, { fetchImpl = (...a) => globalThis.fetch(...a), base = SYNC_API, store } = {}) {
    this.cfg = cfg;
    this.fetch = fetchImpl;
    this.base = base;
    // Gesendete Rezepte je Bohne und Größe: das vorige wird beim nächsten Senden als veraltet markiert
    this.store = store || new JsonStore(path.join(cfg.dataDir, 'mahlkoenig.json'), { sent: {} });
    this._token = null;
    this._where = null;
  }

  get account() {
    return this.cfg.mahlkoenig || {};
  }

  configured() {
    return Boolean(this.account.email && this.account.password);
  }

  // Nach geänderten Zugangsdaten
  reset() {
    this._token = null;
    this._where = null;
  }

  async _send(method, apiPath, { body, token, query } = {}) {
    const url = new URL(this.base + apiPath);
    for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));
    let res;
    try {
      res = await this.fetch(url.href, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
    } catch (e) {
      const why = e.name === 'TimeoutError' ? t('server.common.timeout') : e.cause?.code || e.message;
      throw httpError(502, t('server.cloud.unreachable', { why }));
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch { /* keine JSON-Antwort */ }
    return { status: res.status, data };
  }

  async _login() {
    if (!this.configured()) throw httpError(409, t('server.cloud.notConfigured'));
    const r = await this._send('POST', '/security-service/auth/token', {
      body: { username: String(this.account.email).trim().toLowerCase(), password: this.account.password },
    });
    if ([400, 401, 403].includes(r.status)) throw httpError(502, t('server.cloud.loginFailed'));
    if (r.status !== 200 || !r.data?.access_token) throw httpError(502, t('server.cloud.failed', { status: r.status, what: 'login' }));
    const s = Number(r.data.expires_in);
    this._token = { access: r.data.access_token, until: Date.now() + (Math.min(s > 60 ? s : TOKEN_MAX_S, TOKEN_MAX_S) - 30) * 1000 };
    log.info('Bei der Mahlkönig-Cloud angemeldet');
  }

  // Aufruf mit Anmeldung; abgelaufener Zugang: einmal neu anmelden
  async _api(method, apiPath, { body, query } = {}) {
    if (!this._token || Date.now() >= this._token.until) await this._login();
    let r = await this._send(method, apiPath, { body, query, token: this._token.access });
    if (r.status === 401) {
      this._token = null;
      await this._login();
      r = await this._send(method, apiPath, { body, query, token: this._token.access });
    }
    const what = apiPath.split('/').slice(-2).join('/');
    const why = r.status < 200 || r.status >= 300 ? cloudReason(r.data) : '';
    const fail = (status, text) => Object.assign(httpError(status, text), { upstream: r.status, reason: why });
    if (r.status === 401 || r.status === 403) throw fail(403, t('server.cloud.forbidden', { status: r.status }));
    if (r.status < 200 || r.status >= 300) {
      log.warn(`${method} ${apiPath}: HTTP ${r.status}${why ? ` – ${why}` : ''}${r.data && !why ? ` – ${JSON.stringify(r.data).slice(0, 300)}` : ''}`);
      throw fail(502, t('server.cloud.failed', { status: r.status, what }) + (why ? `: ${why}` : ''));
    }
    return r.data;
  }

  // Aufruf, den dieses Konto vielleicht nicht darf oder den es nicht gibt: dann null statt Fehler
  async _optional(method, apiPath, opts) {
    try {
      return await this._api(method, apiPath, opts);
    } catch (e) {
      if ([401, 403, 404, 405].includes(e.upstream)) {
        log.info(`${apiPath}: HTTP ${e.upstream} – für dieses Konto nicht verfügbar`);
        return null;
      }
      throw e;
    }
  }

  // Mühle im Konto: Geräteliste des Dashboards (Business-Konto), sonst die der Mahlkönig-App (normales Konto). Store =
  // eingetragene Nummer, sonst der Store der Mühle; ohne Store und ohne Mühle bleibt nur das Anlegen
  async where() {
    if (this._where) return this._where;
    const fixed = Number(this.account.storeId) || null;
    const find = async (apiPath, body) => ((await this._optional('POST', apiPath, { body }))?.items || [])
      .find((d) => [d.model, d.type, d.subType].includes(MODEL)) || null;
    const paging = { pageSize: 50, firstResult: 0, pager: { firstResult: 0, pageSize: 50 } };
    let grinder = await find('/admin-service/device/query', { ...(fixed ? { storeId: fixed } : {}), ...paging });
    let via = grinder ? 'Dashboard' : null;
    if (!grinder) {
      grinder = await find('/mobile-service/device/query', paging);
      if (grinder) via = 'App';
    }
    const name = grinder?.store?.info?.name ?? grinder?.store?.name ?? null;
    this._where = {
      storeId: fixed ?? grinder?.storeId ?? null,
      storeName: typeof name === 'string' ? name : null,
      serial: grinder?.serial ?? null,
      deviceId: grinder?.deviceId ?? null,
    };
    const w = this._where;
    log.info(`Mühle ${grinder ? `${w.serial ?? w.deviceId} (Geräteliste ${via})` : 'nicht gefunden'}, Store ${w.storeId ?? '–'}${fixed ? ' (Einstellungen)' : ''}`);
    return w;
  }

  // Plätze 1–6 der Mühle (slot 0–5) mit dem dort liegenden Cloud-Rezept. Erst die Plätze des Stores (wie im
  // Dashboard), sonst die der Mühle selbst (find-device-slots, im Dashboard-Code nicht zu sehen, nur lesend geprüft);
  // null = keine lesbar, dann nur anlegen. Die Mühle holt ihre Plätze selbst aus der Cloud.
  async slots() {
    const { storeId, deviceId, storeOff } = await this.where();
    let items = null;
    this._slotMode = null;
    if (storeId && !storeOff) {
      items = (await this._optional('POST', '/admin-service/cloud-recipe-slot/query', { body: { model: MODEL, storeId, pageSize: SLOTS, firstResult: 0 } }))?.items ?? null;
      if (items) this._slotMode = 'store';
    }
    if (!items && deviceId) {
      const list = await this._optional('GET', '/admin-service/cloud-recipe-slot/find-device-slots', { query: { deviceId } });
      if (Array.isArray(list)) {
        items = list;
        this._slotMode = 'device';
      }
    }
    if (!items) return null;
    return Array.from({ length: SLOTS }, (_, slot) => {
      const it = items.find((x) => Number(x.slot) === slot);
      return { slot, slotId: it?.slotId ?? null, name: it?.recipe?.name?.trim() || null, cloudRecipeId: it?.recipe?.cloudRecipeId ?? null };
    });
  }

  async view() {
    if (!this.configured()) return { configured: false };
    const slots = await this.slots();
    return { configured: true, ...(await this.where()), slots, slotMode: this._slotMode, sent: this.store.data.sent };
  }

  // Konto testen (Einstellungen): anmelden, Mühle und Plätze suchen
  async probe() {
    const w = await this.where();
    const slots = await this.slots();
    const grinder = w.serial ? t('server.cloud.grinderSerial', { serial: w.serial }) : '';
    if (!slots) return { ok: true, name: t('server.cloud.works'), detail: t('server.cloud.worksCreateOnly') };
    if (this._slotMode === 'device') return { ok: true, name: t('server.cloud.works'), detail: t('server.cloud.worksDevice', { grinder: w.serial || w.deviceId }) };
    return { ok: true, name: t('server.cloud.works'), detail: t('server.cloud.worksDetail', { store: w.storeName || w.storeId, grinder }) };
  }

  // Rezept id auf Platz slot legen: im Store den belegten Platz erst freigeben, an der Mühle selbst ersetzen
  async _place(id, slot) {
    const w = await this.where();
    const list = await this.slots();
    if (!list) throw httpError(409, t('server.cloud.noSlots'));
    const onDevice = () => this._api('POST', '/admin-service/cloud-recipe-slot/put-many', {
      body: [{ deviceId: w.deviceId, slot, recipe: { cloudRecipeId: id }, ...(w.storeId && !w.storeOff ? { storeId: w.storeId } : {}) }],
    });
    if (this._slotMode === 'device') return onDevice();
    if (list[slot].slotId !== null) await this._api('DELETE', '/admin-service/cloud-recipe-slot/', { query: { key: list[slot].slotId } });
    try {
      await this._api('POST', '/admin-service/cloud-recipe-slot/create', { body: { slot, storeId: w.storeId, recipe: { cloudRecipeId: id } } });
    } catch (e) {
      // Store eines anderen Kontos (Store-Nummer des Company-Kontos, angemeldet im normalen Modus): Die Plätze-Abfrage
      // liefert dann leer, das Anlegen „EntityNotFound“. Store bis zur nächsten Anmeldung meiden, Plätze der Mühle versuchen.
      if (e.upstream !== 400 || !/EntityNotFound/.test(e.reason)) throw e;
      w.storeOff = true;
      log.info(`Store ${w.storeId} ist für dieses Konto nicht nutzbar (${e.reason}), versuche die Plätze der Mühle`);
      if ((await this.slots()) && this._slotMode === 'device') return onDevice();
      throw httpError(409, t('server.cloud.slotStoreForeign', { store: w.storeId }));
    }
  }

  // Rezept einer Bohne für eine Größe senden: anlegen, veröffentlichen (danach unveränderlich), optional auf Platz
  // slot (0–5) legen. Das zuletzt für diese Bohne und Größe gesendete Rezept wird als veraltet markiert. Klappt nur der
  // Platz nicht, bleibt das Rezept angelegt: Antwort mit slot null und slotError.
  async send(bean, size, { slot = null } = {}) {
    if (!['single', 'double'].includes(size)) throw httpError(400, t('server.cloud.badSize'));
    if (slot !== null && !(Number.isInteger(slot) && slot >= 0 && slot < SLOTS)) throw httpError(400, t('server.cloud.badSlot'));
    const v = grinderRecipe(bean.recipe, size);
    if (v.missing.length) throw httpError(400, t('server.cloud.missing', { fields: v.missing.map((k) => t(`server.cloud.fieldNames.${k}`)).join(', ') }));
    const name = t(size === 'single' ? 'server.cloud.nameSingle' : 'server.cloud.nameDouble', { name: bean.name.slice(0, 30) });
    const created = await this._api('POST', '/admin-service/cloud-recipe/create', {
      body: {
        model: MODEL,
        name,
        bean: [bean.roaster, bean.name].filter(Boolean).join(' – ').slice(0, 80),
        type: size === 'single' ? 'SingleShot' : 'DoubleShot',
        icon: size === 'single' ? 'SinglePortafilter' : 'DoublePortafilter',
        mode: 'Gbw',
        grindWeight: Math.round(v.grindWeightG * 1000),
        grindTime: 0,
        coarseness: v.coarseness,
        brewWeight: Math.round(v.brewWeightG * 1000),
        brewTime: Math.round(v.brewTimeS * 1000),
        brewTemperature: v.tempC,
        brewRatio: v.ratio,
      },
    });
    const id = created?.cloudRecipeId;
    if (!id) throw httpError(502, t('server.cloud.noRecipeId'));
    await this._api('POST', '/admin-service/cloud-recipe/status', { body: {}, query: { recipeId: id, status: 'PUBLISHED' } });
    let placed = null;
    let slotError = null;
    if (slot !== null) {
      try {
        await this._place(id, slot);
        placed = slot;
      } catch (e) {
        slotError = e.status === 403 ? t('server.cloud.slotForbidden') : e.message;
        log.warn(`Cloud-Rezept „${name}“ angelegt, Platz ${slot + 1} nicht belegt: ${e.message}`);
      }
    }
    const key = `${bean.name}\n${size}`;
    const old = this.store.data.sent[key]?.cloudRecipeId;
    if (old && old !== id) {
      await this._api('POST', '/admin-service/cloud-recipe/status', { body: {}, query: { recipeId: old, status: 'OBSOLETE' } })
        .catch((e) => log.warn(`Altes Cloud-Rezept ${old} nicht als veraltet markiert: ${e.message}`));
    }
    const sent = { cloudRecipeId: id, name, slot: placed, at: new Date().toISOString() };
    this.store.data.sent[key] = sent;
    this.store.save();
    log.info(`Cloud-Rezept „${name}“ (${id}) veröffentlicht${placed !== null ? `, Platz ${placed + 1}` : ''}`);
    return { size, ...sent, ...(slotError ? { slotError } : {}) };
  }
}

export function cloudRoutes(route, { cloud, machine }) {
  route('GET', '/api/mahlkoenig', async () => cloud.view());
  // { bean, sizes: { double: slot|null, single: slot|null } } – slot 0–5 oder null (nur anlegen)
  route('POST', '/api/mahlkoenig/recipes', async ({ body }) => {
    const bean = machine.listBeans({ photos: false }).find((b) => b.name === body?.bean);
    if (!bean) throw httpError(404, t('server.cloud.beanNotFound'));
    const sizes = Object.entries(body?.sizes || {});
    if (!sizes.length) throw httpError(400, t('server.cloud.badSize'));
    const slots = sizes.map(([, s]) => s).filter((s) => s !== null && s !== undefined);
    if (new Set(slots).size !== slots.length) throw httpError(400, t('server.cloud.sameSlot'));
    const sent = [];
    for (const [size, slot] of sizes) sent.push(await cloud.send(bean, size, { slot: slot === null || slot === undefined ? null : Number(slot) }));
    // Plätze neu lesen; scheitert das, sind die Rezepte trotzdem angelegt
    return { sent, slots: await cloud.slots().catch(() => null) };
  });
}
