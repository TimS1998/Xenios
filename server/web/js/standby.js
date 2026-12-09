// Tablet an der Maschine: im Leerlauf wird Home schwarz und (in der Android-App) ganz dunkel, statt dass der Bildschirm
// ausgeht. Tippen oder ein neuer Bezug macht ihn wieder hell. Nur solange Home offen ist und der Bildschirm anbleibt
// (dashboard.js steuert das). Der Browser kann die Helligkeit nicht ändern, dort bleibt es beim Schwarz.
import { h } from './ui.js';
import { syncAppBars } from './app.js';

const LOW = 0.01; // Helligkeit im Leerlauf (0 schaltet manche Geräte ganz ab)
const FADE_MS = 300;

const brightness = (v) => { try { window.XeniaApp?.setBrightness?.(v); } catch { /* ältere App */ } };
const blackBars = () => { try { window.XeniaApp?.setBars?.('#000000', '#000000'); } catch { /* ältere App */ } };

// idleMs: 0 = aus. hold(true): nicht abdunkeln (z. B. während eines Bezugs).
export function standby() {
  let idleMs = 0;
  let held = false;
  let timer = 0;
  let shade = null;

  const arm = () => {
    clearTimeout(timer);
    if (idleMs > 0 && !held && !shade && document.visibilityState === 'visible') timer = setTimeout(dim, idleMs);
  };

  function dim() {
    // Der erste Fingertipp weckt nur: die Schicht fängt ihn ab, auch während sie ausblendet
    shade = h('div', { class: 'standby-shade', 'aria-hidden': 'true', onpointerdown: (e) => { e.preventDefault(); wake(); } });
    document.body.append(shade);
    requestAnimationFrame(() => requestAnimationFrame(() => shade?.classList.add('on')));
    brightness(LOW);
    blackBars();
  }

  function wake() {
    clearTimeout(timer);
    if (shade) {
      const el = shade;
      shade = null;
      brightness(-1);
      syncAppBars();
      el.classList.remove('on');
      setTimeout(() => el.remove(), FADE_MS);
    }
    arm();
  }

  // Jede Bedienung schiebt das Abdunkeln hinaus
  const activity = () => { if (!shade) arm(); };
  const onKey = () => (shade ? wake() : arm());
  // Im Hintergrund gilt die Helligkeit des Systems; zurück im Vordergrund läuft die Zeit neu
  const onVisibility = () => (document.visibilityState === 'visible' ? arm() : (wake(), clearTimeout(timer)));
  const opts = { capture: true, passive: true };
  document.addEventListener('pointerdown', activity, opts);
  document.addEventListener('wheel', activity, opts);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('visibilitychange', onVisibility);

  return {
    get dimmed() { return Boolean(shade); },
    set(ms) { idleMs = ms > 0 ? ms : 0; if (!idleMs) wake(); else arm(); },
    // Nur ein Wechsel zählt: Home ruft das bei jeder Aktualisierung auf, das darf die Zeit nicht neu starten
    hold(on) {
      if (Boolean(on) === held) return;
      held = Boolean(on);
      if (held) clearTimeout(timer); else arm();
    },
    wake,
    dispose() {
      idleMs = 0;
      wake();
      clearTimeout(timer);
      document.removeEventListener('pointerdown', activity, opts);
      document.removeEventListener('wheel', activity, opts);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
