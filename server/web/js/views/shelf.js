// Kaffeeregal: Bohnen mit Foto, Röstung, Vorrat, Rezept und Referenz-Bezug. Die aktive Bohne trägt sich bei jedem
// Bezug ein und zieht ihre Dosis vom Vorrat ab; beim Aktiv setzen geht ihr Rezept (Zielgewicht, Temperatur, mit
// Grind-by-Sync das Druckprofil) auf Wunsch an die Maschine. „An Mühle“ sendet es als Cloud-Rezept an die Mahlkönig
// E64 WS (mit Mahlkönig-Konto am Server) oder zeigt, was in der Mahlkönig-App einzutragen ist.
import { h, icon, fmt, fmtInt, ago, snackbar, sheet, confirmDialog, switchEl } from '../ui.js';
import { api, store, subscribe, machineOn } from '../api.js';
import { navigate } from '../app.js';
import { shotChart } from '../gauge.js';
import { roastAge, recipeWarnings, grinderRecipe } from '../../shared/shot-analysis.js';
import { HELPER_SCRIPTS } from '../../shared/machine-core.js';
import { t } from '../../shared/i18n.js';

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

function beanThumb(b, cls = '') {
  return b.photo
    ? h('img', { class: `bean-thumb ${cls}`, src: b.photo, alt: t('shots.beans.photoAlt', { name: b.name }) })
    : h('span', { class: `bean-thumb empty ${cls}`, 'aria-hidden': 'true' }, icon('bean', 's20'));
}

// Vorrat kurz: „noch ~180 g ≈ 10 Bezüge“
function stockText(st) {
  if (!st) return null;
  if (st.restG <= 0) return t('shots.beans.empty');
  return [t('shots.beans.left', { g: fmtInt(Math.round(st.restG)) }), st.leftShots !== null ? t('shots.beans.leftShots', { n: fmtInt(st.leftShots) }) : null].filter(Boolean).join(' ');
}

// Röstung kurz und Hinweis-Badges (fast leer, Frische)
function beanFacts(b, { stock = true } = {}) {
  const st = b.stock;
  const age = roastAge(b.roastedAt);
  const roast = age ? (age.days === 0 ? t('shots.beans.roastToday') : t('shots.beans.roastDays', { n: fmtInt(age.days) })) : null;
  const badges = [
    st && (st.low || st.restG <= 0) ? h('span', { class: 'badge warn' }, st.restG <= 0 ? t('shots.beans.empty') : t('shots.beans.low')) : null,
    age ? h('span', { class: `badge ${age.state === 'good' ? 'ok' : age.state === 'old' ? 'warn' : 'neutral'}` }, t(`shots.beans.${age.state}`)) : null,
  ].filter(Boolean);
  return { text: [b.roaster || null, stock ? stockText(st) : null, roast].filter(Boolean).join(' · '), badges };
}

const hasProfile = (r) => r?.scriptId != null || Boolean(r?.scriptTitle);
const profileName = (r) => r.scriptTitle || t('shots.beans.scriptN', { id: r.scriptId });

const grams = (g) => fmt(g, g % 1 ? 1 : 0);
// Eine Größe kurz: „Doppelt 18 g → 36 g“, nur Dosis oder nur Ziel; machine = nur das Zielgewicht
function sizePart(label, dose, target, machine) {
  if (target != null && (machine || dose == null)) return t('shots.beans.recipeSizeTarget', { size: label, target: grams(target) });
  if (machine || dose == null) return null;
  return target != null ? t('shots.beans.recipeSizeBoth', { size: label, dose: grams(dose), target: grams(target) }) : t('shots.beans.recipeSizeDose', { size: label, dose: grams(dose) });
}

// Rezept als Stichpunkte; machine = nur was an die Maschine geht (Zielgewichte, Temperatur, mit gbs das Profil)
function recipeParts(r, { machine = false, gbs = false } = {}) {
  if (!r) return [];
  return [
    sizePart(t('shots.beans.sizeSingle'), r.singleDoseG, r.singleG, machine),
    sizePart(t('shots.beans.sizeDouble'), r.doseG, r.targetG, machine),
    r.tempC != null ? t('shots.beans.recipeTemp', { c: fmt(r.tempC, r.tempC % 1 ? 1 : 0) }) : null,
    !machine && r.timeS != null ? t('shots.beans.recipeTime', { s: fmtInt(r.timeS) }) : null,
    !machine && r.grind ? t('shots.beans.recipeGrind', { grind: r.grind }) : null,
    hasProfile(r) && (!machine || gbs) ? t('shots.beans.recipeProfile', { title: profileName(r) }) : null,
  ].filter(Boolean);
}

const sizeLabel = (size) => t(size === 'single' ? 'shots.beans.sizeSingle' : 'shots.beans.sizeDouble');
// Größen mit Dosis und Zielgewicht: daraus wird ein Rezept für die Mühle
const grinderSizes = (r) => ['double', 'single'].map((size) => grinderRecipe(r, size)).filter((v) => v.grindWeightG && v.brewWeightG);

