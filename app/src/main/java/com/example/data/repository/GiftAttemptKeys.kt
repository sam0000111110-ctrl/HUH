package com.example.data.repository

import java.util.UUID

/**
 * The idempotency key of a gift attempt that has no answer yet.
 *
 * The key belongs to the attempt, not to the tap. When a gift request leaves the device and no
 * answer comes back, the coins may already have moved: the person sees a failure, taps again, and
 * the server has to recognise the second request as the same gift. A key minted per tap made the
 * retry an unrelated operation, which is a second charge for one gift, and that is the worst
 * outcome this feature can produce.
 *
 * So a key is kept from the moment the request is built until the server answers. An answer of any
 * kind, a success, a refusal or a duplicate, settles the attempt and the next tap is a new gift.
 * Only a request that never came back keeps its key, and only for [ttlMs], because an attempt the
 * person abandoned ten minutes ago must not swallow a gift they mean to send now.
 *
 * In memory and per process on purpose: this covers a retry inside the session, which is the case
 * that loses money. A process restart forgets the key, and a gift tapped after it is a new attempt.
 */
internal class GiftAttemptKeys(
    private val ttlMs: Long = TTL_MS,
    private val now: () -> Long = { System.currentTimeMillis() }
) {
    private class Attempt(val key: String, val createdAtMs: Long)

    private val attempts = mutableMapOf<String, Attempt>()

    /** The key this attempt carries: the unresolved one when there is one, otherwise a new key. */
    @Synchronized
    fun keyFor(scope: String): String {
        val at = now()
        val existing = attempts[scope]
        if (existing != null && at - existing.createdAtMs < ttlMs) return existing.key
        val key = "gift_${UUID.randomUUID()}"
        attempts[scope] = Attempt(key, at)
        return key
    }

    /** The server answered, so this attempt is over and the next tap is a new gift. */
    @Synchronized
    fun resolve(scope: String) {
        attempts.remove(scope)
    }

    /** Attempts still waiting on an answer, after dropping the ones past [ttlMs]. */
    @Synchronized
    fun unresolvedCount(): Int {
        val at = now()
        attempts.entries.removeAll { at - it.value.createdAtMs >= ttlMs }
        return attempts.size
    }

    /** What an attempt is: the recipient, the room it belongs to, and the gift. */
    companion object {
        /**
         * Long enough for a person to see the failure and tap again, short enough that a forgotten
         * attempt does not own the next gift of the same kind.
         */
        const val TTL_MS = 10 * 60 * 1000L

        fun scopeOf(recipientUid: String, streamId: String?, giftId: String): String =
            "${recipientUid.trim()}|${streamId.orEmpty().trim()}|${giftId.trim()}"
    }
}
