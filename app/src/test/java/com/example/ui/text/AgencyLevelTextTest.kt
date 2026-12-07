package com.example.ui.text

import com.example.data.model.UserProfile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H116: `agencyLevelText()` fell back to a starter rank ("Diamond Lv4" for agents, "Basic Lv1"
 * otherwise), and that fallback is what the corner widget drew next to the user's own name. A
 * rank is a claim about the account, so an absent level must render nothing.
 */
class AgencyLevelTextTest {

    @Test
    fun agentWithoutAServerLevelHasNoRank() {
        val profile = UserProfile(uid = "u1", name = "ريم", isAgent = true, agencyLevel = "")
        assertEquals(UiText.Dynamic(""), profile.agencyLevelText())
        assertNull(profile.agencyLevelTextOrNull())
    }

    @Test
    fun nonAgentWithoutAServerLevelHasNoRank() {
        val profile = UserProfile(uid = "u2", name = "سام", isAgent = false, agencyLevel = "   ")
        assertEquals(UiText.Dynamic(""), profile.agencyLevelText())
        assertNull(profile.agencyLevelTextOrNull())
    }

    @Test
    fun serverLevelIsShownAsSent() {
        val profile = UserProfile(uid = "u3", name = "ليلى", isAgent = true, agencyLevel = "Lv.3 ⭐")
        assertEquals(UiText.Dynamic("Lv.3 ⭐"), profile.agencyLevelText())
        assertEquals(UiText.Dynamic("Lv.3 ⭐"), profile.agencyLevelTextOrNull())
    }
}
