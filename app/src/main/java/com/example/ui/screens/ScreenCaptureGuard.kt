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

    // This counts calls, not holders: a release() from a screen that never acquired would drop the
    // count for a screen that did, and the flag would go off under it. Every call site is a
    // DisposableEffect(Unit), which acquires and releases exactly once per composition, and that is
    // what makes counting safe. A call site that can fire either twice or never is not safe here.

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

    /** Drops every hold and turns the flag off, for process teardown. */
    fun reset() {
        if (holders == 0) return
        holders = 0
        apply(false)
    }
}

/**
 * Applies the hold to the activity window; every screen holds and releases through here.
 *
 * The count is process-wide while the flag is per-window, and it is applied on the 0-to-1 edge
 * only. That holds while the manifest has a single activity - MainActivity is the only one - and
 * would need a count per window if a second activity ever shows these screens.
 */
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

    /**
     * Called from the host activity's onDestroy. A holder that never disposed - a composition torn
     * down by the process, a screen removed without onDispose - would otherwise leave FLAG_SECURE
     * on for the rest of the process with no way to clear it.
     */
    fun reset() {
        guard.reset()
        activity = null
    }
}
