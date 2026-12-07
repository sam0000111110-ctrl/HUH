package com.example.ui.text

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import com.example.R
import com.example.data.model.MatchChatType
import com.example.data.model.UserProfile
import com.example.data.remote.BadgeLevelDto

/**
 * Model values that the app itself wrote, turned into [UiText] so a screen can draw them in the
 * device language. The model keeps its Arabic text as the fallback for anything that reads it
 * outside the UI (share text, logs, a server round trip).
 */
fun MatchChatType.titleText(): UiText = UiText.Resource(
    when (this) {
        MatchChatType.VIDEO -> R.string.match_chat_video
        MatchChatType.VOICE -> R.string.match_chat_voice
        MatchChatType.TEXT -> R.string.match_chat_text
    }
)

/**
 * The rank badge: the agency level when the profile has one, and nothing when it does not.
 *
 * A rank is a claim about the account. The app used to fall back to a starter badge ("Diamond
 * Lv4" for agents, "Basic Lv1" otherwise), which drew a level the account had not earned next to
 * the user's own name. If a starter rank is real, the server sends it as `agencyLevel` and every
 * surface shows the same thing.
 */
fun UserProfile.agencyLevelTextOrNull(): UiText? =
    if (agencyLevel.isNotBlank()) UiText.Dynamic(agencyLevel) else null

/** The rank badge for callers that cannot hide the chip; empty text, never an invented rank. */
fun UserProfile.agencyLevelText(): UiText = agencyLevelTextOrNull() ?: UiText.Dynamic("")

/**
 * The badge name to show: the English one outside an Arabic UI and the Arabic one inside it, each
 * the other's fallback. Whitespace-only counts as empty so a padded blank never renders.
 */
fun badgeNameFor(isArabicUi: Boolean, nameAr: String, nameEn: String): String {
    val ar = nameAr.trim()
    val en = nameEn.trim()
    return if (isArabicUi) ar.ifEmpty { en } else en.ifEmpty { ar }
}

/** The server badge name for the language the UI is currently drawn in. */
@Composable
fun BadgeLevelDto.badgeDisplayName(): String =
    badgeNameFor(
        isArabicUi = LocalConfiguration.current.locales[0].language == "ar",
        nameAr = nameAr,
        nameEn = nameEn
    )

/**
 * "Name, 24" when the age is known, the bare name when it is not. Nothing here invents an age:
 * an unknown one is simply not drawn.
 */
fun candidateHeadline(name: String, age: Int?): String = if (age == null) name else "$name, $age"

/**
 * "Country • " when a country is known, nothing at all when it is not. An unknown country is never
 * replaced with a guess, and never leaves a dangling separator on screen.
 */
fun countryWithSeparator(country: String): String = if (country.isBlank()) "" else "$country • "

/** "Name (24)" for the call overlay, the bare name when the age is unknown. */
fun participantHeadline(name: String, age: Int?): String = if (age == null) name else "$name ($age)"
