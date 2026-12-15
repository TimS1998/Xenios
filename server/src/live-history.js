// Verlauf der Sensorwerte für die Kachel „Verlauf“ und das Widget „Verlauf“. Der Server fragt die Maschine ohnehin
// regelmäßig ab, auch ohne offene App, und merkt sich dabei im eingestellten Takt (Standard 5 s) Temperaturen und Drücke,
// so lange wie eingestellt (Einstellungen → System → Verlauf). Ist die Abfrage der Maschine dort auf einen längeren Takt
// gestellt, zeichnet er nur so oft auf. Die Datei übersteht Neustarts; geschrieben wird höchstens alle 10 Minuten und
// beim Beenden, das schont die SD-Karte eines Raspberry Pi.
import { JsonStore } from './store.js';

const SAVE_MS = 10 * 60e3;
const r1 = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10 ** d) / 10 ** d);

export class LiveHistory {
  // spanMs, everyMs: liefern die eingestellte Dauer bzw. den Takt (oder feste Zahl); file: null = nur im Speicher
  constructor({ spanMs = () => 10 * 60e3, everyMs = 5000, file = null } = {}) {
    this.spanMs = spanMs;
    this.everyMs = typeof everyMs === 'function' ? everyMs : () => everyMs;
    this.store = file ? new JsonStore(file, { samples: [] }, { compact: true }) : null;
    const saved = this.store?.data.samples;
    // Einträge: [t, Brühgruppe, Brühkessel, Pumpendruck, Dampfdruck]
    this.samples = Array.isArray(saved) ? saved.filter((s) => Array.isArray(s) && s.length === 5 && Number.isFinite(s[0])) : [];
    if (this.store) this.store.data = { samples: this.samples };
  }

  add(m, now = Date.now()) {
    if (!m?.online) return;
    // Uhr zurückgestellt (z. B. Raspberry Pi ohne Uhr nach dem Start): Werte „aus der Zukunft“ verwerfen
    while (this.samples.length && this.samples[this.samples.length - 1][0] > now) this.samples.pop();
    const last = this.samples[this.samples.length - 1];
    // etwas Spielraum (bis 250 ms): die Abfragen kommen nicht auf die Millisekunde genau
    const every = this.everyMs();
    if (last && now - last[0] < every - Math.min(250, every / 4)) return;
    this.samples.push([now, r1(m.temp?.group), r1(m.temp?.boiler), r1(m.pressure?.pump), r1(m.pressure?.steam, 2)]);
    const from = now - this.spanMs();
    let old = 0;
    while (old < this.samples.length && this.samples[old][0] < from) old++;
    if (old) this.samples.splice(0, old);
    if (this.store && !this.store.timer) this.store.save(SAVE_MS);
  }

  // Werte der letzten spanMs (Standard: die ganze eingestellte Dauer), ältester zuerst
  list(now = Date.now(), spanMs = this.spanMs()) {
    const from = now - spanMs;
    return this.samples.filter((s) => s[0] >= from && s[0] <= now);
  }

  flush() {
    this.store?.flush();
  }
}
