package com.example.util

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings

/**
 * Sends the user to this app's page in the system settings.
 *
 * Android stops showing a permission request after the second refusal, so a screen that only
 * offers to ask again leaves the user with no way forward. Every denial message that says
 * "enable it from settings" needs a button that actually goes there.
 */
fun openAppSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.fromParts("package", context.packageName, null)
        if (context !is Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    runCatching { context.startActivity(intent) }
}
