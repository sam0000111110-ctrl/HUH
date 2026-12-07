package com.example.fcm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H66: a malformed incoming-call push was patched up with invented identifiers - `call_<now>`
 * for a missing call id, `ayer_1on1_<callId>` for a missing room, `remote_caller` for a missing
 * caller - and those values were then ring-acked, pre-warmed and shown as a ringing call for a
 * call the server never created.
 */
class IncomingCallPushParserTest {

    private fun push(vararg pairs: Pair<String, String>): Map<String, String> = mapOf(*pairs)

    @Test
    fun pushWithoutACallIdIsDropped() {
        assertNull(IncomingCallPushParser.parse(push("room_name" to "room-1")))
    }

    @Test
    fun pushWithoutARoomIsDropped() {
        assertNull(IncomingCallPushParser.parse(push("call_id" to "call-1")))
    }

    @Test
    fun blankIdentifiersAreDroppedNotFilledIn() {
        assertNull(IncomingCallPushParser.parse(push("call_id" to "   ", "room_name" to "room-1")))
        assertNull(IncomingCallPushParser.parse(push("call_id" to "call-1", "room_name" to "")))
    }

    @Test
    fun aCompletePushCarriesExactlyWhatTheServerSent() {
        val parsed = IncomingCallPushParser.parse(
            push(
                "call_id" to "call-1",
                "room_name" to "room-1",
                "caller_id" to "uid-9",
                "caller_name" to "ريم",
                "call_type" to "AUDIO"
            )
        )
        assertEquals("call-1", parsed?.callId)
        assertEquals("room-1", parsed?.roomName)
        assertEquals("uid-9", parsed?.callerId)
        assertEquals("ريم", parsed?.callerName)
        assertFalse("AUDIO must not become a video call", parsed?.isVideo ?: true)
    }

    @Test
    fun aMissingCallerIdStaysEmptyInsteadOfBecomingAPlaceholder() {
        val parsed = IncomingCallPushParser.parse(
            push("call_id" to "call-1", "room_name" to "room-1")
        )
        assertEquals("", parsed?.callerId)
        assertNull(parsed?.callerName)
        assertTrue("an absent call_type keeps the existing video default", parsed?.isVideo ?: false)
    }
}
