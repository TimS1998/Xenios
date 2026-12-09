// Bezugs-Protokoll: alle Bezüge dauerhaft (Server-Datei bzw. App-Speicher), Statistik, Filter, Pflege, CSV-Export.
// Ein Bezug öffnet die Analyse (Kurve mit Vergleich, Kennzahlen, Bewertung).
import { h, icon, fmt, fmtInt, snackbar, sheet, confirmDialog, switchEl } from '../ui.js';
import { api, store, subscribe, hasPaddle } from '../api.js';
import { navigate } from '../app.js';
import { isHidden } from '../prefs.js';
import { shotMetrics, dialIn, shotSeconds, shotTimeMode, roastAge } from '../../shared/shot-analysis.js';
import { TASTE } from '../../shared/machine-core.js';
import { quickRate, adviceNote } from './shot-detail.js';
import { t, locale } from '../../shared/i18n.js';

// Pflege-Aufgabe: was noch bleibt („in 3 Tagen“, „noch 12 Bezüge“, „fällig“) und seit wann („vor 5 Tagen · 23 Bezüge“)
export function careLeft(x) {
  if (x.due) return t('shots.care.dueNow');
  if (x.unit === 'shots') return t('shots.care.leftShots', { n: x.left, count: fmtInt(x.left) });
  return x.left === 1 ? t('shots.care.tomorrow') : t('shots.care.leftDays', { n: x.left, count: fmtInt(x.left) });
}
// Foto der Bohne verkleinern (JPEG, weißer Grund für Logos mit Transparenz): passt als data:-URL in die Bohnen-Liste
async function beanPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url; });
    for (const [side, q] of [[320, 0.82], [240, 0.75], [160, 0.7]]) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const c = h('canvas', { width: Math.max(1, Math.round(img.naturalWidth * k)), height: Math.max(1, Math.round(img.naturalHeight * k)) });
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/jpeg', q);
      if (data.length <= 58000) return data;
    }
    throw new Error('too large');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function beanThumb(b, cls = '') {
  return b.photo
    ? h('img', { class: `bean-thumb ${cls}`, src: b.photo, alt: t('shots.beans.photoAlt', { name: b.name }) })
    : h('span', { class: `bean-thumb empty ${cls}`, 'aria-hidden': 'true' }, icon('coffeeLine', 's20'));
}

// Vorrat kurz: „noch ~180 g ≈ 10 Bezüge“
function stockText(st) {
  if (!st) return null;
  if (st.restG <= 0) return t('shots.beans.empty');
  return [t('shots.beans.left', { g: fmtInt(st.restG) }), st.leftShots !== null ? t('shots.beans.leftShots', { n: fmtInt(st.leftShots) }) : null].filter(Boolean).join(' ');
}

// Vorrat und Röstung kurz: „Rösterei · noch ~180 g ≈ 10 Bezüge · geröstet vor 12 Tagen“ plus Hinweis-Badge
function beanFacts(b) {
  const st = b.stock;
  const age = roastAge(b.roastedAt);
  const left = stockText(st);
  const roast = age ? (age.days === 0 ? t('shots.beans.roastToday') : t('shots.beans.roastDays', { n: fmtInt(age.days) })) : null;
  const badges = [
    st && (st.low || st.restG <= 0) ? h('span', { class: 'badge warn' }, st.restG <= 0 ? t('shots.beans.empty') : t('shots.beans.low')) : null,
    age ? h('span', { class: `badge ${age.state === 'good' ? 'ok' : age.state === 'old' ? 'warn' : 'neutral'}` }, t(`shots.beans.${age.state}`)) : null,
  ].filter(Boolean);
  return { text: [b.roaster || null, left, roast].filter(Boolean).join(' · '), badges };
}

