# Xenios – API des eigenen Servers

Die App spricht **nur** mit dieser API, nie direkt mit Maschine oder Mühle. Alle Antworten sind JSON. Fehler kommen als `{"error":"<Text>"}` mit passendem HTTP-Status (400 ungültig, 401 nicht angemeldet, 403 gesperrt/CSRF, 409 Konflikt, 429 zu viele Versuche, 502 Gerät nicht erreichbar).

## Sicherheit
- **Anmeldung:** `POST /auth/login` setzt ein HttpOnly-Cookie (`__Host-xs` über HTTPS, sonst `xs`), `SameSite=Lax`, gleitend gültig 90 Tage. Der Server speichert nur einen SHA-256-Hash des Tokens (`data/sessions.json`).
- **Android-App:** Statt Cookie geht auch `Authorization: Bearer <token>` (Token aus `POST /auth/device`).
- **CSRF-Schutz:** Jede Anfrage außer GET braucht den Header `X-Xenia: 1`. Ist ein `Origin`-Header gesetzt, muss er zum Host passen.
- **Sprache:** Meldungen des Servers kommen in der Sprache aus `X-Lang` (z. B. `en`), beim Live-Stream aus `?lang=`, sonst aus `Accept-Language`; ohne passende Sprache Deutsch.
- **Brute-Force-Schutz:** Nach 5 Fehlversuchen pro IP 1 min Sperre, danach doppelt so lang, höchstens 1 h. Zusätzlich gilt eine globale Bremse von 30 Fehlversuchen pro 10 min. Das Passwort wird mit scrypt (N = 32768) gehasht.
- **Header:** strenge Content-Security-Policy (`default-src 'self'`, keine Inline-Skripte), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, HSTS über HTTPS.
- **Heimnetz-HTTP (optional, `lan`):** eigener Port ohne Verschlüsselung für die Android-App zu Hause. Proxy-Header werden dort nie ausgewertet.
- **Ersteinrichtung:** Solange kein Passwort gesetzt ist, schreibt der Server beim Start einen 8-stelligen **Einrichtungscode** ins Log. Nur damit lässt sich der Server im Browser einrichten (gleiche Sperre gegen Durchprobieren wie beim Login). Danach antworten die Einrichtungs-Endpunkte mit 409.
- **Server-Einstellungen:** Jeder Wert wird serverseitig geprüft (Adressen nur `http(s)://host[:port]` ohne Pfad, Ports, Zeitzonen, mindestens ein Zugang bleibt offen). Per Umgebungsvariable gesetzte Werte sind gesperrt.
- **Geheimnisse:** Mühlen-Passwort und privater Push-Schlüssel liegen AES-256-GCM-verschlüsselt in `config.json` (an den Feldnamen gebunden). Schlüssel: `XENIOS_SECRET_KEY` / `XENIOS_SECRET_KEY_FILE` oder `data/secret.key`. Die Sicherung unter `/api/admin/backup` enthält `secret.key` und die verschlüsselte Konfiguration.
- **Mühle:** Das Zertifikat wird direkt nach dem TLS-Handshake mit dem gemerkten Fingerprint verglichen, bevor Header, Cookie oder Passwort gesendet werden (ohne TLS-Sitzungswiederaufnahme, damit jedes Mal geprüft wird).
- **App-Shortcuts:** `/?do=on|off|eco|steam` schaltet nur bei Aufrufen ohne fremde Herkunft (`Sec-Fetch-Site` `none`/`same-origin`); ein Link von einer anderen Webseite wird auf `/` umgeleitet.
- **Push:** Abos nur für die Push-Dienste der Browser (Google, Mozilla, Apple, Microsoft).
- **Proxy:** `CF-Connecting-IP` und `X-Forwarded-Proto` werden nur auf dem HTTP-Tunnel-Port und nur von vertrauten Adressen (`trustProxy`) ausgewertet.
- **visualizer.coffee:** Der Server fragt nur `https://visualizer.coffee` ab (keine Weiterleitungen, 12 s Zeitlimit, Antworten höchstens 3 MB), IDs werden vorher als UUID geprüft. Ergebnisse bleiben 10 min (Suche) bzw. 1 h (Bezug) im Speicher, weil visualizer.coffee ausführliche Abfragen auf etwa 10 pro Minute begrenzt.

