package app.xeniabridge

import android.app.Application
import android.content.res.Configuration

/** Startet mit jedem Prozess (App, Widget-Update, Wecker): Widgets beim Einschalten des Bildschirms aktualisieren */
class XeniaApplication : Application() {
    private var locales: String? = null

    override fun onCreate() {
        super.onCreate()
        locales = resources.configuration.locales.toLanguageTags()
        Widgets.watchScreen(this)
    }

    /** Andere Sprache (des Handys oder der App): Widgets mit den neuen Texten neu zeichnen */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val now = newConfig.locales.toLanguageTags()
        if (now != locales) {
            locales = now
            Widgets.redrawAll(this)
        }
    }
}
