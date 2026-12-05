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
