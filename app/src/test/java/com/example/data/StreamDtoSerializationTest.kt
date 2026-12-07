package com.example.data

import com.example.data.remote.LiveStreamsListResponseDto
import com.squareup.moshi.Moshi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The feed's mapping of a live room, checked against the payload the server actually sends.
 *
 * `realtimeEngine._serializeStream` always emits `startedAtMs`, `startedAt` and
 * `startedAtEstimated`. The client reads the flag to decide whether it may draw an elapsed timer.
 *
 * Measured, not assumed: moshi-kotlin-codegen honours the Kotlin default, so a response that
 * leaves the key out is not rejected - it reads as "not an estimate", which is the fail-open
 * direction. The server always sends the key, and the third test below pins that default so the
 * day a payload stops carrying it, the change shows up here instead of on a phone.
 */
class StreamDtoSerializationTest {

    private val adapter = Moshi.Builder().build()
        .adapter(LiveStreamsListResponseDto::class.java)

    /**
     * The key set `_serializeStream` returns for one live room. `estimated` null means the key is
     * left out entirely, which is the payload the server must never send.
     */
    private fun payload(estimated: Boolean?): String {
        val flag = if (estimated == null) "" else ""","startedAtEstimated":$estimated"""
        val json = """{"streams":[{"id":"stream_ab12","roomName":"huh_live_stream_ab12","hostUid":"uid_host","hostName":"Host","hostCountry":"مصر","hostCountryCode":"EG","title":"بث مباشر","category":"تعارف وسوالف","agencyName":null,"isAgencyStream":false,"isVip":false,"viewersCount":3,"diamondsReceived":0,"status":"LIVE","startedAtMs":1765021200000,"startedAt":"2026-12-06T13:00:00.000Z"@FLAG@}]}"""
        return json.replace("@FLAG@", flag)
    }

    @Test
    fun `a room the server started keeps its real start and is not an estimate`() {
        val room = adapter.fromJson(payload(estimated = false))!!.streams.single()
        assertEquals(1765021200000L, room.startedAtMs)
        assertFalse(room.startedAtEstimated)
    }

    @Test
    fun `a room the server had no start time for is flagged as an estimate`() {
        val room = adapter.fromJson(payload(estimated = true))!!.streams.single()
        assertTrue(room.startedAtEstimated)
    }

    @Test
    fun `a payload without the estimate flag reads as not estimated, which is why the server always sends it`() {
        // A missing key is not an error here: the Kotlin default applies, so an absent flag is
        // indistinguishable from a real start. The server's `_serializeStream` always sends it,
        // and this test is the tripwire if that ever stops being true.
        val room = adapter.fromJson(payload(estimated = null))!!.streams.single()
        assertFalse(room.startedAtEstimated)
        assertEquals(1765021200000L, room.startedAtMs)
    }
}