export function careSince(x) {
  if (x.lastAt === null) return t('shots.care.never');
  if (x.daysSince === 0) return t('shots.care.sinceLessThanDay', { shots: fmtInt(x.shotsSince) });
  return t('shots.care.since', { n: x.daysSince, days: fmtInt(x.daysSince), shots: fmtInt(x.shotsSince) });
}

// Backflush starten (direkte Pumpensteuerung, auch aus dem Skripte-Tab): erst nachfragen, dann mit Stopp in der Meldung.
// Er trägt sich nach dem Lauf selbst als erledigt ein.
export async function startBackflush() {
  // Ohne direkte Pumpensteuerung (ältere Firmware der alten Xenia) gar nicht erst nachfragen
  if (!hasPaddle()) return snackbar(t('shots.backflush.noPaddle'));
  let cycles = null;
  try { cycles = (await api('/api/maintenance')).backflush.cycles; } catch { /* ohne Angabe */ }
  const content = h('div', {}, cycles ? h('p', { class: 'muted' }, t('shots.backflush.cyclesConfirm', { n: cycles, count: fmtInt(cycles) })) : null,
    h('p', { class: 'muted' }, t('shots.backflush.checkBlank')), h('p', { class: 'muted' }, t('shots.backflush.checkTray')));
  if (!(await confirmDialog(t('shots.backflush.confirmTitle'), content, t('shots.backflush.start')))) return;
  try {
    await api('/api/maintenance/backflush/run', { method: 'POST' });
    snackbar(t('shots.backflush.running'), { action: t('shots.common.stop'), duration: 8000, onAction: stopBackflush });
  } catch (e) {
    snackbar(e.status === 502 ? t('shots.common.startFailed') : e.message);
  }
}

async function stopBackflush() {
  try { await api('/api/maintenance/backflush/stop', { method: 'POST' }); snackbar(t('shots.backflush.stopping')); } catch (e) { snackbar(e.message); }
}

