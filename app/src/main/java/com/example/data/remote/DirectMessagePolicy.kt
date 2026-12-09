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
 *
 * A missing `directMessagePermission` and an unreadable one are two different things and they
 * answer differently. Missing means the field was never written, and the product default is that a
 * new account accepts messages from everyone until its owner closes it, so absent stays open. A
 * value outside the four is not the default, it is corruption: `canReceiveDirectMessage` in
 * `firestore.rules` refuses anything that is not one of the four, so the app refuses it too rather
 * than offering a compose box whose send the rule then rejects.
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
        "EVERYONE" -> DirectMessageGate.Allowed
        "NOBODY" -> DirectMessageGate.Blocked(R.string.err_dm_disabled)
        "FRIENDS_ONLY" ->
            if (isAcceptedFriend) DirectMessageGate.Allowed else DirectMessageGate.Blocked(R.string.err_friends_only)
        "VERIFIED_VIP_ONLY" ->
            if (isSenderVerified) DirectMessageGate.Allowed else DirectMessageGate.Blocked(R.string.err_verified_only)
        // Everything outside those four, a blank string included. The rule refuses the same values.
        else -> DirectMessageGate.Blocked(R.string.err_dm_disabled)
    }
}
