package com.example.data.repository

import com.example.data.model.GiftItem
import com.example.data.remote.GiftDto
import com.example.data.remote.RankDto

/**
 * Pure mapping between the server's gift catalog / rank payloads and what the UI renders.
 * Kept free of Android types so it can be unit-tested without a device.
 */
object GiftCatalogMapper {

    fun toGiftItem(dto: GiftDto): GiftItem = GiftItem(
        id = dto.giftId,
        name = dto.name,
        pointsCost = dto.coinsCost,
        emoji = dto.emoji.ifBlank { "🎁" },
        soundEffectDesc = dto.nameEn,
        animationKey = dto.animationKey,
        soundKey = dto.soundKey,
        tier = dto.tier.ifBlank { "STANDARD" }
    )

    /**
     * The catalog the app should show: the server's when it answered, otherwise the bundled
     * list. A server list that is empty or unpriced is treated as an outage, not as "no gifts".
     */
    fun resolveCatalog(serverGifts: List<GiftDto>?, bundled: List<GiftItem>): List<GiftItem> {
        val usable = serverGifts
            ?.filter { it.giftId.isNotBlank() && it.coinsCost > 0 }
            ?.sortedBy { it.sortOrder }
            ?.map(::toGiftItem)
            ?.takeIf { it.isNotEmpty() }
        return usable ?: bundled
    }

    /** res/raw file name for a gift's sound, or null when the gift has no sound slot. */
    fun soundResourceName(gift: GiftItem): String? {
        val key = gift.soundKey.ifBlank { gift.id }.trim()
        if (key.isEmpty()) return null
        // The catalog may name the slot with or without the `gift_` prefix; the file is
        // always `res/raw/<key>`, so the prefix is added once and never twice.
        return if (key.startsWith("gift_")) key else "gift_$key"
    }

    fun rankLabel(rank: RankDto?): String {
        if (rank == null || rank.name.isBlank()) return ""
        return rank.name
    }

    /** 0..1 toward the next tier, already clamped by the server. */
    fun rankProgress(rank: RankDto?): Float {
        val p = rank?.progress ?: 0.0
        return p.coerceIn(0.0, 1.0).toFloat()
    }
}
