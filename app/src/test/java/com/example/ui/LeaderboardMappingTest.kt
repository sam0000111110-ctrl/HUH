// The leaderboard card used to be built on the device from the reader's own balance, so it put
// whoever opened it at rank 1 with a number nothing had computed. These tests hold the mapping
// to the rule that replaced it: every number on a row is the server's, and a row the server did
// not rank simply is not there.
package com.example.ui

import com.example.data.remote.CreatorLeaderboardEntryDto
import com.example.data.remote.CreatorLeaderboardResponseDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LeaderboardMappingTest {

    private fun row(
        position: Int = 1,
        uid: String = "creator_1",
        displayName: String = "Creator",
        score: Long = 1200,
        countryCode: String = "EG"
    ) = CreatorLeaderboardEntryDto(
        position = position,
        uid = uid,
        displayName = displayName,
        countryCode = countryCode,
        tier = "GOLD",
        tierName = "ذهبي",
        tierNameEn = "Gold",
        score = score
    )

    @Test
    fun aRowCarriesTheServersNumbersUnchanged() {
        val item = row(position = 4, score = 7_250).toLeaderboardItem("someone_else")
        assertEquals(4, item.rank)
        assertEquals(7_250, item.pointsAccumulated)
        assertEquals("Creator", item.name)
        assertEquals("EG", item.countryCode)
        assertEquals("GOLD", item.tier)
        assertFalse(item.isCurrentUser)
    }

    @Test
    fun theReaderIsMarkedOnlyByTheirOwnUid() {
        assertTrue(row(uid = "me_1").toLeaderboardItem("me_1").isCurrentUser)
        assertFalse(row(uid = "me_1").toLeaderboardItem("me_2").isCurrentUser)
        // A blank uid is nobody's row, so it can never be the reader's own.
        assertFalse(row(uid = "").toLeaderboardItem("").isCurrentUser)
    }

    @Test
    fun aNameTheServerDidNotSendStaysEmptyInsteadOfBeingInvented() {
        val item = row(displayName = "").toLeaderboardItem("me_1")
        assertEquals("", item.name)
        // Nothing here fills a missing name, a follower count or a live badge from the balance.
        assertEquals(0, item.country.length)
    }

    @Test
    fun anUnrankedAnswerIsNotAPage() {
        val empty = CreatorLeaderboardResponseDto()
        assertFalse(empty.rankable)
        assertEquals(0, empty.entries.size)
        assertTrue(empty.me == null)
    }
}
