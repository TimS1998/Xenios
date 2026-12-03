package app.xeniabridge

import android.app.LocaleManager
import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import android.os.Build
import android.os.LocaleList

/**
 * Eigene Sprache der App ("de", "en"; leer = Sprache des Handys), gewählt in der Web-App unter Einstellungen → Darstellung.
 * Ab Android 13 gilt sie über die App-Sprache des Systems (auch unter Einstellungen → Apps → Xenios → Sprache änderbar).
 * Davor setzt die App sie selbst: für den Prozess (Widgets, Kachel, Benachrichtigungen, Anfragen an den Server) mit
 * [applyToProcess], für die Activities mit [wrap] in attachBaseContext.
 */
object AppLanguage {
    private val SUPPORTED = setOf("de", "en")
    private val legacy get() = Build.VERSION.SDK_INT < 33

    fun get(context: Context): String {
        if (!legacy) {
            val tag = context.getSystemService(LocaleManager::class.java)?.applicationLocales?.get(0)?.language ?: ""
            return if (tag in SUPPORTED) tag else ""
        }
        return Prefs(context).language
    }

    /** Ab Android 13 baut das System die Activity danach neu auf; die Widgets zeichnet XeniaApplication neu. */
    fun set(context: Context, wanted: String) {
        val tag = if (wanted in SUPPORTED) wanted else ""
        Prefs(context).language = tag
        if (legacy) {
            applyToProcess(context)
            Widgets.redrawAll(context)
        } else {
            context.getSystemService(LocaleManager::class.java)?.applicationLocales =
                if (tag.isEmpty()) LocaleList.getEmptyLocaleList() else LocaleList.forLanguageTags(tag)
        }
    }

    /** Gewählte Sprache, sonst die des Handys */
    private fun locales(context: Context): LocaleList {
        val tag = Prefs(context).language
        return if (tag in SUPPORTED) LocaleList.forLanguageTags(tag) else Resources.getSystem().configuration.locales
    }

    /** Vor Android 13: Context einer Activity mit der gewählten Sprache (in attachBaseContext) */
    fun wrap(base: Context): Context {
        if (!legacy || Prefs(base).language !in SUPPORTED) return base
        val config = Configuration(base.resources.configuration).apply { setLocales(locales(base)) }
        return base.createConfigurationContext(config)
    }

    /**
     * Vor Android 13: gewählte Sprache in die gemeinsamen Ressourcen des Prozesses schreiben. Jede Änderung der
     * Konfiguration (Drehen, Sprache des Handys) setzt sie zurück, daher auch aus XeniaApplication.onConfigurationChanged.
     */
    @Suppress("DEPRECATION")
    fun applyToProcess(context: Context) {
        if (!legacy) return
        val list = locales(context)
        LocaleList.setDefault(list)
        val res = context.applicationContext.resources
        if (res.configuration.locales == list) return
        val config = Configuration(res.configuration).apply { setLocales(list) }
        res.updateConfiguration(config, res.displayMetrics)
    }
}
