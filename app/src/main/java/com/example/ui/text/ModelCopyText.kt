package com.example.ui.text

import com.example.R
import com.example.data.model.MatchChatType
import com.example.data.model.UserProfile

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
 * The rank badge: the agency level when the profile has one, otherwise the starter badge for the
 * profile's kind, which the app supplies and therefore translates.
 */
fun UserProfile.agencyLevelText(): UiText =
    if (agencyLevel.isNotBlank()) {
        UiText.Dynamic(agencyLevel)
    } else {
        UiText.Resource(if (isAgent) R.string.rank_diamond_lv4 else R.string.rank_basic_lv1)
    }
