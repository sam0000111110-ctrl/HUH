package com.example.ui

import com.example.data.model.MatchCandidate
import com.example.data.model.MatchChatType

// Small top-level types and constants used by AyerViewModel. Moved verbatim from
// AyerViewModel.kt so the class file only holds the class itself.

/**
 * Typealias providing direct compatibility for VideoCallViewModel
 */
typealias VideoCallViewModel = AyerViewModel

sealed class MatchingStatus {
    object Idle : MatchingStatus()
    object Searching : MatchingStatus()
    data class Found(val candidate: MatchCandidate) : MatchingStatus()
    data class Connected(
        val candidate: MatchCandidate,
        val chatType: MatchChatType = MatchChatType.VIDEO
    ) : MatchingStatus()
}

// A voice note is stored inside the chat document, so it needs a hard ceiling:
// five minutes and roughly half a megabyte of base64.
internal const val MAX_VOICE_NOTE_SECONDS = 300
internal const val MAX_VOICE_NOTE_BASE64_CHARS = 700_000

internal const val MAX_MATCH_POLL_FAILURES = 5

/** Mirrors `MAX_PAID_MEDIA_COINS` on the server: the most a seller can charge for one image. */
internal const val MAX_PAID_MEDIA_PRICE_COINS = 1000

/**
 * How many creators one leaderboard read asks for. The server clamps it again, so a modified
 * client cannot turn this into a whole-table read.
 */
internal const val LEADERBOARD_PAGE_SIZE = 20

/**
 * The one mapping from the server's leaderboard row to what the card draws. It copies the
 * server's numbers and computes nothing: the position, the score and the name are the server's,
 * and the only thing decided here is whether the row is the reader's own. Anything the server
 * did not send stays empty rather than being filled with a plausible-looking default.
 */
internal fun com.example.data.remote.CreatorLeaderboardEntryDto.toLeaderboardItem(
    myUid: String
): com.example.data.model.CreatorLeaderboardItem =
    com.example.data.model.CreatorLeaderboardItem(
        rank = position,
        id = uid,
        name = displayName,
        country = "",
        countryCode = countryCode,
        pointsAccumulated = score.toInt(),
        tier = tier,
        tierName = tierName,
        isCurrentUser = uid.isNotBlank() && uid == myUid
    )
