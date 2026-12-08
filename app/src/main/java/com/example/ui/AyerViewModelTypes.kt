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

/**
 * What the server charged for the match the user just joined, and what came back, taken from the
 * match response rather than worked out from the price table. Every field is nullable on purpose:
 * null means the server did not say, and the screen then shows no money figure instead of a guess
 * (H146).
 */
data class MatchCharge(
    val chargedCoins: Int? = null,
    val genderFilterApplied: Boolean? = null,
    val refundedCoins: Int? = null
) {
    /**
     * The coins to name in a refund line: a refund that actually happened. A zero, a negative or an
     * absent figure is not a refund, so the screen shows no refund line for it.
     */
    val refundedLineCoins: Int? get() = refundedCoins?.takeIf { it > 0 }
}

/**
 * The coin text for a figure the server published, or null when it published none. Null and zero
 * both produce no text: a screen that cannot know a price says nothing rather than a dash, a zero or
 * a plausible default (H158).
 */
fun coinPriceLabel(coins: Int?): String? = coins?.takeIf { it > 0 }?.let { "$it🪙" }

/** The "+N" form for a published surcharge, or null when there is none to show (H158). */
fun coinSurchargeLabel(coins: Int?): String? = coins?.takeIf { it > 0 }?.let { "+$it🪙" }

// A voice note is stored inside the chat document, so it needs a hard ceiling:
// five minutes and roughly half a megabyte of base64.
internal const val MAX_VOICE_NOTE_SECONDS = 300
internal const val MAX_VOICE_NOTE_BASE64_CHARS = 700_000

internal const val MAX_MATCH_POLL_FAILURES = 5

/** Mirrors `MAX_PAID_MEDIA_COINS` on the server: the most a seller can charge for one image. */
internal const val MIN_PAID_MEDIA_PRICE_COINS = 1

/** The chat-media ceiling: `firestore.rules` refuses a chat write outside 1..1000. */
internal const val MAX_PAID_MEDIA_PRICE_COINS = 1000

/**
 * H31. A paid video has its own window, and it is not the chat-media window. The listing rule in
 * `firestore.rules` carries 50..600 as literals copied from the backend's own bounds
 * (`backend/src/paidVideo.js:45` and `:31`, overridable with PAID_VIDEO_MIN_PRICE_COINS and
 * PAID_VIDEO_MAX_PRICE_COINS), and the unlock enforces the same bounds at `routes/wallet.js:267`.
 * A price outside them lists a video nobody can unlock, so the seller is told here instead.
 */
internal const val MIN_PAID_VIDEO_PRICE_COINS = 50
internal const val MAX_PAID_VIDEO_PRICE_COINS = 600

/** The window a price must sit in, for the media being sold. One place, both callers. */
internal fun paidMediaPriceBounds(isVideo: Boolean): IntRange =
    if (isVideo) MIN_PAID_VIDEO_PRICE_COINS..MAX_PAID_VIDEO_PRICE_COINS
    else MIN_PAID_MEDIA_PRICE_COINS..MAX_PAID_MEDIA_PRICE_COINS

/**
 * H31. A write refused by the rules reads as PERMISSION_DENIED, which is the same shape as "you
 * may not write here at all". The paid-media write is the one place where the rule encodes a price
 * window, so a refusal there is reported as a price problem rather than as a failed send.
 */
/**
 * True only when a refused write is the price window saying no: the seller asked for a price
 * outside the window and the write came back PERMISSION_DENIED.
 *
 * A permission-denied on a price that was inside the window is a real permission failure - the
 * account, the rules, the project - and telling the seller to change a price that was never wrong
 * sends them looking in the wrong place. The requested price is the one the seller typed, not the
 * clamped one that was sent.
 */
internal fun isPriceWindowRefusal(
    error: Throwable?,
    requestedPrice: Int,
    bounds: IntRange
): Boolean = requestedPrice !in bounds && isFirestorePermissionDenied(error)

internal fun isFirestorePermissionDenied(error: Throwable?): Boolean {
    var current: Throwable? = error
    var hops = 0
    while (current != null && hops < 8) {
        val message = current.message.orEmpty()
        if (message.contains("PERMISSION_DENIED", ignoreCase = true) ||
            message.contains("Missing or insufficient permissions", ignoreCase = true)
        ) {
            return true
        }
        current = current.cause
        hops++
    }
    return false
}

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
