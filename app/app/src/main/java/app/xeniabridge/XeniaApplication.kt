package app.xeniabridge

import android.app.Application
import android.content.res.Configuration

/** Startet mit jedem Prozess (App, Widget-Update, Wecker): Widgets beim Einschalten des Bildschirms aktualisieren */
class XeniaApplication : Application() {
    private var locales: String? = null

    override fun onCreate() {
        super.onCreate()
        AppLanguage.applyToProcess(this)
        locales = resources.configuration.locales.toLanguageTags()
        Widgets.watchScreen(this)
    }

    /** Andere Sprache (des Handys oder der App): Widgets mit den neuen Texten neu zeichnen */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // vor Android 13 hat das System die eigene Sprache der App gerade überschrieben
        AppLanguage.applyToProcess(this)
        val now = resources.configuration.locales.toLanguageTags()
        if (now != locales) {
            locales = now
            Widgets.redrawAll(this)
        }
    }
}
