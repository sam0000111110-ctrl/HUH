package com.example

import com.example.data.model.GiftItem
import com.example.data.remote.GiftDto
import com.example.data.remote.GiftFeedEntryDto
import com.example.data.remote.GiftReceivedDto
import com.example.data.remote.RankDto
import com.example.data.repository.GiftCatalogMapper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GiftCatalogMapperTest {

    private val bundled = listOf(
        GiftItem("gift_rose", "وردة", 5, "🌹", ""),
        GiftItem("gift_rocket", "صاروخ", 600, "🚀", "")
    )

    @Test
    fun `server catalog replaces the bundled one and keeps the admin price`() {
        val server = listOf(
            GiftDto(giftId = "gift_rose", name = "وردة حمراء", emoji = "🌹", coinsCost = 40, animationKey = "gift_rose", soundKey = "gift_rose", sortOrder = 20),
            GiftDto(giftId = "gift_star", name = "نجمة", emoji = "⭐", coinsCost = 90, sortOrder = 10)
        )
        val resolved = GiftCatalogMapper.resolveCatalog(server, bundled)
        assertEquals(listOf("gift_star", "gift_rose"), resolved.map { it.id })
        assertEquals(40, resolved.first { it.id == "gift_rose" }.pointsCost)
        assertEquals("gift_rose", resolved.first { it.id == "gift_rose" }.soundKey)
    }

    @Test
    fun `an empty or unpriced server answer offers no gifts rather than bundled prices`() {
        // The bundled list carries its own pointsCost, so using it as a fallback quoted prices the
        // server never set. An empty answer must read as "unavailable", not as a price list.
        assertTrue(GiftCatalogMapper.resolveCatalog(null, bundled).isEmpty())
        assertTrue(GiftCatalogMapper.resolveCatalog(emptyList(), bundled).isEmpty())
        assertTrue(
            GiftCatalogMapper.resolveCatalog(
                listOf(GiftDto(giftId = "gift_x", name = "x", coinsCost = 0)),
                bundled
            ).isEmpty()
        )
    }

    @Test
    fun `a gift without a name still gets an emoji and a tier`() {
        val item = GiftCatalogMapper.toGiftItem(GiftDto(giftId = "gift_x", name = "x", coinsCost = 7))
        assertEquals("🎁", item.emoji)
        assertEquals("STANDARD", item.tier)
    }

    @Test
    fun `the sound slot resolves to a raw resource name and an empty slot stays silent`() {
        assertEquals("gift_rose", GiftCatalogMapper.soundResourceName(GiftItem("gift_rose", "n", 5, "🌹", "", soundKey = "gift_rose")))
        assertEquals("gift_rose", GiftCatalogMapper.soundResourceName(GiftItem("gift_rose", "n", 5, "🌹", "")))
        assertEquals("gift_star", GiftCatalogMapper.soundResourceName(GiftItem("x", "n", 5, "⭐", "", soundKey = "star")))
        assertNull(GiftCatalogMapper.soundResourceName(GiftItem("", "n", 5, "🌹", "", soundKey = "")))
        assertEquals("gift_anim_rose", GiftCatalogMapper.animationResourceName(GiftItem("gift_rose", "n", 5, "🌹", "", animationKey = "gift_rose")))
        assertEquals("gift_anim_star", GiftCatalogMapper.animationResourceName(GiftItem("x", "n", 5, "⭐", "", animationKey = "star")))
        assertEquals("gift_anim_crown", GiftCatalogMapper.animationResourceName(GiftItem("gift_crown", "n", 5, "👑", "")))
    }

    @Test
    fun `rank progress is clamped and a missing rank renders nothing`() {
        assertEquals(1f, GiftCatalogMapper.rankProgress(RankDto(progress = 4.2)), 0.0001f)
        assertEquals(0f, GiftCatalogMapper.rankProgress(RankDto(progress = -1.0)), 0.0001f)
        assertEquals(0f, GiftCatalogMapper.rankProgress(null), 0.0001f)
        assertTrue(GiftCatalogMapper.rankLabel(null).isEmpty())
        assertEquals("ذهبي", GiftCatalogMapper.rankLabel(RankDto(name = "ذهبي")))
    }

    @Test
    fun `feed rows carry the catalog emoji and a stable key`() {
        val rows = GiftCatalogMapper.feedRows(
            listOf(
                GiftFeedEntryDto(id = "e1", senderName = "سارة", recipientName = "أحمد", giftId = "gift_rose", giftName = "وردة", coinsCost = 40),
                GiftFeedEntryDto(id = "e2", senderName = "منى", recipientName = "خالد", giftId = "gift_gone", giftName = "هدية قديمة", coinsCost = 10)
            ),
            bundled
        )
        assertEquals(2, rows.size)
        assertEquals("🌹", rows[0].emoji)
        assertEquals("🎁", rows[1].emoji)
        assertEquals("e1", rows[0].key)
        assertEquals("سارة", rows[0].senderName)
    }

    @Test
    fun `received rows resolve the emoji and an empty feed is empty not broken`() {
        val rows = GiftCatalogMapper.receivedRows(
            listOf(GiftReceivedDto(giftId = "gift_rocket", giftName = "صاروخ", coinsCost = 600, senderName = "سارة", createdAtMs = 5)),
            bundled
        )
        assertEquals("🚀", rows.single().emoji)
        assertEquals("gift_rocket-5", rows.single().key)
        assertTrue(GiftCatalogMapper.receivedRows(null, bundled).isEmpty())
        assertTrue(GiftCatalogMapper.feedRows(null, bundled).isEmpty())
    }
}
