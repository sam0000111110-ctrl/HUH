package com.example.ui.screens

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.BuildConfig
import com.example.R
import com.example.ui.theme.AyerPrimary

/**
 * Whether this build is below the version the server says it still supports.
 *
 * Two inputs and nothing else: the version code compiled into the app, and the number the server
 * published on this launch. There is no cached "allowed" answer anywhere, because a stored yes
 * would let a build through after the floor moved up, and a stored no would lock out a user whose
 * server could not be reached. `null` or a non-positive floor means the server published nothing,
 * which is not a gate: the client never invents a minimum.
 */
internal fun requiresUpdate(installedVersionCode: Int, publishedMinSupportedVersionCode: Int?): Boolean {
    val floor = publishedMinSupportedVersionCode?.takeIf { it > 0 } ?: return false
    return installedVersionCode < floor
}

/**
 * The screen a build below the published floor gets instead of the app.
 *
 * It covers the root, so it is up over the login screen as well as the signed-in ones: a gate that
 * only guarded the signed-in screens would let an outdated build sign in and then meet 401s it has
 * no way to act on. There is nothing to dismiss it with - back is swallowed - and the only action
 * opens the Play listing for this package.
 */
@Composable
fun AppUpdateRequiredScreen(modifier: Modifier = Modifier) {
    BackHandler(enabled = true) {}
    val context = LocalContext.current
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(Color(0xFF030712))
            .testTag("app_update_gate"),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(24.dp)
        ) {
            Text(
                text = stringResource(R.string.app_update_required_title),
                color = Color.White,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(12.dp))
            Text(
                text = stringResource(R.string.app_update_required_body),
                color = Color(0xFFB8C0CC),
                fontSize = 14.sp,
                textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(24.dp))
            Button(
                onClick = { openPlayListing(context) },
                colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary)
            ) {
                Text(text = stringResource(R.string.app_update_required_open_store), color = Color.White)
            }
        }
    }
}

/**
 * Opens this package's Play listing, falling back to the web listing when the Play app is not there
 * (a device without Play, an emulator image). If neither opens, the screen stays as it is: there is
 * nothing else it is allowed to do.
 */
private fun openPlayListing(context: Context) {
    val packageId = BuildConfig.APPLICATION_ID
    val market = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$packageId"))
    val web = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$packageId"))
    try {
        context.startActivity(market)
    } catch (e: ActivityNotFoundException) {
        try {
            context.startActivity(web)
        } catch (ignored: ActivityNotFoundException) {
            // No store app and no browser: the sentence on the screen is all the user gets.
        }
    }
}
