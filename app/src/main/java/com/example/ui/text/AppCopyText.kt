package com.example.ui.text

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.res.stringResource
import com.example.util.AppCopyOverrides

/**
 * The copy keys the backend may override without a release.
 *
 * A key only belongs here when its wording has to change between releases: announcements,
 * legal notices, commercial terms. Screen labels stay bundled strings, because an override
 * table is a worse place for them than the resource file the translator already edits.
 *
 * Keys match the backend's pattern (`^[a-z0-9_]+(\.[a-z0-9_]+)*$`), and the backend rejects
 * anything outside it, so a typo fails at write time instead of being stored unread.
 */
object AppCopyKeys {
  /** Text shown above the agency commission rate. */
  const val AGENCY_COMMISSION_NOTE = "agency.commission_note"

  /** The withdrawal minimum and its dollar equivalent line in the agency wallet. */
  const val WALLET_WITHDRAW_MINIMUM = "wallet.withdraw_minimum"

  /** The suggestions block on the profile completion card. */
  const val PROFILE_COMPLETION_TIPS = "profile.completion_tips"

  /** Every key the app reads; used by tests to keep the list honest. */
  val all: List<String> = listOf(
    AGENCY_COMMISSION_NOTE,
    WALLET_WITHDRAW_MINIMUM,
    PROFILE_COMPLETION_TIPS
  )
}

/**
 * The override table for the current composition, or null when nothing was provided.
 *
 * Null is the normal case outside the signed-in app (previews, isolated screen tests), and
 * it renders the bundled string, so a screen never depends on the table existing.
 */
val LocalAppCopy = compositionLocalOf<AppCopyOverrides?> { null }

/**
 * The backend override for [key], or the bundled [fallbackRes] string when the table has
 * nothing for it.
 *
 * [args] format the bundled string only: an override is stored as finished text, because
 * whoever writes it is editing the sentence, not its placeholders.
 */
@Composable
fun appCopy(@StringRes fallbackRes: Int, key: String, vararg args: Any): String {
  val fallback = stringResource(fallbackRes, *args)
  return LocalAppCopy.current?.text(key, fallback) ?: fallback
}
