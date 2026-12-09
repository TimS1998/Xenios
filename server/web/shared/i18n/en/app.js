// Rahmen der Web-App: Anmeldung, Einrichtung, Design-Wahl, Navigation, Dialoge (app.js, setup.js, ui.js, api.js, index.html …)
export default {
  // Kopfzeile und untere Leiste (index.html)
  shell: {
    connection: 'Connection',
    mainNav: 'Main navigation',
    // Fenstertitel des Browsers für Unterseiten
    pageTitle: '{title} · Xenios',
  },
  // Anmeldung (index.html, app.js)
  login: {
    prompt: 'Please sign in with the app password.',
    password: 'Password',
    remember: 'Stay signed in on this device',
    submit: 'Sign in',
    serverUnreachable: 'Server unreachable.',
  },
  // Verbindungspunkt oben rechts (Tooltip); noServer auch als Fehlermeldung der API
  conn: {
    noServer: 'No connection to the server',
    machineUnreachable: 'Machine unreachable',
    connected: 'Connected',
    // Hinweis oben auf jeder Seite bei fehlender Verbindung
    noMachine: 'No connection to the machine',
    serverLostText: 'The values shown are out of date. Xenios will reconnect automatically as soon as the server is reachable again.',
    directLost: 'The app can’t reach the machine.',
    machineLostText: 'The machine isn’t responding – is it turned off, without power or not on Wi-Fi? Xenios will keep trying.',
    reconnect: 'Reconnect now',
  },
  // Seiten in der unteren Leiste und Titel der Kopfzeile
  nav: {
    home: 'Home',
    shots: 'Shots',
    shelf: 'Coffee shelf',
    shelfShort: 'Shelf',
    scripts: 'Scripts',
    controls: 'Controls',
    paddle: 'Paddle',
    timer: 'Timer',
    grinder: 'Grinder',
    settings: 'Settings',
    settingsShort: 'Settings',
    shot: 'Shot',
    scriptNew: 'Create script',
    scriptEdit: 'Edit script',
    profileBuilder: 'Create pressure profile',
    discover: 'Discover profiles',
  },
  // Titel der Unterseiten der Einstellungen
  settingsPages: {
    appearance: 'Display',
    view: 'Bar & view',
    temperatures: 'Temperatures & pressure',
    shots: 'Shots & scale',
    power: 'Turning on & energy saving',
    model: 'Model, appearance & firmware',
    firmware: 'Wi-Fi & firmware',
    grinder: 'Grinder & Grind-by-Sync',
    remote: 'Away from home',
    notifications: 'Notifications',
    security: 'Security',
    system: 'System',
  },
  // Hinweis oben auf jeder Seite: eingestelltes Modell passt nicht zur Maschine
  modelHint: {
    bbs: 'New Xenia',
    classic: 'Old Xenia (DBL)',
    switched: 'Switched to “{model}”',
    switchTo: 'Switch to “{model}”',
    mismatch: 'The model is set to “{configured}”, but the machine responds like the {detected}. Timers, settings and controls won’t work properly this way.',
    directHint: 'Change the model in the app’s setup.',
  },
  // Ereignisse des Servers als Snackbar
  events: {
    message: '{title} – {body}',
    rate: 'Rate',
  },
  // Erster Start: Design wählen
  design: {
    title: 'Choose a theme',
    intro: 'This is how Xenios looks on this device. You can change it later under Settings → Display.',
    group: 'Theme',
    materialTitle: 'Material',
    materialSub: 'Labelled bar at the bottom, rounded shapes, flat displays',
    xeniaTitle: 'Xenia',
    xeniaSub: 'Like the machine’s own interface: pressure gauge, icon navigation',
  },
  // App-Shortcuts (Langdruck auf das App-Symbol), Snackbar
  shortcuts: {
    turningOn: 'Turning Xenia on …',
    turningOnNoSteam: 'Turning Xenia on without steam …',
    off: 'Xenia turned off',
    eco: 'Eco mode on',
    steamOn: 'Steam boiler on',
  },
  // Android-App: Update-Hinweis und Notbetrieb ohne Server
  android: {
    updateAvailable: 'App update {version} available',
    updateView: 'View',
    fallback: 'Server unreachable – connected directly to the machine',
    fallbackServer: 'Server',
  },
  // Ersteinrichtung im Browser (setup.js)
  setup: {
    title: 'Set up Xenios',
    // Schritte in der Fortschrittsanzeige
    steps: {
      code: 'Code',
      password: 'Password',
      machine: 'Xenia',
      grinder: 'Grinder',
      remote: 'Away',
      done: 'Done',
    },
    testConnection: 'Test connection',
    testing: 'Testing …',
    copy: 'Copy',
    copied: 'Copied',
    showPassword: 'Show password',
    // Schritt 1: Einrichtungscode
    code: {
      label: 'Setup code',
      intro: 'The server hasn’t been set up yet. The setup code is shown in the server log on startup.',
      hint: 'docker compose logs xenia\n# or in the “npm start” window',
    },
    // Schritt 2: App-Passwort
    password: {
      intro: 'All devices sign in with this password. Only a scrypt hash is stored.',
      label: 'App password (min. 10 characters)',
      repeat: 'Repeat',
      tooShort: 'At least 10 characters',
      mismatch: 'Passwords don’t match',
    },
    // Schritt 3: Maschine
    machine: {
      intro: 'Address of the espresso machine on the home network (shown in your router or on the Xenia’s display).',
      addressLocked: 'Address (set by environment variable)',
      address: 'Xenia address',
    },
    // Schritt 4: Mühle
    grinder: {
      passwordLocked: 'set by environment variable',
      ownerPassword: 'Owner password',
      address: 'Grinder address',
      passwordLabel: 'Owner password (stored encrypted)',
      enable: 'Connect Mahlkönig E64 WS',
      enableSub: 'Recipes, grinds, messages',
      enableLabel: 'Connect grinder',
    },
    // Schritt 5: Von unterwegs (Cloudflare-Tunnel)
    tunnel: {
      test: 'Test',
      takeToken: 'Apply token',
      tokenTaken: 'Token applied. cloudflared is starting.',
      command: 'Command from Cloudflare',
      commandHint: 'Paste the line. Xenios doesn’t run it, but starts cloudflared itself.',
      publicUrl: 'Public address',
      later: 'Not ready yet? Just continue. You can enter and test this at any time under Settings → Away from home.',
      intro: 'Optional: reach Xenios while away from home through a Cloudflare tunnel. No port forwarding on your router and a proper certificate, so you can also install the app and use push notifications.',
      title: 'Cloudflare tunnel',
      sub: 'Needs a Cloudflare account and your own domain',
    },
    // Schritt 6: Zusammenfassung
    summary: {
      finish: 'Finish setup',
      password: 'App password',
      machine: 'Xenia',
      machineValue: '{model} · {url}',
      classic: 'Old Xenia',
      bbs: 'New Xenia',
      grinder: 'Grinder',
      grinderOff: 'not connected',
      remote: 'Away',
      remoteLater: 'set up later',
      token: 'Tunnel token',
      tokenTaken: 'will be applied',
      timezone: 'Time zone',
      timezoneSystem: 'System',
      note: 'You can change everything later under Settings: model and grinder under Espresso machine; listeners, password, features and time zone under Server.',
    },
    // Ergebnis eines Verbindungstests
    probe: {
      useClassic: 'The machine responds like the old API – choose “Old Xenia” above.',
      useBbs: 'The machine responds like the new API – choose “New Xenia” above.',
      fitsClassic: 'Matches the old Xenia API',
      fitsBbs: 'Matches the new Xenia API',
      wrongPassword: 'Wrong password',
      loginOk: 'Sign-in OK',
      certificate: 'Certificate {fingerprint}…',
    },
    // Auswahl des Modells (auch in den Einstellungen)
    model: {
      group: 'Xenia model',
      bbs: 'New Xenia',
      classic: 'Old Xenia',
      question: 'Which Xenia?',
      help: 'New Xenia: Brew-by-Sync / current firmware. Old Xenia: DBL with the older official API.',
    },
    // Anleitung für den Cloudflare-Tunnel; {…} sind Links, Hervorhebungen oder Namen aus der Cloudflare-Oberfläche
    guide: {
      account: 'A Cloudflare account and your own domain managed by Cloudflare.',
      create: 'On {link}, create a tunnel called “xenios” under {path}.',
      createPath: 'Networks → Tunnels → Create a tunnel → Cloudflared',
      copyDocker: 'Under “Install and run a connector”, copy the line {cmd}. Don’t run the command.',
      installDirect: 'Under “Install and run a connector”, choose this computer’s operating system and run the command shown on this computer. It sets up cloudflared as a service.',
      pasteDocker: 'Paste the line below into {field} and choose {button}. Don’t run the command. Xenios writes the token and starts cloudflared.',
      troubleIntro: 'If cloudflared doesn’t start, use the installation folder on the server. As root, ~ points to /root. Example:',
      troubleThen: 'Then:',
      troubleResult: 'The output says “Tunnel token applied, starting cloudflared.” xenios is healthy, cloudflared is running.',
      route: 'In the tunnel, {route}: choose the subdomain and domain, and enter exactly this as {service}:',
      routePath: 'Add route → Published Application',
      serviceUrl: 'Service URL',
      publicUrl: 'Enter the public address (e.g. https://xenios.example.com) and {test}.',
    },
  },
  // Bausteine der Oberfläche (ui.js): Regler, Zeitangaben, Dialoge, Auswahllisten
  ui: {
    enterValue: 'Enter a value',
    enterValueFor: '{label}: enter a value',
    allowed: 'Allowed: {range}',
    justNow: 'just now',
    minutesAgo: '{n} min ago',
    hoursAgo: '{n} h ago',
    time: 'Time',
    none: 'None',
    choose: 'Choose',
  },
  // Fehlermeldungen der API (api.js, shared/routes.js)
  api: {
    error: 'Error {status}',
    invalidId: 'Invalid ID',
    endpointBlocked: 'This endpoint is not enabled',
    noGrindLogs: 'No grind logs found',
    databaseDisabled: 'Database download is disabled (it contains the Wi-Fi password). Set grinder.allowDatabaseDownload = true in config.json.',
    // Dateiname des CSV-Exports der Bezüge
    shotsCsvFile: 'Xenia-Bezuege-{date}.csv',
  },
  // Komponenten, die sich ausblenden lassen (Einstellungen → Leiste & Ansicht)
  components: {
    grinderTitle: 'Grinder',
    grinderSub: 'Grinder tab, grinder tiles, grinds on the home page',
    scaleTitle: 'Scale',
    scaleSub: 'Weight and shot weights from the internal scale',
    careTitle: 'Maintenance',
    careSub: 'Reminders for backflush, descaling & co. and maintenance tile',
  },
  // Direkt-Modus (ohne Server): Meldungen des Backends in der App (js/direct/backend.js)
  direct: {
    badAnswer: 'Invalid response from the app',
    grinderCertChanged: 'The grinder’s certificate has changed – possible attack. Set it up again in the app under “Connection”.',
    serverOnly: 'Only available with a server (direct mode)',
  },
};
