package com.example.ui.screens

import android.app.Activity
import android.view.WindowManager

/**
 * Reference-counted screen-capture protection.
 *
 * FLAG_SECURE is a flag on the window, not on a screen, so whichever screen clears it last wins.
 * Screens are composed as overlays (MainScreen draws the call screen inside the same Box as the
 * chat, the wallet and the agency screens), which means a screen that clears the flag in
 * onDispose takes the protection away from a screen that is still composed and still showing
 * paid media. Hold the flag while a screen needs it and let the count decide when it goes off.
 */
class ScreenCaptureGuard(private val apply: (Boolean) -> Unit) {
    private var holders = 0

    fun acquire() {
        holders += 1
        if (holders == 1) apply(true)
    }

    fun release() {
        if (holders == 0) return
        holders -= 1
        if (holders == 0) apply(false)
    }

    fun holderCount(): Int = holders
}

/** Applies the hold to the activity window; every screen holds and releases through here. */
object ScreenCapture {
    private var activity: Activity? = null

    private val guard = ScreenCaptureGuard { enabled ->
        val window = activity?.window
        if (window != null) {
            if (enabled) {
                window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
        }
    }

    fun acquire(host: Activity?) {
        if (host != null) activity = host
        guard.acquire()
    }

    fun release() {
        guard.release()
    }
}
