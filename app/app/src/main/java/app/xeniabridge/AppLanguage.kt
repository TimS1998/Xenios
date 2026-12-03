package app.xeniabridge

import android.app.LocaleManager
import android.content.Context
import android.os.Build
import android.os.LocaleList

/**
 * Eigene Sprache der App ("de", "en"; leer = Sprache des Handys), gewählt in der Web-App unter Einstellungen → Darstellung.
 * Ab Android 13 gilt sie über die App-Sprache des Systems auch für Widgets, Verbindungs-Bildschirm und Kachel
 * (auch unter Einstellungen → Apps → Xenios → Sprache änderbar); davor folgen diese der Sprache des Handys.
 */
object AppLanguage {
    private val SUPPORTED = setOf("de", "en")

    fun get(context: Context): String {
        if (Build.VERSION.SDK_INT >= 33) {
            val tag = context.getSystemService(LocaleManager::class.java)?.applicationLocales?.get(0)?.language ?: ""
            return if (tag in SUPPORTED) tag else ""
        }
        return Prefs(context).language
    }

    /** Ab Android 13 baut das System die Activity danach neu auf; die Widgets zeichnet XeniaApplication neu. */
    fun set(context: Context, wanted: String) {
        val tag = if (wanted in SUPPORTED) wanted else ""
        Prefs(context).language = tag
        if (Build.VERSION.SDK_INT >= 33) {
            context.getSystemService(LocaleManager::class.java)?.applicationLocales =
                if (tag.isEmpty()) LocaleList.getEmptyLocaleList() else LocaleList.forLanguageTags(tag)
        }
    }
}
