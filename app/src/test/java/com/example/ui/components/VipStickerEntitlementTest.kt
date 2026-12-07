package com.example.ui.components

import com.example.data.remote.SubscriptionStatusDto
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H91: the VIP sticker set was bundled with client-authored status labels ("VIP", "SUPER", "TOP 1",
 * "EXCLUSIVE") that any account could send, and a missing label was stamped "VIP" anyway. Nothing
 * checked a subscription, so the badges were cosmetic and forgeable.
 */
class VipStickerEntitlementTest {

    @Test
    fun noVipStickerCarriesAStatusLabelOfItsOwn() {
        val labelled = LiveEmoteRepository.allEmotes
            .filter { it.category == EmoteCategory.VIP_STICKERS }
            .filter { it.badgeText != null }
        assertTrue("VIP stickers must not carry a client-authored status: $labelled", labelled.isEmpty())
    }

    @Test
    fun theVipCategoryIsOfferedOnlyToAnActiveSubscription() {
        assertFalse(EmoteCategory.VIP_STICKERS in visibleEmoteCategories(null))
        assertFalse(
            EmoteCategory.VIP_STICKERS in visibleEmoteCategories(SubscriptionStatusDto(active = false, badge = "VIP"))
        )
        assertTrue(
            EmoteCategory.VIP_STICKERS in visibleEmoteCategories(SubscriptionStatusDto(active = true, badge = "VIP"))
        )
        assertTrue(EmoteCategory.REACTIONS in visibleEmoteCategories(null))
    }
}
