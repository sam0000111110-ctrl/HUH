package com.example.data.repository

import com.example.data.model.GiftItem
import com.example.data.remote.GiftDto
import com.example.data.remote.GiftFeedEntryDto
import com.example.data.remote.GiftReceivedDto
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
        userCoinsCost = dto.userCoinsCost,
        emoji = dto.emoji.ifBlank { "🎁" },
        soundEffectDesc = dto.nameEn,
        animationKey = dto.animationKey,
        soundKey = dto.soundKey,
        tier = dto.tier.ifBlank { "STANDARD" }
    )

    /**
     * The catalog the app should show: the server's, or nothing at all.
     *
     * [bundled] is kept for source compatibility and is deliberately unused. The bundled list
     * carries its own pointsCost, so falling back to it offered gifts at prices the server never
     * set - in exactly the case where an admin had deactivated every gift, or the catalog failed
     * to load. A bundled fallback is fine for emoji and animation assets; it is not fine for
     * coins. An empty result means "unavailable", and the caller shows a retry state.
     */
    fun resolveCatalog(serverGifts: List<GiftDto>?, bundled: List<GiftItem>): List<GiftItem> {
        return serverGifts
            ?.filter { it.giftId.isNotBlank() && it.coinsCost > 0 }
            ?.sortedBy { it.sortOrder }
            ?.map(::toGiftItem)
            .orEmpty()
    }

    /** res/raw file name for a gift's sound, or null when the gift has no sound slot. */
    fun soundResourceName(gift: GiftItem): String? {
        val key = gift.soundKey.ifBlank { gift.id }.trim()
        if (key.isEmpty()) return null
        // The catalog may name the slot with or without the `gift_` prefix; the file is
        // always `res/raw/<key>`, so the prefix is added once and never twice.
        return if (key.startsWith("gift_")) key else "gift_$key"
    }

    /**
     * res/raw file name for a gift's Lottie animation. It is `gift_anim_<key>` and not `gift_<key>`
     * because `res/raw/gift_rose.ogg` (the sound) and `gift_rose.json` would collide on one resource name.
     */
    fun animationResourceName(gift: GiftItem): String? {
        val key = gift.animationKey.ifBlank { gift.id }.trim().removePrefix("gift_")
        if (key.isEmpty()) return null
        return "gift_anim_$key"
    }

    fun rankLabel(rank: RankDto?): String {
        if (rank == null || rank.name.isBlank()) return ""
        return rank.name
    }

    /**
     * The emoji a feed or profile row shows. The feed stores the gift id, not the emoji, so the
     * catalog is the only place it can come from; an unknown or retired gift falls back to the
     * generic gift emoji rather than an empty box.
     */
    fun emojiForGiftId(giftId: String, catalog: List<GiftItem>): String =
        catalog.firstOrNull { it.id == giftId }?.emoji ?: "🎁"

    /** The feed's rows as the app renders them, with the catalog's emoji filled in. */
    fun feedRows(entries: List<GiftFeedEntryDto>?, catalog: List<GiftItem>): List<GiftFeedRow> =
        (entries ?: emptyList()).map { e ->
            GiftFeedRow(
                key = e.id.ifBlank { "${e.giftId}-${e.createdAtMs}" },
                emoji = emojiForGiftId(e.giftId, catalog),
                giftName = e.giftName,
                senderName = e.senderName,
                recipientName = e.recipientName,
                coinsCost = e.coinsCost
            )
        }

    /** The gifts an account received, as the profile renders them. */
    fun receivedRows(entries: List<GiftReceivedDto>?, catalog: List<GiftItem>): List<GiftReceivedRow> =
        (entries ?: emptyList()).map { e ->
            GiftReceivedRow(
                key = "${e.giftId}-${e.createdAtMs}",
                emoji = emojiForGiftId(e.giftId, catalog),
                giftName = e.giftName,
                senderName = e.senderName,
                coinsCost = e.coinsCost
            )
        }

    /** 0..1 toward the next tier, already clamped by the server. */
    fun rankProgress(rank: RankDto?): Float {
        val p = rank?.progress ?: 0.0
        return p.coerceIn(0.0, 1.0).toFloat()
    }
}

/** One row of the public gift feed, already resolved against the catalog. */
data class GiftFeedRow(
    val key: String,
    val emoji: String,
    val giftName: String,
    val senderName: String,
    val recipientName: String,
    val coinsCost: Int
)

/** One gift on an account's profile, already resolved against the catalog. */
data class GiftReceivedRow(
    val key: String,
    val emoji: String,
    val giftName: String,
    val senderName: String,
    val coinsCost: Int
)