## Endpunkte

| Methode | Pfad | Body | Antwort |
|---|---|---|---|
| GET | `/healthz` | – | `ok` (ohne Anmeldung, für Monitoring); Header `X-Xenios-Instance` = zufällige Kennung dieses Prozesses (für den Tunnel-Test) |
| GET | `/auth/session` | – | `{"authenticated":bool,"setup":bool}` (`setup` = noch nicht eingerichtet) |
| POST | `/auth/setup/check` | `{"code"}` | Einrichtungscode prüfen (nur vor der Einrichtung) |
| POST | `/auth/setup/probe` | `{"code","kind":"machine"\|"grinder"\|"tunnel","url","password"?}` | Verbindung zu Xenia, Mühle bzw. über den Cloudflare-Tunnel testen: `{ok,name,detail?,fingerprint?,login?}` |
| POST | `/auth/setup` | `{"code","password","machineUrl"?,"grinder"?:{enabled,url,password},"timezone"?}` | Ersteinrichtung abschließen; setzt das Sitzungs-Cookie |
| POST | `/auth/login` | `{"password":"…","remember":true}` | `{"ok":true}` + Cookie |
| POST | `/auth/logout` | – | `{"ok":true}` |
| POST | `/auth/device` | `{"password":"…","name":"Pixel 8"}` | `{"token","cookie","sessionDays"}`: eigene Sitzung für die Android-App (Token als Cookie bzw. `Authorization: Bearer`) |
| GET | `/api/sessions` | – | angemeldete Geräte (`id` gekürzt, `current` = diese Sitzung) |
| DELETE | `/api/sessions/:id` | – | ein Gerät abmelden (`{"self":bool}`) |
| POST | `/api/sessions/revoke-all` | – | alle Geräte abmelden |
| GET | `/api/admin/config` | – | Server-Einstellungen: `values` (Pfad → Wert, Passwörter leer), `secrets` (gesetzt?), `locked` (per Umgebungsvariable), `timezones`, `status` (Version, Zertifikat, gemerktes Mühlen-Zertifikat, Zugänge, Schlüsselquelle …) |
| PUT | `/api/admin/config` | `{"changes":{"machine.url":"http://…","features.paddle":false,…}}` | prüfen, in `config.json` speichern, sofort anwenden; Antwort wie GET plus `applied` |
| POST | `/api/admin/password` | `{"current","next"}` | App-Passwort ändern; alle anderen Sitzungen enden |
| POST | `/api/admin/probe` | `{"kind","url","password"?}` | Verbindungstest (bei gleicher Mühlen-Adresse mit gemerktem Zertifikat und gespeichertem Passwort). `kind: "tunnel"`: ruft `<url>/healthz` auf und prüft, dass dieselbe Instanz antwortet. `kind: "mahlkoenig"` mit `{email, password?, storeId?}`: meldet sich bei der Mahlkönig-Cloud an und sucht die E64 WS (ohne `password` das gespeicherte, wenn die E-Mail gleich ist) |
| POST | `/api/admin/grinder/unpin` | – | gemerktes Zertifikat der Mühle vergessen |
| POST | `/api/admin/tls/renew` | – | HTTPS-Zertifikat neu erzeugen (sofort aktiv) |
| GET | `/api/admin/update` | – | Versionsstand: `{current,latest,newer,helper,job}` (`helper` = Update-Dienst von `install.sh` lebt) |
| POST | `/api/admin/update` | – | Aktualisierung anfordern; der Host-Dienst holt Image/Git und startet neu |
| GET | `/api/admin/backup` | – | ZIP mit `config.json`, `secret.key`, Bezügen, Zeitplänen, Sitzungen, Zertifikat (wie ein Passwort aufbewahren) |
| POST | `/api/admin/backup` | ZIP-Körper (`application/zip`) | dieselbe Datei einspielen; ersetzt die Dateien, diese Sitzung bleibt. 400, wenn das App-Passwort darin fehlt |
| GET | `/api/state` | – | `{machine, grinder, server}` (siehe unten) |
| GET | `/api/stream` | – | **Server-Sent Events**: `snapshot`, `machine`, `grinder`, `event`, `server` (Funktionen geändert); höchstens 50 gleichzeitig |
| GET | `/api/shots` | – | Bezugs-Protokoll (bis 500 Einträge, Druckkurven für die neuesten 20), `total`, `beans` (wie `/api/beans`) |
| GET | `/api/shots/settings` | – | `{"minShotS":15,"limits":{"min":0,"max":60},"defaultMinShotS":15,"defaultDoseG":null,"shotTime":{…},"shotPollMs":300,"pollLimits":{"min":100,"max":1000},"defaultShotPollMs":300}`: Mindestdauer eines Bezugs, Standard-Dosis, angezeigte Zeit, Abfrage-Takt beim Bezug |
| PUT | `/api/shots/settings` | `{"minShotS":0..60}`, `{"shotPollMs":100..1000 \| null}` … | Mindestdauer setzen. Kürzere Pumpvorgänge (Backflush, Spülen, Fehler) werden nicht protokolliert; ältere kürzere Einträge werden nicht mehr gelistet (bewertete/notierte bleiben sichtbar, gelöscht wird nichts). `shotPollMs`: Pause zwischen zwei Abfragen der Maschine während eines Bezugs (ms), `null` = Standard des Servers (`machine.pollActiveMs`) |
| GET | `/api/shots/:id` | – | ein Bezug mit Kurve, `compare` (bis 5 frühere: gleiches Skript, gleiche Bohne, sonst die letzten), `reference` (Referenz-Bezug), `beans` (ohne Fotos), `advice` (Einstell-Assistent), `lastGrind` (µm vom Mahlvorgang oder zuletzt notiert), `cup` (Nachtropf-Lernen: `{size:"single"\|"double", targetG, cupG, n, meanG, dripG, suggestG}` aus den letzten 3–8 Bezügen mit demselben Zielgewicht der Waage, `suggestG` = neues Ziel oder `null` = Tasse passt; `null` ohne Waage oder wenn sich das Ziel seither geändert hat) |
| POST | `/api/shots/cup` | `{"size":"single"\|"double","targetG":1..199,"cupG"}` | Zielgewicht der Taste an der Maschine setzen (wie `/api/machine/switches`) und merken, dass damit `cupG` in der Tasse landen soll. Jeder Bezug mit der Waage merkt sich Taste und Ziel (`shot.cup`) |
| GET / POST / PUT | `/api/beans` | `{"name","roaster"?,"rename"?,"roastedAt":"JJJJ-MM-TT"?,"stockG":1..5000?,"refill":bool?,"addG":1..5000?,"restG":0..5000?,"recipe":{"singleDoseG":3..40,"singleG":1..199,"doseG":3..40,"targetG":1..199,"tempC":60..96,"timeS":10..80,"grind","scriptId":10..199,"scriptTitle"}?,"photo":"data:image/jpeg;base64,…"?}` | Kaffeeregal. POST legt an, PUT ändert (`rename` = alter Name, zieht Bezüge und die aktive Bohne mit). Fehlende Felder bleiben, `null` löscht. Vorrat: `stockG` = Packungsgröße, die erste Angabe startet ihn; danach zählt der Verbrauch ab `stockAt` neu bei `refill` (neue Packung, voll), `addG` (nachfüllen: Rest + Menge) oder `restG` (Rest korrigieren), der Start steht dann in `baseG`. `recipe`: alle Felder optional, leer löscht; `singleDoseG`/`singleG` = Dosis und Zielgewicht Einfach, `doseG`/`targetG` = Doppelt (die Dosis gilt für Bezüge ohne Mühle: Taste 7 oder Gewicht nahe am Zielgewicht Einfach, sonst Doppelt); `timeS` = Zielzeit (nur für das Rezept an der Mühle), `grind` = Mahlgrad (Text; für die Mühle zählt die ganze Zahl darin als µm); `scriptId`/`scriptTitle` = Druckprofil (Skript der Maschine; der Titel findet es nach neuer Nummer wieder, allein reicht er auch). `photo` verkleinert im Browser, höchstens 60 000 Zeichen. Antwort je Bohne zusätzlich `stock:{usedG,restG,shots,leftShots,low}` (Bezüge mit dieser Bohne seit `stockAt`; ohne bekannte Dosis Schnitt der Bohne, sonst Rezept-Dosis, sonst Standard-Dosis) `reference` (neuester als Referenz gemerkter Bezug der Bohne: `{id,endedAt,timeS,yieldG,doseG,ratio,size,targetG,tempC,grind,scriptId,scriptTitle,curve}`, `size`/`targetG` = Taste und ihr Zielgewicht beim Bezug, `tempC` = Soll-Temperatur des Bezugs, Profil eines Grind-by-Sync-Bezugs nur über den Titel) und `active:true` für die aktive. GET zusätzlich `profileTarget`: `"gbs"`, wenn das Profil im Rezept beim Übertragen das Grind-by-Sync-Profil wird, sonst `null`. DELETE `/api/beans/:name` nimmt nur aus dem Regal, Bezüge behalten den Namen. |
| GET | `/api/beans/active` | – | `{bean}`: die aktive Bohne ohne Foto, mit `reference` (für die Live-Kurve), oder `null` |
| POST | `/api/beans/active/profile` | – | Druckprofil der aktiven Bohne starten. Mit `targetG` im Rezept läuft eine Kopie mit Stopp bei diesem Gewicht (Hilfsskript „Xenios Rezept“, braucht den Skript-Editor), sonst das Profil selbst. Antwort `{ok, id, title?, stopG}` |
| POST | `/api/beans/active` | `{"name": string\|null, "apply": bool = true}` | Aktive Bohne setzen (`null` = keine). Jeder neue Bezug trägt sie in `notes.bean` und, ohne Mühle, die Dosis ihres Rezepts. `apply` überträgt das Rezept: `singleG`/`targetG` als Zielgewichte der Tasten „Einfach“/„Doppelt“, `tempC` für Brühgruppe und -kessel (braucht „Maschinen-Einstellungen ändern“), mit Server und Grind-by-Sync das Profil (`scriptId`) für den Drehknopf der Mühle; auch für die schon aktive Bohne. Antwort `{beans, recipe:{applied:[…], failed:[{part,error}]}\|null}` – ein fehlgeschlagener Teil hält die Auswahl nicht auf. |
| PUT | `/api/shots/:id/notes` | `{"rating":1..5,"taste":"sour"|"balanced"|"bitter","strength":"weak"|"ok"|"strong","bean","grind","yieldG","doseG","text","reference":bool}` | Bewertung und Notizen (alle Felder optional, `null` löscht). Antwort `{shot, advice}`: `advice` = `{dir:"finer"|"coarser"|"keep"|"longer"|"shorter"|"puck", size:0..2, title, text, anchor, trail}` aus Geschmack, Stärke, Zeit und den bewerteten Bezügen derselben Bohne (14 Tage) |
| GET | `/api/community/shots?profile=&roaster=&bean=&min=0..100&page=` | – | Suche in der visualizer.coffee-Community (nur Server): `{items:[{id,title,user,bean,roast,dose,yield,ratio,time,enjoyment}], page, more}` |
| GET | `/api/community/shots/:id` | – | ein Community-Bezug als Xenia-Skript: `{name, steps, curve, target, info}`; `steps` sind Druckstufen aus dem gemessenen Verlauf, zum Speichern über `POST /api/machine/scripts` |
| GET / PUT | `/api/gbs` | `{"scriptId":10..199|null,"extend":bool}` | Grind-by-Sync-Vermittler (nur Server): Profil für den Drehknopf der Mühle (`null` = Original-Skript 9), Halten bis zum Zielgewicht. Antwort `{enabled,port,grinderIp,scriptId,extend,helperId,helperName,lastGrind:{weight,filter,at},lastContact,lastStart:{at,swapped,title,weight,ok},lastError,refused:{ip,at}}` |
| GET | `/api/mahlkoenig` | – | Mahlkönig-Cloud (nur Server, Konto in den Einstellungen): `{configured:false}` oder `{configured:true, storeId\|null, storeName, serial, deviceId, slots:[{slot:0..5,slotId,name,cloudRecipeId}]\|null, slotMode:"store"\|"device"\|null, sent:{"<Bohne>\n<double\|single>":{cloudRecipeId,name,slot,at}}}`. 403 = Konto ohne Rezept-Rechte, 502 = Anmeldung/Cloud fehlgeschlagen |
| POST | `/api/mahlkoenig/recipes` | `{"bean": string, "sizes": {"double"?: 0..5\|null, "single"?: 0..5\|null}}` | Rezept der Bohne je Größe als Cloud-Rezept anlegen und veröffentlichen, mit Platz (0–5 = Platz 1–6) auch dorthin legen; das vorige für Bohne und Größe wird veraltet. Braucht Dosis, Zielgewicht, `timeS` und einen Mahlgrad 0–400 µm. Antwort `{sent:[{size,cloudRecipeId,name,slot,at,slotError?}], slots}` – `slots: null` = Plätze nicht lesbar, dann nur anlegen; `slotError` = angelegt, aber Platz nicht belegt |
| GET / PUT | `/api/maintenance` | `{"intervalDays":1..60}`, `{"cycles":1..20}` oder `{"tasks":[{id, on, every, unit, name?}]}` (unit `days` oder `shots`) | Pflege: `{backflush:{lastAt,daysSince,shotsSince,intervalDays,cycles,due}, tasks:[{id,name,custom,on,every,unit,lastAt,daysSince,shotsSince,left,progress,due}]}`. Eingebaut: `backflush`, `descale`, `gasket`, `screen` (bleiben immer, nur an/aus); eigene mit `name` (1–40 Zeichen, höchstens 10), fehlende eigene werden gelöscht. Intervall 1–730 Tage oder 5–2000 Bezüge |
| POST | `/api/maintenance/backflush` | – | Backflush als erledigt eintragen |
| POST | `/api/maintenance/:id/done` | – | Pflege-Aufgabe als erledigt eintragen |
| POST | `/api/maintenance/backflush/run` | – | Backflush mit Blindsieb über die direkte Pumpensteuerung starten (10 Runden: Druck aufbauen, halten, entlasten); trägt ihn danach als erledigt ein. 409, wenn die Maschine nicht bereit ist oder er schon läuft |
| POST | `/api/maintenance/backflush/stop` | – | laufenden Backflush abbrechen (Pumpe aus, entlasten) |
| GET | `/api/shots.csv` | – | Protokoll als CSV (Excel, Semikolon), ohne Bezüge unter der Mindestdauer |
| GET | `/api/history?s=` | – | Verlauf der Sensorwerte (alle 5 s, auch ohne offene App) für die Kachel „Verlauf“: `{minutes, everyS, samples:[[sek, brühgruppe, brühkessel, pumpe, dampf]]}`; `sek` relativ zu jetzt (negativ), `s` begrenzt auf die letzten s Sekunden (Standard: alles, höchstens `history.minutes`) |
| GET | `/api/widget` | – | kompakter Zustand für Widgets/Kachel: `{online,status,label,heated,steamOn,steamReady,tankOk,group,groupSet,boiler,boilerSet,steam,steamSet,shot,next:{at,reason}|null,machine:{ip,api}|null}`; `machine` nur bei privater IPv4 (Notbetrieb der App) |
| POST | `/api/machine/power` | `{"mode":"on"\|"off"\|"eco","steam":bool?}` | `{"ok":true}`. `{"mode":"on","steam":false}` schaltet ohne Dampfkessel ein (alte Xenia: Aktion 5, neue: `control 1` + `toggle/sb 0`) |
| POST | `/api/machine/steam` | `{"on":bool}` | `{"ok":true}` |
| POST | `/api/machine/temperature` | `{"group":93.5,"boiler":93.5?}` | `{"ok":true}` |
| GET | `/api/machine/settings` | – | Rohwerte `/api/v2/general` |
| POST | `/api/machine/settings` | `{"changes":{"SB_SET_PRESS":1.4}}` | `{"ok":true}` (Grenzen wie Original-UI) |
| GET | `/api/machine/scripts` | – | `{scripts:[{id,title,type}], ops, builtin}` |
| GET | `/api/machine/scripts/:id` | – | `{id,title,content,steps:[{op,args}]}` |
| GET | `/api/machine/scripts/:id/export` | – | Datei `Xenia-<Titel>.script` (`{"<Titel>":"<Inhalt>"}`, wie die Original-UI) |
| POST | `/api/machine/scripts/import` | `{"file":"<Inhalt der .script-Datei>","name"?,"kind"?}` | Skript anlegen; Befehle werden geprüft und neu aufgebaut |
| POST | `/api/machine/scripts` | `{"name","steps":[{op,args}]}` | neues Skript |
| PUT | `/api/machine/scripts/:id` | `{"name","steps"}` | Skript ändern |
| DELETE | `/api/machine/scripts/:id` | – | Skript löschen (nur ID > 9) |
| POST | `/api/machine/scripts/:id/run` | – | Skript/Bezug starten (`7` einfach, `8` doppelt, `2` Dauerbezug) |
| POST | `/api/machine/scripts/stop` | – | `{"stopped":bool}` |
| GET / PUT | `/api/machine/switches` | `{"singleDoseG"?,"doubleDoseG"?,"buttons"?:{"RIGHT_RIGHT":{"short":7,"long":0},…}}` | Tastenbelegung (Skript-IDs) und Dosis-Gewichte |
| GET / PUT | `/api/machine/timers` | `{"days":[{day,on,off,brew,steam,enabled}×7],"ecoAfterMin","offAfterMin"}` | Zeiten in **Minuten seit Mitternacht** |
| POST | `/api/machine/clock/sync` | `{"tz":322}?` | Uhr der Maschine auf Serverzeit stellen, optional Zeitzone (Index aus `/api/machine/timezones`) wählen |
| GET / PUT | `/api/schedule` | `{"rules":[{"time":"06:30","days":[0,1,2,3,4],"action":"on"|"eco"|"off","enabled","label"}]}` | weitere Schaltzeiten, die der Server ausführt (Montag = 0, max. 50) |
| GET / PUT | `/api/wake` | `{"config":{"enabled","leadMin":15,"steam":null|bool,"from":"03:00","to":"11:00","days":[0..6]},"devices":{"<id>":bool}}` | Wecker-Automatik: Einstellungen, gemeldete Handys, geplantes Einschalten |
| POST | `/api/wake/alarm` | `{"next":<ms>|null,"source","maker"}` | nächster Wecker dieses Geräts (Android-App, per Bearer); `source` = Paket der Uhr-App, `maker` = Hersteller des Handys (beide optional, damit der Server die Vorstufen der Xiaomi-Uhr umrechnet und Einträge anderer Apps wie Kalender ignoriert) |
| DELETE | `/api/wake/devices/:id` | – | Handy aus der Wecker-Liste entfernen |
| GET | `/api/firmware` | – | Neueste Firmware laut Mahlkönig-Seite und installierte: `{enabled, page, latest:{esp,ui,board,label}, installed:{esp,board}, newer, dismissed, checkedAt, error}`; sieht nach, wenn die letzte Prüfung über 12 h her ist |
| POST | `/api/firmware/check` | – | jetzt auf der Mahlkönig-Seite nachsehen |
| POST | `/api/firmware/dismiss` | `{"version"}` | Hinweis für diese Version (`latest.label`) ausblenden; eine neuere erscheint wieder |
| GET | `/api/machine/timezones` | – | `{current, list:[{index,name}]}` |
| GET | `/api/machine/paddle` | – | `{status,pressure,supplyValve,drainValve}` |
| POST | `/api/machine/paddle` | `{"level":0..100}` | Pumpe direkt |
| POST | `/api/machine/paddle/stop` | – | Pumpe aus |
| GET | `/api/machine/details` | – | Maschine/Info/Netzwerk (Seriennummer und MACs gekürzt) |
| GET | `/api/raw/machine/<name>` | – | nur lesende Original-Endpunkte (Whitelist) zur Diagnose |
| GET | `/api/grinder` | – | Mühlen-Zustand |
| POST | `/api/grinder/refresh` | – | sofort neu einlesen |
| GET | `/api/grinder/grinds.csv` | – | Mahl-Log |
| GET | `/api/grinder/logs.zip` | – | Original-Log-ZIP |
| GET | `/api/grinder/database` | – | nur wenn `grinder.allowDatabaseDownload = true` |
| GET | `/api/push/key` | – | VAPID-Schlüssel und Themen |
| POST | `/api/push/subscribe` | `{"subscription", "prefs":{heated,shot,steam,tank,power,fault,offline,grinder,care}}` | Push anmelden/ändern |
| POST | `/api/push/prefs` | `{"endpoint"}` | Einstellungen dieses Geräts |
| POST | `/api/push/lang` | `{"endpoint"}` | Benachrichtigungen dieses Geräts in der Sprache der Anfrage |
| POST | `/api/push/unsubscribe` | `{"endpoint"}` | abmelden |
| POST | `/api/push/test` | `{"endpoint"}` | Test-Benachrichtigung |

