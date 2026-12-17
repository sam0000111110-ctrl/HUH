package com.example.data.repository

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The key of a gift attempt, without a network in the way.
 *
 * A retry after a request that never came back has to carry the same key, because the coins may
 * already have moved on the server. Everything else here follows from that: an answer of any kind
 * ends the attempt, and an attempt nobody answered expires rather than owning the next gift.
 */
class GiftAttemptKeysTest {

    private var now = 1_000_000L

    private fun keys() = GiftAttemptKeys(now = { now })

    @Test
    fun `a second request for the same gift keeps the key of the first`() {
        val keys = keys()
        val scope = GiftAttemptKeys.scopeOf("recipient", "stream", "gift_rose")

        assertEquals("the same attempt carries one key", keys.keyFor(scope), keys.keyFor(scope))
    }

    @Test
    fun `a different recipient, room or gift is a different attempt`() {
        val keys = keys()
        val rose = GiftAttemptKeys.scopeOf("recipient", "stream", "gift_rose")

        assertNotEquals(keys.keyFor(rose), keys.keyFor(GiftAttemptKeys.scopeOf("other", "stream", "gift_rose")))
        assertNotEquals(keys.keyFor(rose), keys.keyFor(GiftAttemptKeys.scopeOf("recipient", "other", "gift_rose")))
        assertNotEquals(keys.keyFor(rose), keys.keyFor(GiftAttemptKeys.scopeOf("recipient", "stream", "gift_crown")))
    }

    @Test
    fun `an answered attempt is over, so the next tap is a new gift`() {
        val keys = keys()
        val scope = GiftAttemptKeys.scopeOf("recipient", "stream", "gift_rose")
        val first = keys.keyFor(scope)

        keys.resolve(scope)

        assertNotEquals("a deliberate second gift is charged as its own gift", first, keys.keyFor(scope))
        assertEquals(1, keys.unresolvedCount())
    }

    @Test
    fun `an attempt nobody answered stops owning the next gift after the ttl`() {
        val keys = keys()
        val scope = GiftAttemptKeys.scopeOf("recipient", "stream", "gift_rose")
        val first = keys.keyFor(scope)

        now += GiftAttemptKeys.TTL_MS - 1
        assertEquals("still inside the window", first, keys.keyFor(scope))

        now += 1
        assertNotEquals("past the window a new attempt starts", first, keys.keyFor(scope))
    }

    @Test
    fun `unresolvedCount forgets attempts past the ttl`() {
        val keys = keys()
        keys.keyFor(GiftAttemptKeys.scopeOf("a", "s", "g"))
        keys.keyFor(GiftAttemptKeys.scopeOf("b", "s", "g"))
        assertEquals(2, keys.unresolvedCount())

        now += GiftAttemptKeys.TTL_MS

        assertEquals(0, keys.unresolvedCount())
    }

    @Test
    fun `the keys it mints are the shape the server accepts as a client key`() {
        val key = keys().keyFor(GiftAttemptKeys.scopeOf("recipient", "stream", "gift_rose"))

        assertTrue("the route refuses a blank key", key.isNotBlank())
        assertTrue("a gift key is namespaced like the ones this app already sent: $key", key.startsWith("gift_"))
    }
}
