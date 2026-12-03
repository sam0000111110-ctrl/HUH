package com.example.ui.text

import android.content.Context
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource

/**
 * Text a screen shows, either a translated resource or something that only exists at
 * runtime (a display name, a server message, a formatted amount).
 *
 * The app is being translated, and a ViewModel has no Context to call `getString` with.
 * Returning [UiText] instead of a finished string keeps the choice open until the screen
 * draws it, so the same code path works in every language and the resource is resolved
 * with the user's locale, not the developer's.
 *
 * Rule of thumb: anything a user reads that the app itself wrote is a [Resource].
 * Anything that came from another user, the backend or a number the app formatted is
 * [Dynamic].
 */
sealed interface UiText {
  data class Resource(@StringRes val id: Int, val args: List<Any> = emptyList()) : UiText

  data class Dynamic(val value: String) : UiText
}

/** Resolves the text outside composition, for notifications, toasts and logs. */
fun UiText.resolve(context: Context): String = when (this) {
  is UiText.Resource ->
    if (args.isEmpty()) context.getString(id) else context.getString(id, *args.toTypedArray())
  is UiText.Dynamic -> value
}

/** Resolves the text inside composition. */
@Composable
fun UiText.asString(): String = when (this) {
  is UiText.Resource ->
    if (args.isEmpty()) stringResource(id) else stringResource(id, *args.toTypedArray())
  is UiText.Dynamic -> value
}
