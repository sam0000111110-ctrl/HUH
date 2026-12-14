package com.example.data

import androidx.annotation.StringRes
import com.example.R

/**
 * The agent transfer screen's rules, without Compose and without a server.
 *
 * Two jobs. The first is to turn the server's own refusal codes into the app's sentences: the server
 * decides why a transfer is refused (`AGENT_ONLY`, `INSUFFICIENT_COINS`, `RECIPIENT_NOT_FOUND`, ...)
 * and the client's part is to say that in the reader's language, not to guess at a reason of its own.
 * A code this build does not know is not mapped, and the caller shows the server's sentence instead.
 *
 * The second is the amount: a transfer is a whole number of coins, more than zero, no more than the
 * balance. Nothing here decides whether the account may transfer at all - that is the server's
 * answer, carried by `agentRewards.canTransfer`, and a client that second-guessed it would be a
 * second source of truth for who is an agent.
 */
object AgentTransferRules {

    /** Codes the screen has a sentence for. Anything else falls through to the server's own text. */
    @StringRes
    fun messageResFor(code: String?): Int? = when (code?.trim()?.uppercase()) {
        "AGENT_ONLY" -> R.string.agent_transfer_err_agent_only
        "INSUFFICIENT_COINS" -> R.string.agent_transfer_err_insufficient
        "RECIPIENT_NOT_FOUND" -> R.string.agent_transfer_err_recipient_unknown
        "INVALID_RECIPIENT", "INVALID_UID" -> R.string.agent_transfer_err_recipient_invalid
        "FEATURE_DISABLED" -> R.string.agent_transfer_err_disabled
        "GIFT_GRANT_NOT_FOUND", "GIFT_GRANT_ALREADY_TRANSFERRED" -> R.string.agent_transfer_err_gift_gone
        "INVALID_COIN_TRANSFER_AMOUNT", "TRANSFER_TOO_LARGE" -> R.string.agent_transfer_err_amount
        "IDEMPOTENCY_KEY_REUSED" -> R.string.agent_transfer_err_retry
        else -> null
    }

    /**
     * The amount the field is asking for, or null when it is not a transfer yet.
     *
     * Null covers an empty field, a negative or zero amount, and anything above the balance: all
     * three are "the confirm button does nothing", and the screen says which by showing the balance.
     */
    fun amountFor(raw: String, balance: Int): Int? {
        val parsed = raw.trim().toIntOrNull() ?: return null
        return parsed.takeIf { it > 0 && balance > 0 && it <= balance }
    }

    /**
     * The recipient a transfer would send to, or null when the field does not hold one.
     *
     * Trimmed first, because a paste usually carries a trailing newline. Then refused when it is
     * obviously not a uid: a display name or an email pasted by mistake carries a space or an '@',
     * and sending it would only come back as RECIPIENT_NOT_FOUND. Anything that could be a uid is
     * left to the server, which is the only side that knows which uids exist.
     */
    fun recipientFor(raw: String): String? {
        val uid = raw.trim()
        val looksLikeUid = uid.isNotEmpty() && uid.length <= 128 && uid.none { it.isWhitespace() || it == '@' }
        return uid.takeIf { looksLikeUid }
    }

    /** The free part of a transfer, so the screen can say plainly what travels as free coins. */
    fun freePartFor(amount: Int, freeCoinsRemaining: Int): Int {
        if (amount <= 0 || freeCoinsRemaining <= 0) return 0
        return minOf(amount, freeCoinsRemaining)
    }
}

/**
 * The failure for a refused transfer: the app's sentence for a code it knows, otherwise the server's
 * own message, otherwise the caller's fallback.
 */
internal fun agentTransferFailure(code: String, message: String, fallback: () -> String): Throwable {
    AgentTransferRules.messageResFor(code)?.let { return AyerError(it) }
    return IllegalStateException(message.ifBlank { fallback() })
}

/**
 * A transfer whose request never got an answer: it failed before the server replied, so whether it
 * landed is unknown. The sheet keeps the same idempotency key for the retry in that case, and mints
 * a new one only after a definite answer.
 */
class AgentTransferUnanswered(cause: Throwable) : IllegalStateException(cause.message, cause)
