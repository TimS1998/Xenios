// Mahlkönig-Sync-Cloud: Rezepte aus dem Kaffeeregal als Cloud-Rezepte anlegen, veröffentlichen und auf einen Platz der
// Mühle legen, wie im Web-Dashboard admin.sync.mahlkoenig.com. Die Schnittstelle ist nicht offiziell (aus dem Code des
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
    if (r.status === 401 || r.status === 403) throw httpError(403, t('server.cloud.forbidden', { status: r.status }));
    if (r.status < 200 || r.status >= 300) throw httpError(502, t('server.cloud.failed', { status: r.status, what }));
    return r.data;
  }

  // Store der Mühle: eingetragene Nummer, sonst der Store der ersten E64 WS im Konto
  async where() {
    if (this._where) return this._where;
    const fixed = Number(this.account.storeId) || null;
    const devices = (await this._api('POST', '/admin-service/device/query', { body: { ...(fixed ? { storeId: fixed } : {}), pageSize: 50, firstResult: 0 } }))?.items || [];
    const grinder = devices.find((d) => [d.model, d.type, d.subType].includes(MODEL)) || null;
    const storeId = fixed ?? grinder?.storeId ?? null;
    if (!storeId) throw httpError(409, t('server.cloud.noStore'));
    const name = grinder?.store?.info?.name ?? grinder?.store?.name ?? null;
    this._where = { storeId, storeName: typeof name === 'string' ? name : null, serial: grinder?.serial ?? null };
    return this._where;
  }

  // Plätze 1–6 der Mühle (slot 0–5) mit dem dort liegenden Cloud-Rezept
  async slots() {
    const { storeId } = await this.where();
    const items = (await this._api('POST', '/admin-service/cloud-recipe-slot/query', { body: { model: MODEL, storeId, pageSize: SLOTS, firstResult: 0 } }))?.items || [];
    return Array.from({ length: SLOTS }, (_, slot) => {
      const it = items.find((x) => Number(x.slot) === slot);
      return { slot, slotId: it?.slotId ?? null, name: it?.recipe?.name?.trim() || null, cloudRecipeId: it?.recipe?.cloudRecipeId ?? null };
    });
  }

  async view() {
    if (!this.configured()) return { configured: false };
    return { configured: true, ...(await this.where()), slots: await this.slots(), sent: this.store.data.sent };
  }

  // Konto testen (Einstellungen): anmelden und die Mühle finden
  async probe() {
    const w = await this.where();
    return { ok: true, name: t('server.cloud.works'), detail: t('server.cloud.worksDetail', { store: w.storeName || w.storeId, grinder: w.serial ? t('server.cloud.grinderSerial', { serial: w.serial }) : '' }) };
  }

  // Rezept einer Bohne für eine Größe senden: anlegen, veröffentlichen (danach unveränderlich), optional auf Platz
  // slot (0–5) legen. Das zuletzt für diese Bohne und Größe gesendete Rezept wird als veraltet markiert.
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
    if (slot !== null) {
      const { storeId } = await this.where();
      const cur = (await this.slots())[slot];
      if (cur.slotId !== null) await this._api('DELETE', '/admin-service/cloud-recipe-slot/', { query: { key: cur.slotId } });
      await this._api('POST', '/admin-service/cloud-recipe-slot/create', { body: { slot, storeId, recipe: { cloudRecipeId: id } } });
    }
    const key = `${bean.name}\n${size}`;
    const old = this.store.data.sent[key]?.cloudRecipeId;
    if (old && old !== id) {
      await this._api('POST', '/admin-service/cloud-recipe/status', { body: {}, query: { recipeId: old, status: 'OBSOLETE' } })
        .catch((e) => log.warn(`Altes Cloud-Rezept ${old} nicht als veraltet markiert: ${e.message}`));
    }
    const sent = { cloudRecipeId: id, name, slot, at: new Date().toISOString() };
    this.store.data.sent[key] = sent;
    this.store.save();
    log.info(`Cloud-Rezept „${name}“ (${id}) veröffentlicht${slot !== null ? `, Platz ${slot + 1}` : ''}`);
    return { size, ...sent };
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
    return { sent, slots: await cloud.slots() };
  });
}
