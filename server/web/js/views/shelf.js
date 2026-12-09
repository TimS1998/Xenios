// Kaffeeregal: Bohnen mit Foto, Röstung, Vorrat und Rezept. Die aktive Bohne trägt sich bei jedem Bezug ein und zieht
// ihre Dosis vom Vorrat ab; beim Aktiv setzen geht ihr Rezept (Zielgewicht, Temperatur) auf Wunsch an die Maschine.
import { h, icon, fmt, fmtInt, snackbar, sheet, confirmDialog, switchEl } from '../ui.js';
import { api, subscribe } from '../api.js';
import { roastAge } from '../../shared/shot-analysis.js';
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

// Rezept als Stichpunkte; machine = nur was an die Maschine geht (Zielgewicht, Temperatur)
function recipeParts(r, { machine = false } = {}) {
  if (!r) return [];
  return [
    !machine && r.doseG != null ? t('shots.beans.recipeDose', { g: fmt(r.doseG, r.doseG % 1 ? 1 : 0) }) : null,
    r.targetG != null ? t('shots.beans.recipeTarget', { g: fmtInt(r.targetG) }) : null,
    r.tempC != null ? t('shots.beans.recipeTemp', { c: fmt(r.tempC, r.tempC % 1 ? 1 : 0) }) : null,
    !machine && r.grind ? t('shots.beans.recipeGrind', { grind: r.grind }) : null,
  ].filter(Boolean);
}

const PART = { get targetG() { return t('shots.beans.partTarget'); }, get tempC() { return t('shots.beans.partTemp'); } };

export function shelfView(root) {
  const activeBox = h('div', {});
  const listBox = h('div', {}, h('div', { class: 'empty' }, t('shots.list.loading')));
  root.append(activeBox, listBox);
  let beans = [];
  let open = null; // offenes Fenster einer Bohne: { name, close, body }

  async function load() {
    try {
      beans = (await api('/api/beans')).beans;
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
    const toMachine = recipeParts(b.recipe, { machine: true });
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
        b.active && toMachine.length ? h('div', { class: 'chips bean-stock-actions' },
          h('button', { class: 'chip', onclick: () => applyRecipe(b) }, icon('upload', 's18'), t('shots.beans.applyRecipe'))) : null),
      h('div', { class: 'row bean-actions' },
        b.active
          ? h('button', { class: 'btn text', onclick: () => deactivate() }, t('shots.beans.deactivate'))
          : h('button', { class: 'btn filled', onclick: () => activate(b) }, icon('check', 's18'), t('shots.beans.activate')),
        h('div', { class: 'grow' }),
        h('button', { class: 'btn tonal', onclick: () => editBean(b) }, icon('edit', 's18'), t('shots.beans.edit'))));
  }

  // Aktiv setzen; mit Rezept für die Maschine erst fragen (Übertragen ist vorgewählt)
  async function activate(b) {
    const parts = recipeParts(b.recipe, { machine: true });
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

  function editBean(existing = null) {
    const name = h('input', { class: 'text', maxlength: 60, required: true, value: existing?.name || '', placeholder: t('shots.beans.namePlaceholder') });
    const roaster = h('input', { class: 'text', maxlength: 60, value: existing?.roaster || '', placeholder: t('shots.beans.roasterPlaceholder') });
    const roasted = h('input', { class: 'text', type: 'date', value: existing?.roastedAt || '', max: new Date().toISOString().slice(0, 10) });
    // Packungsgröße: die erste Angabe startet den Vorrat; danach ändert sie nur die Größe (Vorrat über Nachfüllen usw.)
    const stock = h('input', { class: 'text', type: 'number', inputmode: 'numeric', min: 1, max: 5000, step: 1, value: existing?.stockG ?? '', placeholder: t('shots.beans.stockPlaceholder') });
    const r = existing?.recipe || {};
    const num = (value, min, max, step, aria) => h('input', { class: 'text', type: 'number', inputmode: 'decimal', min, max, step, value: value ?? '', 'aria-label': aria });
    const dose = num(r.doseG, 3, 40, 0.1, t('shots.beans.doseLabel'));
    const target = num(r.targetG, 1, 199, 1, t('shots.beans.targetLabel'));
    const temp = num(r.tempC, 60, 96, 0.1, t('shots.beans.tempLabel'));
    const grind = h('input', { class: 'text', maxlength: 12, value: r.grind || '', placeholder: t('shots.beans.grindPlaceholder') });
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
      h('div', { class: 'section-title' }, t('shots.beans.recipe')),
      h('div', { class: 'grid2 even' }, field(t('shots.beans.doseLabel'), dose), field(t('shots.beans.targetLabel'), target), field(t('shots.beans.tempLabel'), temp), field(t('shots.beans.grindLabel'), grind)),
      h('p', { class: 'small muted' }, t('shots.beans.recipeHint')),
      err, ok, remove);
    const close = sheet(existing ? t('shots.beans.editTitle') : t('shots.beans.newTitle'), form);
    setTimeout(() => name.focus(), 200);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      ok.disabled = true;
      try {
        const n = (input) => (input.value === '' ? null : Number(input.value));
        const body = {
          name: name.value.trim(), roaster: roaster.value.trim(), roastedAt: roasted.value || null,
          stockG: stock.value === '' ? null : Number(stock.value), ...(photo !== undefined ? { photo } : {}),
          recipe: { doseG: n(dose), targetG: n(target), tempC: n(temp), grind: grind.value.trim() },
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