### `machine` (Auszug)
```json
{"online":true,"status":1,"statusKey":"on","statusLabel":"An","steamOn":true,
 "temp":{"group":93.4,"boiler":93.6,"groupSet":93.5,"boilerSet":93.5},
 "pressure":{"pump":0,"steam":1.58,"steamSet":1.6,"pumpSet":9},
 "power":{"group":12,"boiler":8,"pump":0},"scale":{"weight":0,"rate":0},"flow":{"volume":0,"rate":0,"ml":0},
 "shot":{"running":false,"timeMs":0,"curve":[]},"lastShot":{"timeMs":27000,"weight":37.8,"maxPressure":9,"curve":[[t,bar,g,ml],…]},
 "tankOk":true,"heated":true,"steamReady":true,"counters":{"extractions":351,"energyKwh":0.73},
 "clock":{"machine":"2026-08-07T09:00:20"}}
```

### Push-Ereignisse
| Thema | Auslöser |
|---|---|
| `heated` | Brühgruppe erreicht Solltemperatur − 0,8 °C (einmal pro Einschalten) |
| `shot` | Bezug beendet (ab der eingestellten Mindestdauer): Zeit, Gewicht/Menge, Maximaldruck; im Live-Stream zusätzlich `shotId` (für „Bewerten“). Mit Waage erst nach dem Nachtropfen (Gewicht steigt 4 s nicht mehr, höchstens 15 s); der Bezug erhält dann das Endgewicht als `weight` und den Zuwachs nach dem Pumpenstopp als `dripG` |
| `steam` | Dampfdruck erreicht |
| `tank` | Wassertank leer |
| `power` | Maschine ein-/ausgeschaltet, **nicht** über die App (Timer, Taste, Auto-Aus) |
| `fault` | `MA_STATUS 6` |
| `offline` | Maschine 3 min nicht erreichbar / wieder erreichbar |
| `grinder` | wichtige Meldungen der Mühle (Behälter, Lüfter, Mahlgradverstellung, Waage) |

### Abfragerhythmus (schont den ESP32)
- App offen und Maschine an: 1 s · App offen und Maschine aus: 4 s · keine App offen: 5 s (an) / 10 s (aus)
- Einstellungen, Zähler, Tank: alle 60 s
- Mühle: alle 2 min (App offen), sonst alle 10 min