// Werte für die Mühle als Kacheln; fehlende Pflichtwerte als „–“
function grinderValues(v) {
  const val = (x, f) => (x == null ? '–' : f(x));
  const kpi = (k, text) => h('div', { class: 'kpi' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, text));
  return h('div', { class: 'kpis grinder-kpis' },
    kpi(t('shots.beans.grinder.grindWeight'), val(v.grindWeightG, (g) => `${grams(g)} g`)),
    kpi(t('shots.beans.grinder.coarseness'), val(v.coarseness, (u) => `${fmtInt(u)} µm`)),
    kpi(t('shots.beans.grinder.brewWeight'), val(v.brewWeightG, (g) => `${grams(g)} g`)),
    kpi(t('shots.beans.grinder.brewTime'), val(v.brewTimeS, (x) => `${fmtInt(x)} s`)),
    kpi(t('shots.beans.grinder.ratio'), val(v.ratio, (x) => `1:${fmt(x)}`)),
    kpi(t('shots.beans.grinder.temp'), val(v.tempC, (c) => `${fmt(c, c % 1 ? 1 : 0)} °C`)));
}
const missingNote = (v) => h('div', { class: 'bean-warn small' }, h('div', {}, icon('warn', 's16'),
  t('shots.beans.grinder.missing', { fields: v.missing.map((k) => t(`shots.beans.grinder.field.${k}`)).join(', ') })));

// Platz der Mühle (0–5), den der Dialog „An Mühle“ für Doppelt vorwählt: Platz 6
const DOUBLE_SLOT = 5;

const PART = {
  get singleG() { return t('shots.beans.partSingle'); }, get targetG() { return t('shots.beans.partTarget'); }, get tempC() { return t('shots.beans.partTemp'); },
  get scriptId() { return t('shots.beans.partProfile'); },
};

// Skripte der Maschine, die als Druckprofil taugen (eigene, 10–199); null = nicht lesbar
async function machineProfiles() {
  try {
    return (await api('/api/machine/scripts')).scripts.filter((s) => s.id >= 10 && s.id < 200 && !HELPER_SCRIPTS.includes(s.title));
  } catch {
    return null;
  }
}

// Nummer des Profils auf der Maschine: wie beim Übertragen erst Nummer und Titel, sonst über den Titel
function findProfile(list, r) {
  return list.find((s) => s.id === r.scriptId && (!r.scriptTitle || s.title === r.scriptTitle))
    || (r.scriptTitle ? list.filter((s) => s.title === r.scriptTitle).pop() : null) || null;
}