export function shotsView(root) {
  const dial = h('div', {});
  const care = h('div', {});
  const box = h('div', {}, h('div', { class: 'empty' }, t('shots.list.loading')));
  const beansBox = h('div', {});
  root.append(dial, care, beansBox, box);
  // Anlegen steht unter „Bohnen“, der Export als eigene Option darunter – keine unbeschrifteten Knöpfe in der Kopfzeile
  const csvTile = () => h('div', { class: 'list', style: { 'margin-top': '12px', 'margin-bottom': '12px' } }, // gleicher Abstand oben (Bohnen) und unten (Statistik)
    h('a', { class: 'list-item clickable as-button', href: '/api/shots.csv', download: '' },
      h('span', { class: 'lead' }, icon('download')),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, t('shots.list.csvTitle')), h('div', { class: 'sub' }, t('shots.list.csvSub'))),
      icon('right', 's20 muted')));
  let data = { shots: [], total: 0, beans: [] };
  let filter = 'all';
  let bean = '';
  // Gesamtzeit oder ohne Vorbrühen, wie für den Tab Bezüge eingestellt (Einstellungen → Bezüge)
  const timeMode = () => shotTimeMode(store.machine?.shotTime, 'shots');

  async function load() {
    try {
      const r = await api('/api/shots');
      data = { shots: r.shots, total: r.total ?? r.shots.length, beans: r.beans || [], minShotS: r.minShotS ?? null };
      paint();
      paintDial();
    } catch (e) {
      box.replaceChildren(h('div', { class: 'empty' }, e.message));
    }
    loadCare();
  }

  // Pflege: Erinnerungen (Backflush, Entkalken, Dichtung, Duschsieb, eigene), Backflush starten und Runden
  async function loadCare() {
    if (isHidden('care')) return care.replaceChildren();
    let m;
    try { m = await api('/api/maintenance'); } catch { return care.replaceChildren(); }
    const b = m.backflush;
    const tasks = (m.tasks || []).filter((x) => x.on);
    const dueN = tasks.filter((x) => x.due).length;
    const done = async (x) => {
      try { await api(`/api/maintenance/${encodeURIComponent(x.id)}/done`, { method: 'POST' }); snackbar(t('shots.care.loggedTask', { name: x.name })); loadCare(); } catch (e) { snackbar(e.message); }
    };
    const rows = tasks.map((x) => h('div', { class: `care-task${x.due ? ' due' : ''}` },
      icon(x.due ? 'warn' : 'check', 's20'),
      h('div', { class: 'grow' },
        h('div', {}, x.name, h('span', { class: `small ${x.due ? 'warn-text' : 'muted'}` }, ' · ', careLeft(x))),
        h('div', { class: 'small muted' }, careSince(x))),
      x.id === 'backflush' && hasPaddle() ? h('button', { class: 'btn text', onclick: startBackflush, title: t('shots.backflush.start') }, icon('play', 's18'), h('span', { class: 'hide-narrow' }, t('shots.backflush.start'))) : null,
      h('button', { class: `btn ${x.due ? 'filled' : 'tonal'}`, onclick: () => done(x), 'aria-label': t('shots.care.doneFor', { name: x.name }) }, icon('check', 's18'), t('shots.care.done'))));
    // Runden je Backflush (Rückspülen mit Blindsieb); nur mit direkter Pumpensteuerung, sonst gibt es „Starten“ nicht
    const cyclesSel = h('select', { class: 'text small-select', 'aria-label': t('shots.care.cyclesLabel') },
      [...new Set([3, 5, 8, 10, 12, 15, 20, b.cycles])].sort((a, c) => a - c).map((n) => h('option', { value: n, selected: n === b.cycles }, t('shots.care.cyclesOption', { n }))));
    cyclesSel.addEventListener('change', async () => {
      try { await api('/api/maintenance', { method: 'PUT', body: { cycles: Number(cyclesSel.value) } }); loadCare(); } catch (e) { snackbar(e.message); }
    });
    const showCycles = hasPaddle() && tasks.some((x) => x.id === 'backflush');
    care.replaceChildren(h('section', { class: `card care ${dueN ? 'due' : ''}` },
      h('div', { class: 'row care-head' },
        h('h3', { class: 'grow' }, dueN ? t('shots.care.dueCount', { n: dueN, count: fmtInt(dueN) }) : t('shots.care.heading')),
        h('button', { class: 'btn text', onclick: () => editCare(m.tasks || []) }, icon('tune', 's18'), t('shots.care.edit'))),
      rows.length ? rows : h('p', { class: 'small muted' }, t('shots.care.none')),
      showCycles ? h('div', { class: 'row', style: { 'margin-top': '8px' } }, h('span', { class: 'small muted grow' }, t('shots.care.cycles')), cyclesSel) : null));
  }

  // Aufgaben anpassen: an/aus, Intervall in Tagen oder Bezügen, eigene Aufgaben mit Namen
  function editCare(tasks) {
    const LIMITS = { days: [1, 730], shots: [5, 2000] };
    let list = tasks.map((x) => ({ ...x }));
    const box = h('div', { class: 'list care-edit' });
    const paint = () => box.replaceChildren(...list.map((x, i) => {
      const num = h('input', { class: 'text care-every', type: 'number', inputmode: 'numeric', min: LIMITS[x.unit][0], max: LIMITS[x.unit][1], value: x.every, 'aria-label': t('shots.care.everyLabel', { name: x.name || t('shots.care.newTask') }) });
      num.addEventListener('input', () => { x.every = Math.round(Number(num.value)); });
      const unit = h('select', { class: 'text', 'aria-label': t('shots.care.unitLabel') },
        h('option', { value: 'days', selected: x.unit === 'days' }, t('shots.care.unitDays')),
        h('option', { value: 'shots', selected: x.unit === 'shots' }, t('shots.care.unitShots')));
      unit.addEventListener('change', () => { x.unit = unit.value; num.min = LIMITS[x.unit][0]; num.max = LIMITS[x.unit][1]; });
      const name = x.custom
        ? h('input', { class: 'text', type: 'text', maxlength: 40, value: x.name || '', placeholder: t('shots.care.namePlaceholder'), 'aria-label': t('shots.care.nameLabel') })
        : h('div', { class: 'care-name' }, x.name);
      if (x.custom) name.addEventListener('input', () => { x.name = name.value; });
      return h('div', { class: 'care-edit-row' },
        h('div', { class: 'row' },
          h('div', { class: 'grow' }, name),
          x.custom ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('shots.care.remove'), title: t('shots.care.remove'), onclick: () => { list.splice(i, 1); paint(); } }, icon('del')) : null,
          switchEl({ checked: x.on, label: x.name || t('shots.care.newTask'), onChange: (on) => { x.on = on; } })),
        h('div', { class: 'row care-interval' }, h('span', { class: 'small muted' }, t('shots.care.everyPrefix')), num, unit));
    }));
    paint();
    const add = h('button', { class: 'btn tonal', type: 'button', onclick: () => { list.push({ id: '', name: '', custom: true, on: true, every: 30, unit: 'days' }); paint(); box.lastChild?.querySelector('input')?.focus(); } }, icon('add', 's18'), t('shots.care.add'));
    const save = h('button', { class: 'btn filled', type: 'button', onclick: async () => {
      try {
        await api('/api/maintenance', { method: 'PUT', body: { tasks: list.map(({ id, name, on, every, unit, custom }) => ({ id, on, every, unit, ...(custom ? { name: String(name || '').trim() } : {}) })) } });
        close();
        snackbar(t('shots.care.saved'));
        loadCare();
      } catch (e) { snackbar(e.message); }
    } }, t('common.save'));
    const close = sheet(t('shots.care.editTitle'), h('div', {},
      h('p', { class: 'small muted' }, t('shots.care.editHint')),
      box,
      h('div', { class: 'row', style: { 'margin-top': '12px', 'justify-content': 'space-between' } }, add, save)));
  }

  // Einstell-Assistent: letzten Bezug mit einem Tipp bewerten, danach die Empfehlung für den nächsten
  function paintDial() {
    const last = data.shots[0];
    const age = last ? Date.now() - Date.parse(last.endedAt) : Infinity;
    if (!last || age > 24 * 3600e3) return dial.replaceChildren();
    const n = last.notes || {};
    if (!n.taste && !n.strength) {
      if (age > 3 * 3600e3) return dial.replaceChildren();
      const m = shotMetrics(last);
      const secs = shotSeconds(last, timeMode());
      const facts = [secs !== null ? `${fmt(secs)} s` : null, m.yieldG !== null ? `${fmt(m.yieldG)} g` : null, m.ratio !== null ? `1:${fmt(m.ratio)}` : null].filter(Boolean).join(' · ');
      return dial.replaceChildren(h('section', { class: 'card rate-card' },
        h('div', { class: 'row' }, icon('tune', 's20'), h('div', { class: 'grow' }, h('div', {}, t('shots.rate.askLast')), h('div', { class: 'small muted' }, [new Date(last.endedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }), facts].filter(Boolean).join(' · ')))),
        h('div', { class: 'chips big-chips' }, Object.entries(TASTE).map(([k, label]) => h('button', { class: 'chip', onclick: () => quickRate(last.id, { taste: k, onChange: load }) }, label)))));
    }
    const a = dialIn(last, data.shots.slice(1), timeMode());
    dial.replaceChildren(a ? h('section', { class: 'dial-card' }, h('div', { class: 'section-title' }, t('shots.rate.next')), adviceNote(a, last.dose?.recipe)) : null);
  }

  function paint() {
    const { shots, total } = data;
    if (!shots.length) {
      paintBeans(data.beans || []);
      box.replaceChildren(h('div', { class: 'empty' }, t('shots.list.empty')));
      return;
    }
    const day = (iso) => new Date(iso).toLocaleDateString(locale(), { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    const todayKey = new Date().toDateString();
    const weekAgo = Date.now() - 7 * 86400e3;
    const today = shots.filter((s) => new Date(s.endedAt).toDateString() === todayKey).length;
    const week = shots.filter((s) => Date.parse(s.endedAt) >= weekAgo).length;
    const recent = shots.filter((s) => !s.estimated).slice(0, 10);
    const avg = (f) => {
      const v = recent.map(f).filter((x) => Number.isFinite(x) && x > 0);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    };
    const mode = timeMode();
    const avgTime = avg((s) => (shotSeconds(s, mode) || 0) * 1000);
    const avgRatio = avg((s) => shotMetrics(s).ratio);

    const beans = data.beans?.length ? data.beans : [...new Set(shots.map((s) => s.notes?.bean).filter(Boolean))].map((n) => ({ name: n }));
    const visible = shots.filter((s) => (filter === 'rated' ? s.notes?.rating || s.notes?.taste : filter === 'ref' ? s.notes?.reference : true) && (!bean || s.notes?.bean === bean));
    const chip = (key, label) => h('button', { class: 'chip', 'aria-pressed': String(filter === key), onclick: () => { filter = key; paint(); } }, label);
    const beanSel = beans.length ? h('select', { class: 'text small-select', 'aria-label': t('shots.list.beanAria') },
      h('option', { value: '' }, t('shots.list.allBeans')), beans.map((b) => h('option', { value: b.name, selected: b.name === bean }, b.name))) : null;
    paintBeans(beans);
    beanSel?.addEventListener('change', () => { bean = beanSel.value; paint(); });

    const groups = [];
    for (const s of visible) {
      const key = new Date(s.endedAt).toDateString();
      if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, label: day(s.endedAt), items: [] });
      groups[groups.length - 1].items.push(s);
    }
    box.replaceChildren(
      h('div', { class: 'card' },
        h('div', { class: 'kpis' },
          kpi(t('shots.list.kpiToday'), fmtInt(today)), kpi(t('shots.list.kpiWeek'), fmtInt(week)), kpi(t('shots.list.kpiTotal'), fmtInt(total)),
          kpi(t('shots.list.kpiAvgTime'), avgTime ? `${fmt(avgTime / 1000)} s` : '–'), kpi(t('shots.list.kpiAvgRatio'), avgRatio ? `1:${fmt(avgRatio)}` : '–')),
        h('p', { class: 'muted small' }, t('shots.list.hint')),
        data.minShotS ? h('button', { class: 'btn text', onclick: () => navigate('/einstellungen/bezuege') }, icon('tune', 's18'), t('shots.list.hiddenShort', { s: fmtInt(data.minShotS) })) : null),
      h('div', { class: 'row filter-row' }, h('div', { class: 'chips grow' }, chip('all', t('shots.list.filterAll')), chip('rated', t('shots.list.filterRated')), chip('ref', t('shots.list.filterRef'))), beanSel),
      visible.length ? null : h('div', { class: 'empty' }, t('shots.list.noneForFilter')),
      ...groups.flatMap((g) => [
        h('div', { class: 'section-title' }, g.label),
        h('div', { class: 'list' }, g.items.map((s) => shotRow(s))),
      ]),
      total > shots.length ? h('p', { class: 'muted small', style: { 'text-align': 'center' } }, t('shots.list.shownOf', { shown: shots.length, total })) : null);
  }

  function paintBeans(beans) {
    if (!beans.length) {
      beansBox.replaceChildren(h('section', { class: 'card' },
        h('div', { class: 'row' }, icon('coffeeLine', 's20'),
          h('div', { class: 'grow' }, h('div', {}, t('shots.beans.title')), h('div', { class: 'small muted' }, t('shots.beans.emptySub'))),
          h('button', { class: 'btn tonal', onclick: () => editBean() }, icon('add', 's18'), t('shots.beans.create')))), csvTile());
      return;
    }
    beansBox.replaceChildren(h('section', { class: 'card' },
      h('div', { class: 'row' }, icon('coffeeLine', 's20'), h('div', { class: 'grow' }, h('strong', {}, t('shots.beans.title'))),
        h('button', { class: 'btn text', onclick: () => editBean() }, icon('add', 's18'), t('shots.beans.new'))),
      h('div', { class: 'list', style: { 'margin-top': '8px' } }, beans.map((b) => {
        const f = beanFacts(b);
        return h('div', { class: 'list-item bean-item' },
        beanThumb(b),
        h('div', { class: 'grow' }, h('div', { class: 'title' }, b.name), f.text ? h('div', { class: 'sub' }, f.text) : null,
          f.badges.length ? h('div', { class: 'bean-badges' }, f.badges) : null),
        h('button', { class: 'icon-btn', 'aria-label': t('shots.beans.renameAria', { name: b.name }), title: t('shots.beans.renameTitle'), onclick: () => editBean(b) }, icon('edit', 's20')),
        h('button', { class: 'icon-btn', 'aria-label': t('shots.beans.removeAria', { name: b.name }), title: t('shots.beans.removeTitle'), onclick: () => removeBean(b) }, icon('del', 's20')));
      }))), csvTile());
  }

  function editBean(existing = null) {
    const name = h('input', { class: 'text', maxlength: 60, required: true, value: existing?.name || '', placeholder: t('shots.beans.namePlaceholder') });
    const roaster = h('input', { class: 'text', maxlength: 60, value: existing?.roaster || '', placeholder: t('shots.beans.roasterPlaceholder') });
    const roasted = h('input', { class: 'text', type: 'date', value: existing?.roastedAt || '', max: new Date().toISOString().slice(0, 10) });
    const stock = h('input', { class: 'text', type: 'number', inputmode: 'numeric', min: 1, max: 5000, step: 1, value: existing?.stockG ?? '', placeholder: t('shots.beans.stockPlaceholder') });
    // Neue Packung gleicher Größe: Zähler ab jetzt (eine andere Menge startet ihn ohnehin neu)
    let refill = false;
    const refillBtn = existing?.stockG ? h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: () => {
      refill = !refill;
      refillBtn.setAttribute('aria-pressed', String(refill));
    } }, t('shots.beans.refill')) : null;
    const st = stockText(existing?.stock);
    // Foto: undefined = unverändert, null = entfernen, sonst die neue data:-URL
    let photo;
    const preview = h('div', { class: 'bean-photo-preview' });
    const showPhoto = () => {
      const src = photo === undefined ? existing?.photo : photo;
      preview.replaceChildren(beanThumb({ name: name.value || existing?.name || '', photo: src }, 'large'));
      removePhoto.hidden = !src;
    };
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f) return;
      try {
        photo = await beanPhoto(f);
        showPhoto();
      } catch {
        snackbar(t('shots.beans.photoFail'));
      }
    } });
    const pick = h('button', { type: 'button', class: 'btn tonal', onclick: () => file.click() }, icon('add', 's18'), t('shots.beans.photoPick'));
    const removePhoto = h('button', { type: 'button', class: 'btn text', onclick: () => { photo = null; showPhoto(); } }, t('shots.beans.photoRemove'));
    showPhoto();
    const err = h('p', { class: 'error', role: 'alert' });
    const ok = h('button', { class: 'btn filled wide', type: 'submit' }, existing ? t('common.save') : t('shots.beans.create'));
    const form = h('form', { class: 'stack' },
      h('div', { class: 'row bean-photo-row' }, preview, h('div', { class: 'grow' }, h('div', { class: 'small muted' }, t('shots.beans.photo')), h('div', { class: 'row' }, pick, removePhoto)), file),
      h('label', { class: 'field' }, h('span', {}, t('shots.beans.name')), name),
      h('label', { class: 'field' }, h('span', {}, t('shots.beans.roaster')), roaster),
      h('div', { class: 'grid2' },
        h('label', { class: 'field' }, h('span', {}, t('shots.beans.roastedAt')), roasted),
        h('label', { class: 'field' }, h('span', {}, t('shots.beans.stock')), stock)),
      h('div', { class: 'row bean-stock-row' }, h('div', { class: 'grow small muted' }, st || t('shots.beans.stockHint')), refillBtn),
      err, ok);
    const close = sheet(existing ? t('shots.beans.editTitle') : t('shots.beans.newTitle'), form);
    setTimeout(() => name.focus(), 200);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      ok.disabled = true;
      try {
        const body = {
          name: name.value.trim(), roaster: roaster.value.trim(), roastedAt: roasted.value || null,
          stockG: stock.value === '' ? null : Number(stock.value), refill, ...(photo !== undefined ? { photo } : {}),
          ...(existing ? { rename: existing.name } : {}),
        };
        const r = await api('/api/beans', { method: existing ? 'PUT' : 'POST', body });
        data.beans = r.beans;
        close();
        paint();
        snackbar(existing ? t('shots.beans.changed') : t('shots.beans.created'));
      } catch (ex) {
        err.textContent = ex.message;
        ok.disabled = false;
      }
    });
  }

  async function removeBean(b) {
    if (!(await confirmDialog(t('shots.beans.removeConfirmTitle'), t('shots.beans.removeConfirmText', { name: b.name }), t('shots.beans.remove'), 'danger'))) return;
    try {
      const r = await api(`/api/beans/${encodeURIComponent(b.name)}`, { method: 'DELETE' });
      data.beans = r.beans;
      if (bean === b.name) bean = '';
      paint();
    } catch (e) { snackbar(e.message); }
  }

  function shotRow(s) {
    const time = new Date(s.endedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
    const m = shotMetrics(s);
    const secs = shotSeconds(s, timeMode());
    const amount = m.yieldG ? `${fmt(m.yieldG)} g` : s.volumeMl ? `${fmt(s.volumeMl, 0)} ml` : '–';
    const n = s.notes || {};
    return h('button', { class: 'list-item clickable as-button shot-item', type: 'button', onclick: () => navigate(`/bezuege/bezug?id=${encodeURIComponent(s.id)}`) },
      h('span', { class: 'lead' }, icon(n.reference ? 'check' : 'coffeeLine')),
      h('div', { class: 'grow' },
        h('div', { class: 'title' }, `${time} · ${secs ? `${fmt(secs)} s` : '–'} · ${amount}${m.ratio ? ` · 1:${fmt(m.ratio)}` : ''}`),
        h('div', { class: 'sub' },
          [s.maxPressure ? t('shots.row.maxPressure', { v: fmt(s.maxPressure) }) : null, m.doseG ? t('shots.row.dose', { v: fmt(m.doseG) }) : null, s.script?.title || null, n.bean || null, s.no ? t('shots.row.no', { n: fmtInt(s.no) }) : null].filter(Boolean).join(' · '),
          n.rating ? h('span', { class: 'mini-stars', 'aria-label': t('shots.row.stars', { n: n.rating }) }, ` ${'★'.repeat(n.rating)}`) : null,
          s.estimated ? h('span', { class: 'badge', style: { 'margin-left': '6px' } }, t('shots.row.estimated')) : null)),
      icon('right', 's20'));
  }

  load();
  // Neuer Bezug → Liste aktualisieren
  const un = subscribe((part, ev) => {
    if (part === 'event' && ev?.topic === 'shot') load();
  });
  return un;
}

function kpi(k, v) {
  return h('div', { class: 'kpi' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v));
}
