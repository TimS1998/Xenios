package app.xeniabridge

import android.graphics.Color
import android.os.Build
import android.view.View
import android.view.Window
import android.view.WindowInsetsController

/** Status- und Navigationsleiste: Farben und helle bzw. dunkle Symbole, je nach Android-Version auf dem passenden Weg. */
object SystemBars {
    fun paint(w: Window, top: Int, bottom: Int, lightTop: Boolean, lightBottom: Boolean) {
        // Android legt sonst einen halbdurchsichtigen Schleier über die Leisten (wirkt schwarz statt in App-Farbe)
        if (Build.VERSION.SDK_INT >= 29) {
            w.isNavigationBarContrastEnforced = false
            w.isStatusBarContrastEnforced = false
        }
        // Bis Android 14 (nicht randlos) färbt das System die Leisten selbst
        if (Build.VERSION.SDK_INT < 35) {
            @Suppress("DEPRECATION")
            w.statusBarColor = top
            // Vor Android 8 sind die Navigationssymbole immer hell: auf heller Leiste wären sie unsichtbar
            @Suppress("DEPRECATION")
            w.navigationBarColor = if (lightBottom && Build.VERSION.SDK_INT < 26) Color.BLACK else bottom
        }
        // Symbole dunkel auf hellen Leisten, hell auf dunklen
        if (Build.VERSION.SDK_INT >= 30) {
            val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            var flags = 0
            if (lightTop) flags = flags or WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
            if (lightBottom) flags = flags or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            w.insetsController?.setSystemBarsAppearance(flags, mask)
        } else {
            legacyFlags(w.decorView, lightTop, lightBottom)
        }
    }

    /** Bis Android 10: alte Flags am Fenster (helle Navigationsleiste erst ab Android 8) */
    @Suppress("DEPRECATION")
    private fun legacyFlags(decor: View, lightTop: Boolean, lightBottom: Boolean) {
        val navFlag = if (Build.VERSION.SDK_INT >= 26) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0
        var flags = decor.systemUiVisibility and (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or navFlag).inv()
        if (lightTop) flags = flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        if (lightBottom) flags = flags or navFlag
        decor.systemUiVisibility = flags
    }
}