export function shelfView(root) {
  const activeBox = h('div', {});
  const listBox = h('div', {}, h('div', { class: 'empty' }, t('shots.list.loading')));
  root.append(activeBox, listBox);
  let beans = [];
  let gbs = false; // Grind-by-Sync am Server: das Profil im Rezept wird das Profil des Drehknopfs der Mühle
  let open = null; // offenes Fenster einer Bohne: { name, close, body }

  async function load() {
    try {
      const r = await api('/api/beans');
      beans = r.beans;
      gbs = r.profileTarget === 'gbs';
      paint();
    } catch (e) {
      listBox.replaceChildren(h('div', { class: 'empty' }, e.message));
    }
  }

  function update(list) {
    beans = list;
    paint();
  }

  function paint() {
    const active = beans.find((b) => b.active);
    activeBox.replaceChildren(
      h('div', { class: 'section-title' }, t('shots.beans.activeTitle')),
      active
        ? h('section', { class: 'card bean-active' }, beanPanel(active))
        : h('section', { class: 'card bean-active none' },
          h('div', { class: 'row' }, h('span', { class: 'bean-thumb empty large', 'aria-hidden': 'true' }, icon('bean')),
            h('div', { class: 'grow' }, h('div', { class: 'title' }, t('shots.beans.noActive')), h('div', { class: 'small muted' }, beans.length ? t('shots.beans.noActiveSub') : t('shots.beans.emptySub'))))));
    const others = beans.filter((b) => !b.active);
    listBox.replaceChildren(
      h('div', { class: 'row shelf-head' }, h('div', { class: 'section-title grow' }, t('shots.beans.shelf')),
        h('button', { class: 'btn tonal', onclick: () => editBean() }, icon('add', 's18'), t('shots.beans.new'))),
      others.length
        ? h('div', { class: 'list' }, others.map(row))
        : h('p', { class: 'muted small shelf-empty' }, beans.length ? t('shots.beans.onlyActive') : t('shots.beans.shelfEmpty')));
    // offenes Fenster einer Bohne mit den neuen Werten neu zeichnen
    if (open) {
      const b = beans.find((x) => x.name === open.name);
      if (b) open.body.replaceChildren(beanPanel(b));
      else open.close();
    }
  }

  function row(b) {
    const f = beanFacts(b);
    return h('div', { class: 'list-item bean-item clickable', role: 'button', tabindex: 0, onclick: () => showBean(b), onkeydown: (e) => { if (e.key === 'Enter') showBean(b); } },
      beanThumb(b),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, b.name), f.text ? h('div', { class: 'sub' }, f.text) : null,
        f.badges.length ? h('div', { class: 'bean-badges' }, f.badges) : null),
      h('button', { class: 'btn text', title: t('shots.beans.activate'), 'aria-label': t('shots.beans.activateAria', { name: b.name }), onclick: (e) => { e.stopPropagation(); activate(b); } },
        icon('check', 's18'), h('span', { class: 'hide-narrow' }, t('shots.beans.activate'))),
      icon('right', 's20 muted'));
  }

  // Eine Bohne im Fenster: alles wie auf der Karte der aktiven Bohne
  function showBean(b) {
    const body = h('div', {}, beanPanel(b));
    const close = sheet(b.name, body, { onClose: () => { open = null; } });
    open = { name: b.name, close, body };
  }

  // Kopf, Vorrat, Rezept und Aktionen einer Bohne (Karte der aktiven Bohne und Fenster)
  function beanPanel(b) {
    const f = beanFacts(b, { stock: false });
    const st = b.stock;
    const of = Math.max(b.stockG || 0, b.baseG ?? b.stockG ?? 0);
    const recipe = recipeParts(b.recipe);
    const toMachine = recipeParts(b.recipe, { machine: true, gbs });
    return h('div', { class: 'bean-panel' },
      h('div', { class: 'row bean-head' }, beanThumb(b, 'large'),
        h('div', { class: 'grow' }, h('h3', {}, b.name), f.text ? h('div', { class: 'small muted' }, f.text) : null,
          f.badges.length ? h('div', { class: 'bean-badges' }, f.badges) : null)),
      h('div', { class: 'bean-block' },
        h('div', { class: 'row' }, icon('scale', 's18'), h('div', { class: 'grow' },
          st ? h('div', {}, st.restG <= 0 ? t('shots.beans.empty') : t('shots.beans.stockOf', { g: fmtInt(Math.round(st.restG)), of: fmtInt(of) }),
            st.leftShots !== null && st.restG > 0 ? h('span', { class: 'muted' }, ` · ${t('shots.beans.leftShots', { n: fmtInt(st.leftShots) })}`) : null)
            : h('div', { class: 'muted' }, t('shots.beans.stockNone')))),
        st && of ? h('div', { class: `bar bean-bar${st.low || st.restG <= 0 ? ' low' : ''}`, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': of, 'aria-valuenow': Math.round(st.restG), 'aria-label': t('shots.beans.stockAria') },
          h('i', { style: { width: `${Math.max(0, Math.min(100, (st.restG / of) * 100))}%` } })) : null,
        h('div', { class: 'chips bean-stock-actions' }, st
          ? [
            h('button', { class: 'chip', onclick: () => stockSheet(b, 'add') }, icon('add', 's18'), t('shots.beans.add')),
            h('button', { class: 'chip', onclick: () => stockSheet(b, 'pack') }, t('shots.beans.refill')),
            h('button', { class: 'chip', onclick: () => stockSheet(b, 'rest') }, t('shots.beans.restTitle')),
          ]
          : h('button', { class: 'chip', onclick: () => stockSheet(b, 'pack') }, icon('add', 's18'), t('shots.beans.stockStart')))),
      h('div', { class: 'bean-block' },
        h('div', { class: 'row' }, icon('tune', 's18'), h('div', { class: 'grow' }, recipe.length ? recipe.join(' · ') : h('span', { class: 'muted' }, t('shots.beans.recipeNone')))),
        recipeChips(b, toMachine)),
      refBlock(b),
      h('div', { class: 'row bean-actions' },
        b.active
          ? h('button', { class: 'btn text', onclick: () => deactivate() }, t('shots.beans.deactivate'))
          : h('button', { class: 'btn filled', onclick: () => activate(b) }, icon('check', 's18'), t('shots.beans.activate')),
        h('div', { class: 'grow' }),
        h('button', { class: 'btn tonal', onclick: () => editBean(b) }, icon('edit', 's18'), t('shots.beans.edit'))));
  }

  // Aktionen zum Rezept: an die Maschine, Profil starten (nur aktive Bohne), an die Mühle
  function recipeChips(b, toMachine) {
    const chips = [
      b.active && toMachine.length ? h('button', { class: 'chip', onclick: () => applyRecipe(b) }, icon('upload', 's18'), t('shots.beans.applyRecipe')) : null,
      b.active && hasProfile(b.recipe) ? h('button', { class: 'chip', disabled: !machineOn(), onclick: () => startProfile() }, icon('play', 's18'), t('shots.beans.startProfile')) : null,
      grinderSizes(b.recipe).length ? h('button', { class: 'chip', onclick: () => grinderSheet(b) }, icon('grinder', 's18'), t('shots.beans.toGrinder')) : null,
    ].filter(Boolean);
    return chips.length ? h('div', { class: 'chips bean-stock-actions' }, chips) : null;
  }

  // Rezept an die Mühle: mit Mahlkönig-Konto am Server als Cloud-Rezept senden, sonst die Werte und Schritte für die
  // Mahlkönig-App (auch im Direkt-Modus der App, der keine Cloud kennt)
  async function grinderSheet(b) {
    const sizes = grinderSizes(b.recipe);
    const body = h('div', { class: 'stack' }, h('div', { class: 'empty' }, t('shots.list.loading')));
    const close = sheet(t('shots.beans.grinder.title', { name: b.name }), body);
    const edit = h('button', { type: 'button', class: 'btn text', onclick: () => { close(); editBean(b); } }, icon('edit', 's18'), t('shots.beans.grinder.edit'));
    const direct = store.server?.mode === 'direct';
    let cloud = null;
    let error = null;
    if (!direct) {
      try {
        cloud = await api('/api/mahlkoenig');
      } catch (e) {
        error = e.message;
      }
    }
    body.replaceChildren(cloud?.configured
      ? cloudSend(b, sizes, cloud, edit)
      : grinderGuide(sizes, { error, setup: !direct, close }), cloud?.configured ? '' : edit);
  }

  // Konto ohne lesbare Plätze (normales Mahlkönig-Konto, kein Store): nur anlegen, auf die Mühle über die Mahlkönig-App
  function cloudSend(b, sizes, cloud, edit) {
    const slotsOk = Array.isArray(cloud.slots);
    const err = h('p', { class: 'error', role: 'alert' });
    const result = h('div', { class: 'stack' });
    const send = h('button', { type: 'button', class: 'btn filled wide' }, icon('upload', 's18'), t('shots.beans.grinder.send'));
    const picks = sizes.map((v) => {
      const last = cloud.sent?.[`${b.name}\n${v.size}`];
      const ready = !v.missing.length;
      const pick = { v, on: ready };
      const sel = h('select', { class: 'text', disabled: !ready, 'aria-label': `${t('shots.beans.grinder.slot')} ${sizeLabel(v.size)}` });
      // Plätze mit dem, was dort liegt; nach dem Senden mit dem neuen Stand, die Auswahl bleibt
      pick.fill = (slots, value) => slots && sel.replaceChildren(h('option', { value: '' }, t('shots.beans.grinder.slotNone')),
        ...slots.map((x) => h('option', { value: String(x.slot), selected: value === x.slot },
          x.name ? t('shots.beans.grinder.slotTaken', { n: x.slot + 1, name: x.name }) : t('shots.beans.grinder.slotEmpty', { n: x.slot + 1 }))));
      pick.slot = () => (!slotsOk || sel.value === '' ? null : Number(sel.value));
      // Doppelt standardmäßig auf Platz 6; Einfach auf den zuletzt genutzten, solange der nicht Platz 6 ist
      pick.fill(cloud.slots, v.size === 'double' ? DOUBLE_SLOT : last?.slot !== DOUBLE_SLOT ? last?.slot ?? null : null);
      pick.block = h('div', { class: 'bean-block' },
        h('div', { class: 'row toggle-row' },
          h('div', { class: 'grow' }, h('div', { class: 'title' }, sizeLabel(v.size)),
            last ? h('div', { class: 'small muted' }, t('shots.beans.grinder.lastSent', { name: last.name, when: ago(last.at) })) : null),
          ready ? switchEl({ checked: true, label: sizeLabel(v.size), onChange: (on) => { pick.on = on; sel.disabled = !on; paintSend(); } }) : null),
        grinderValues(v),
        !ready ? missingNote(v) : slotsOk ? h('label', { class: 'field' }, h('span', {}, t('shots.beans.grinder.slot')), sel) : null);
      return pick;
    });
    const paintSend = () => { send.disabled = !picks.some((p) => p.on); };
    paintSend();
    send.onclick = async () => {
      const chosen = picks.filter((p) => p.on);
      send.disabled = true;
      err.textContent = '';
      try {
        const r = await api('/api/mahlkoenig/recipes', { method: 'POST', body: { bean: b.name, sizes: Object.fromEntries(chosen.map((p) => [p.v.size, p.slot()])) } });
        result.replaceChildren(
          ...r.sent.map((x) => h('div', { class: 'row' }, icon('check', 's18'),
            h('span', {}, x.slot !== null ? t('shots.beans.grinder.sentSlot', { name: x.name, n: x.slot + 1 }) : t('shots.beans.grinder.sentOnly', { name: x.name })))),
          ...r.sent.filter((x) => x.slotError).map((x) => h('div', { class: 'bean-warn small' }, h('div', {}, icon('warn', 's16'), x.slotError))),
          h('p', { class: 'small muted' }, t('shots.beans.grinder.appHint')));
        for (const p of picks) p.fill(r.slots, p.slot());
        snackbar(t('shots.beans.grinder.done'));
      } catch (e) {
        err.textContent = e.message;
      } finally {
        paintSend();
      }
    };
    return h('div', { class: 'stack' },
      h('p', { class: 'small muted' }, cloud.storeId ? t('shots.beans.grinder.account', { store: cloud.storeName || cloud.storeId }) : t('shots.beans.grinder.accountNoStore')),
      ...picks.map((p) => p.block),
      slotsOk ? null : h('p', { class: 'small muted' }, t('shots.beans.grinder.createOnly')),
      h('p', { class: 'small muted' }, t('shots.beans.grinder.publishHint')),
      err, send, result, edit);
  }

  function grinderGuide(sizes, { error, setup, close }) {
    return h('div', { class: 'stack' },
      error ? h('div', { class: 'bean-warn small' }, h('div', {}, icon('warn', 's16'), error)) : null,
      h('p', { class: 'muted' }, t('shots.beans.grinder.guideIntro')),
      ...sizes.map((v) => h('div', { class: 'bean-block' }, h('div', { class: 'title' }, sizeLabel(v.size)), grinderValues(v), v.missing.length ? missingNote(v) : null)),
      h('ol', { class: 'small' },
        h('li', {}, t('shots.beans.grinder.step1')),
        h('li', {}, t('shots.beans.grinder.step2')),
        h('li', {}, t('shots.beans.grinder.step3'))),
      setup ? h('div', { class: 'row' }, h('div', { class: 'grow small muted' }, t('shots.beans.grinder.setupHint')),
        h('button', { type: 'button', class: 'btn tonal', onclick: () => { close(); open?.close(); navigate('/einstellungen/muehle'); } }, t('shots.beans.grinder.setup'))) : null);
  }

  // Referenz-Bezug der Bohne: Kurve (öffnet den Bezug), Eckdaten und „Als Rezept übernehmen“
  function refBlock(b) {
    const ref = b.reference;
    if (!ref) return h('div', { class: 'bean-block' }, h('div', { class: 'row' }, icon('profile', 's18'), h('div', { class: 'grow small muted' }, t('shots.beans.refNone'))));
    const openShot = () => { open?.close(); navigate(`/bezuege/bezug?id=${encodeURIComponent(ref.id)}`); };
    const facts = [
      ago(ref.endedAt),
      ref.yieldG != null ? (ref.doseG != null ? t('shots.beans.refYield', { dose: fmt(ref.doseG), yield: fmt(ref.yieldG) }) : t('shots.beans.refYieldOnly', { yield: fmt(ref.yieldG) })) : null,
      ref.timeS != null ? t('shots.beans.refTime', { s: fmt(ref.timeS, 0) }) : null,
      ref.scriptTitle || null,
    ].filter(Boolean).join(' · ');
    return h('div', { class: 'bean-block' },
      h('div', { class: 'row' }, icon('profile', 's18'), h('div', { class: 'grow' }, h('div', {}, t('shots.beans.refTitle')), h('div', { class: 'small muted' }, facts))),
      ref.curve ? h('div', { class: 'chart-box bean-ref-chart clickable', role: 'button', tabindex: 0, 'aria-label': t('shots.beans.refChart'), onclick: openShot, onkeydown: (e) => { if (e.key === 'Enter') openShot(); } },
        shotChart(ref.curve, { width: 320, height: 110, minSeconds: 20 })) : null,
      h('div', { class: 'chips bean-stock-actions' },
        h('button', { class: 'chip', onclick: () => editBean(b, { fromRef: true }) }, icon('tune', 's18'), t('shots.beans.refUse')),
        h('button', { class: 'chip', onclick: openShot }, icon('open', 's18'), t('shots.beans.refOpen'))));
  }

  // Druckprofil der aktiven Bohne jetzt starten; mit Zielgewicht Doppelt im Rezept stoppt es dort
  async function startProfile() {
    try {
      const r = await api('/api/beans/active/profile', { method: 'POST' });
      const text = r.stopG ? t('shots.beans.profileStarted', { title: r.title, g: fmtInt(r.stopG) }) : t('shots.scripts.started', { title: r.title || profileName(beans.find((b) => b.active)?.recipe || {}) });
      snackbar(text, { action: t('shots.common.stop'), duration: 6000, onAction: async () => {
        try {
          await api('/api/machine/scripts/stop', { method: 'POST' });
        } catch (e) {
          snackbar(e.message);
        }
      } });
    } catch (e) {
      snackbar(e.status === 502 ? t('shots.common.startFailed') : e.message);
    }
  }

  // Aktiv setzen; mit Rezept für die Maschine erst fragen (Übertragen ist vorgewählt)
  async function activate(b) {
    const parts = recipeParts(b.recipe, { machine: true, gbs });
    let apply = true;
    if (parts.length) {
      const content = h('div', {},
        h('p', { class: 'muted' }, t('shots.beans.activateText')),
        h('div', { class: 'row toggle-row' },
          h('div', { class: 'grow' }, h('div', {}, t('shots.beans.applyRecipe')), h('div', { class: 'small muted' }, parts.join(' · '))),
          switchEl({ checked: true, label: t('shots.beans.applyRecipe'), onChange: (on) => { apply = on; } })));
      if (!(await confirmDialog(t('shots.beans.activateTitle', { name: b.name }), content, t('shots.beans.activate')))) return;
    }
    await setActive(b, apply);
  }

  async function applyRecipe(b) {
    await setActive(b, true);
  }

  async function setActive(b, apply) {
    try {
      const r = await api('/api/beans/active', { method: 'POST', body: { name: b.name, apply } });
      update(r.beans);
      report(b, r.recipe);
    } catch (e) {
      snackbar(e.message);
    }
  }

  // Rückmeldung: aktiv, Rezept übertragen (oder was nicht ging), Mahlgrad als Erinnerung
  function report(b, res) {
    const grind = b.recipe?.grind ? t('shots.beans.grindHint', { grind: b.recipe.grind }) : null;
    if (res?.failed?.length) {
      const parts = res.failed.map((f) => `${PART[f.part] || f.part}: ${f.error}`).join('; ');
      return snackbar(t('shots.beans.recipePartial', { name: b.name, parts }), { duration: 9000 });
    }
    const head = res?.applied?.length ? t('shots.beans.activatedRecipe', { name: b.name }) : t('shots.beans.activated', { name: b.name });
    snackbar([head, grind].filter(Boolean).join(' · '), { duration: grind ? 6000 : 3500 });
  }

  async function deactivate() {
    try {
      update((await api('/api/beans/active', { method: 'POST', body: { name: null } })).beans);
      snackbar(t('shots.beans.deactivated'));
    } catch (e) {
      snackbar(e.message);
    }
  }

  // Vorrat: nachfüllen (Rest + Menge), neue Packung (voll, Röstdatum), Rest korrigieren
  function stockSheet(b, mode) {
    const rest = Math.round(b.stock?.restG ?? 0);
    const value = mode === 'rest' ? rest : b.stockG ?? '';
    const amount = h('input', { class: 'text', type: 'number', inputmode: 'numeric', min: mode === 'rest' ? 0 : 1, max: 5000, step: 1, required: true, value, placeholder: t('shots.beans.stockPlaceholder') });
    const roasted = mode === 'pack' ? h('input', { class: 'text', type: 'date', value: b.roastedAt || '', max: new Date().toISOString().slice(0, 10) }) : null;
    const hint = h('p', { class: 'small muted' });
    const paintHint = () => {
      if (mode === 'add') hint.textContent = t('shots.beans.addHint', { rest: fmtInt(rest), g: fmtInt(rest + (Number(amount.value) || 0)) });
      else if (mode === 'pack') hint.textContent = b.stock ? t('shots.beans.packHint') : t('shots.beans.stockHint');
      else hint.textContent = t('shots.beans.restHint');
    };
    amount.addEventListener('input', paintHint);
    paintHint();
    const err = h('p', { class: 'error', role: 'alert' });
    const ok = h('button', { class: 'btn filled wide', type: 'submit' }, t('common.save'));
    const label = { add: t('shots.beans.addLabel'), pack: t('shots.beans.size'), rest: t('shots.beans.restLabel') }[mode];
    const form = h('form', { class: 'stack' },
      roasted
        ? h('div', { class: 'grid2 even' }, h('label', { class: 'field' }, h('span', {}, label), amount), h('label', { class: 'field' }, h('span', {}, t('shots.beans.roastedAt')), roasted))
        : h('label', { class: 'field' }, h('span', {}, label), amount),
      hint, err, ok);
    const title = { add: t('shots.beans.add'), pack: b.stock ? t('shots.beans.refill') : t('shots.beans.stockStart'), rest: t('shots.beans.restTitle') }[mode];
    const close = sheet(`${title} · ${b.name}`, form);
    setTimeout(() => { amount.focus(); amount.select?.(); }, 200);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      ok.disabled = true;
      const g = Number(amount.value);
      const body = { name: b.name, ...(mode === 'add' ? { addG: g } : mode === 'rest' ? { restG: g } : { stockG: g, refill: true, roastedAt: roasted.value || null }) };
      try {
        update((await api('/api/beans', { method: 'PUT', body })).beans);
        close();
        snackbar(t('shots.beans.stockSaved'));
      } catch (ex) {
        err.textContent = ex.message;
        ok.disabled = false;
      }
    });
  }

  // fromRef: Rezept-Felder mit den Werten des Referenz-Bezugs vorbelegen (Speichern übernimmt sie)
  function editBean(existing = null, { fromRef = false } = {}) {
    const name = h('input', { class: 'text', maxlength: 60, required: true, value: existing?.name || '', placeholder: t('shots.beans.namePlaceholder') });
    const roaster = h('input', { class: 'text', maxlength: 60, value: existing?.roaster || '', placeholder: t('shots.beans.roasterPlaceholder') });
    const roasted = h('input', { class: 'text', type: 'date', value: existing?.roastedAt || '', max: new Date().toISOString().slice(0, 10) });
    // Packungsgröße: die erste Angabe startet den Vorrat; danach ändert sie nur die Größe (Vorrat über Nachfüllen usw.)
    const stock = h('input', { class: 'text', type: 'number', inputmode: 'numeric', min: 1, max: 5000, step: 1, value: existing?.stockG ?? '', placeholder: t('shots.beans.stockPlaceholder') });
    const r = existing?.recipe || {};
    const num = (value, min, max, step, aria) => h('input', { class: 'text', type: 'number', inputmode: 'decimal', min, max, step, value: value ?? '', 'aria-label': aria });
    const singleDose = num(r.singleDoseG, 3, 40, 0.1, t('shots.beans.singleDoseLabel'));
    const single = num(r.singleG, 1, 199, 1, t('shots.beans.singleTargetLabel'));
    const dose = num(r.doseG, 3, 40, 0.1, t('shots.beans.doseLabel'));
    const target = num(r.targetG, 1, 199, 1, t('shots.beans.targetLabel'));
    const temp = num(r.tempC, 60, 96, 0.1, t('shots.beans.tempLabel'));
    const time = num(r.timeS, 10, 80, 1, t('shots.beans.timeLabel'));
    const grind = h('input', { class: 'text', maxlength: 12, value: r.grind || '', placeholder: t('shots.beans.grindPlaceholder') });
    // Druckprofil: Skript der Maschine oder aus einer Datei importiert; cur = Auswahl { scriptId, scriptTitle }
    let cur = { scriptId: r.scriptId ?? null, scriptTitle: r.scriptTitle ?? null };
    let profiles = null; // Skripte der Maschine, null = (noch) nicht gelesen
    let opts = [];
    const profile = h('select', { class: 'text', 'aria-label': t('shots.beans.profileLabel'), onchange: () => {
      cur = profile.value === '' ? { scriptId: null, scriptTitle: null } : { ...opts[Number(profile.value)] };
    } });
    const profileNote = h('p', { class: 'small muted', hidden: true });
    const paintProfiles = () => {
      opts = (profiles || []).map((p) => ({ scriptId: p.id, scriptTitle: p.title }));
      const hit = profiles && hasProfile(cur) ? findProfile(profiles, cur) : null;
      let sel = hit ? opts.findIndex((o) => o.scriptId === hit.id) : -1;
      // Nicht (mehr) auf der Maschine oder Maschine nicht erreichbar: die Auswahl bleibt stehen
      if (sel < 0 && hasProfile(cur)) {
        opts.unshift({ ...cur });
        sel = 0;
      }
      profile.replaceChildren(h('option', { value: '' }, t('shots.beans.profileNone')),
        ...opts.map((o, i) => h('option', { value: String(i) }, profileName(o))));
      profile.value = sel < 0 ? '' : String(sel);
      if (sel >= 0) cur = { ...opts[sel] };
    };
    const loadProfiles = async () => {
      profiles = await machineProfiles();
      profileNote.hidden = profiles !== null;
      profileNote.textContent = t('shots.beans.profileUnreadable');
      paintProfiles();
    };
    paintProfiles();
    loadProfiles();
    const features = store.server?.features || {};
    const profileFile = h('input', { type: 'file', accept: '.script,application/json,text/plain', hidden: true, onchange: () => importProfile() });
    const importBtn = features.scriptEditor
      ? h('button', { type: 'button', class: 'btn tonal', title: t('shots.beans.profileImportAria'), 'aria-label': t('shots.beans.profileImportAria'), onclick: () => profileFile.click() }, icon('upload', 's18'), h('span', { class: 'hide-narrow' }, t('shots.beans.profileImport')))
      : null;
    // Profil-Datei (Export aus Xenios oder der Original-Oberfläche) als neues Skript auf die Maschine und gleich wählen
    async function importProfile() {
      const f = profileFile.files?.[0];
      profileFile.value = '';
      if (!f) return;
      if (f.size > 32 * 1024) return snackbar(t('shots.scripts.fileTooBig'));
      importBtn.disabled = true;
      try {
        const res = await api('/api/machine/scripts/import', { method: 'POST', body: { file: await f.text() } });
        profiles = await machineProfiles();
        const made = (profiles || []).filter((p) => p.title === res.name).pop();
        cur = made ? { scriptId: made.id, scriptTitle: made.title } : { scriptId: null, scriptTitle: res.name };
        paintProfiles();
        snackbar(t('shots.scripts.imported', { name: res.name, steps: res.steps }));
      } catch (e) {
        snackbar(e.message);
      } finally {
        importBtn.disabled = false;
      }
    }
    // Werte des Referenz-Bezugs eintragen (nur was er kennt)
    const ref = existing?.reference;
    const fillFromRef = () => {
      // Referenz mit der Taste „Einfach“: deren Felder, sonst Doppelt
      const [d, g] = ref.size === 'single' ? [singleDose, single] : [dose, target];
      if (ref.doseG != null) d.value = ref.doseG;
      if (ref.targetG != null) g.value = ref.targetG;
      if (ref.tempC != null) temp.value = ref.tempC;
      if (ref.timeS != null) time.value = Math.round(ref.timeS);
      if (ref.grind) grind.value = ref.grind;
      if (hasProfile(ref)) {
        cur = { scriptId: ref.scriptId, scriptTitle: ref.scriptTitle };
        paintProfiles();
      }
    };
    const refBtn = ref ? h('button', { type: 'button', class: 'btn text', onclick: () => { fillFromRef(); snackbar(t('shots.beans.refFilled')); } }, icon('profile', 's18'), t('shots.beans.refFill')) : null;
    if (fromRef && ref) fillFromRef();
    // Plausibilität: Hinweise, Speichern geht trotzdem
    const warnBox = h('div', { class: 'bean-warn small', role: 'status' });
    const size = (k) => t(k === 'single' ? 'shots.beans.sizeSingle' : 'shots.beans.sizeDouble');
    const val = (input) => (input.value === '' ? null : Number(input.value));
    const checkRecipe = () => {
      const w = recipeWarnings({ singleDoseG: val(singleDose), singleG: val(single), doseG: val(dose), targetG: val(target), tempC: val(temp) });
      warnBox.replaceChildren(...w.map((x) => h('div', {}, icon('warn', 's16'),
        x.key === 'ratio' ? t('shots.beans.warnRatio', { size: size(x.size), ratio: fmt(x.ratio) }) : t(`shots.beans.warn.${x.key}`))));
    };
    for (const input of [singleDose, single, dose, target, temp]) input.addEventListener('input', checkRecipe);
    checkRecipe();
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
    const remove = existing ? h('button', { type: 'button', class: 'btn text danger-text wide', onclick: async () => { if (await removeBean(existing)) close(); } }, icon('del', 's18'), t('shots.beans.removeTitle')) : null;
    const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
    const form = h('form', { class: 'stack' },
      h('div', { class: 'row bean-photo-row' }, preview, h('div', { class: 'grow' }, h('div', { class: 'small muted' }, t('shots.beans.photo')), h('div', { class: 'row' }, pick, removePhoto)), file),
      field(t('shots.beans.name'), name),
      field(t('shots.beans.roaster'), roaster),
      h('div', { class: 'grid2 even' }, field(t('shots.beans.roastedAt'), roasted), field(existing?.stock ? t('shots.beans.size') : t('shots.beans.stock'), stock)),
      h('p', { class: 'small muted' }, existing?.stock ? t('shots.beans.sizeHint') : t('shots.beans.stockHint')),
      h('div', { class: 'row shelf-head' }, h('div', { class: 'section-title grow' }, t('shots.beans.recipe')), refBtn),
      h('div', { class: 'grid2 even' },
        field(t('shots.beans.singleDoseLabel'), singleDose), field(t('shots.beans.doseLabel'), dose),
        field(t('shots.beans.singleTargetLabel'), single), field(t('shots.beans.targetLabel'), target),
        field(t('shots.beans.timeLabel'), time), field(t('shots.beans.tempLabel'), temp),
        field(t('shots.beans.grindLabel'), grind)),
      warnBox,
      h('div', { class: 'field' }, h('span', {}, t('shots.beans.profileLabel')), h('div', { class: 'row bean-profile-row' }, profile, importBtn, profileFile)),
      profileNote,
      h('p', { class: 'small muted' }, t('shots.beans.recipeHint')),
      err, ok, remove);
    const close = sheet(existing ? t('shots.beans.editTitle') : t('shots.beans.newTitle'), form);
    // Vom Referenz-Bezug aus: gleich zum Rezept
    setTimeout(() => (fromRef ? dose.scrollIntoView({ block: 'center' }) : name.focus()), 200);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      ok.disabled = true;
      try {
        const n = (input) => (input.value === '' ? null : Number(input.value));
        const body = {
          name: name.value.trim(), roaster: roaster.value.trim(), roastedAt: roasted.value || null,
          stockG: stock.value === '' ? null : Number(stock.value), ...(photo !== undefined ? { photo } : {}),
          recipe: { singleDoseG: n(singleDose), singleG: n(single), doseG: n(dose), targetG: n(target), tempC: n(temp), timeS: n(time), grind: grind.value.trim(), scriptId: cur.scriptId, scriptTitle: cur.scriptTitle },
          ...(existing ? { rename: existing.name } : {}),
        };
        const res = await api('/api/beans', { method: existing ? 'PUT' : 'POST', body });
        if (open && existing && open.name === existing.name) open.name = body.name;
        close();
        update(res.beans);
        snackbar(existing ? t('shots.beans.changed') : t('shots.beans.created'));
      } catch (ex) {
        err.textContent = ex.message;
        ok.disabled = false;
      }
    });
  }

  async function removeBean(b) {
    if (!(await confirmDialog(t('shots.beans.removeConfirmTitle'), t('shots.beans.removeConfirmText', { name: b.name }), t('shots.beans.remove'), 'danger'))) return false;
    try {
      update((await api(`/api/beans/${encodeURIComponent(b.name)}`, { method: 'DELETE' })).beans);
      return true;
    } catch (e) {
      snackbar(e.message);
      return false;
    }
  }

  load();
  // Neuer Bezug → Vorrat aktualisieren
  return subscribe((part, ev) => {
    if (part === 'event' && ev?.topic === 'shot') load();
  });
}
