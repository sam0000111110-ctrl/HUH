package com.example.data.remote

import androidx.annotation.StringRes
import com.example.R

/**
 * The app-side answer to "may this user start a direct message with that one", kept pure so it can
 * be tested without Firebase. [FirestoreChatService.canSendDirectMessage] only supplies what it
 * read; this decides, and it never decides "yes" on a guess.
 */
sealed interface DirectMessageGate {
    object Allowed : DirectMessageGate
    data class Blocked(@StringRes val messageRes: Int) : DirectMessageGate
}

/**
 * Mirrors the profile's own settings. An unreadable profile is not handled here on purpose: the
 * caller fails closed before it ever gets this far.
 */
fun evaluateDirectMessageGate(
    profileVisibility: String?,
    directMessagePermission: String?,
    isAcceptedFriend: Boolean,
    isSenderVerified: Boolean
): DirectMessageGate {
    if (profileVisibility == "PRIVATE_HIDDEN" && !isAcceptedFriend) {
        return DirectMessageGate.Blocked(R.string.err_account_private)
    }
    return when (directMessagePermission ?: "EVERYONE") {
        "NOBODY" -> DirectMessageGate.Blocked(R.string.err_dm_disabled)
        "FRIENDS_ONLY" ->
            if (isAcceptedFriend) DirectMessageGate.Allowed else DirectMessageGate.Blocked(R.string.err_friends_only)
        "VERIFIED_VIP_ONLY" ->
            if (isSenderVerified) DirectMessageGate.Allowed else DirectMessageGate.Blocked(R.string.err_verified_only)
        else -> DirectMessageGate.Allowed
    }
}
