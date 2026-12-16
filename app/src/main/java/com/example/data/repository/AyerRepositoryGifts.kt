package com.example.data.repository

import com.example.R
import com.example.data.model.GiftItem
import com.example.data.remote.SendGiftRequestDto
import java.util.UUID
import com.example.data.repository.AyerRepository.GiftSendResult


/**
 * Gifts: sending a gift, the catalog and the feed, and the engagement a gift records.
 *
 * These are extension functions on [AyerRepository] so the file that holds the rest of the
 * repository stops growing here. The public methods of the same name stay on the class as
 * one-expression forwarders, so every caller is unchanged and there is still one implementation of
 * each operation. Bodies moved verbatim; the only edits are the receiver on the declaration and the
 * dedent, and a forwarder cannot drift from its implementation because each one is a single call.
 *
 * The credential is not here: getBearerHeader stays on the class and the token source it reads
 * stays private to the class, so no token is reachable from this file.
 */


internal suspend fun AyerRepository.recordGiftEngagementImpl() {
    val current = _engagementState.value
    val newGifts = current.todayGiftsSent + 1
    _engagementState.value = current.copy(
        todayGiftsSent = newGifts,
        todayEngagementPoints = current.todayEngagementPoints + 15
    )
    _dailyMissions.value = _dailyMissions.value.map { mission ->
        if (mission.id == "mission_gifts") {
            mission.copy(currentProgress = newGifts.coerceAtMost(mission.targetProgress))
        } else mission
    }
}

internal suspend fun AyerRepository.sendGiftImpl(
    gift: GiftItem,
    streamHost: String,
    recipientUid: String = "",
    streamId: String? = null,
    lineText: String? = null,
    giftEmoji: String? = null
): GiftSendResult {
    val api = platformApi ?: return GiftSendResult(sent = false)
    val bearer = getBearerHeader() ?: return GiftSendResult(sent = false)
    if (recipientUid.isBlank() && streamId.isNullOrBlank()) return GiftSendResult(sent = false)
    val res = runCatching {
        api.sendGift(
            bearer,
            SendGiftRequestDto(
                recipientUid = recipientUid,
                giftId = gift.id,
                giftName = "${gift.name} ${gift.emoji}",
                coinsCost = gift.pointsCost,
                idempotencyKey = "gift_${UUID.randomUUID()}",
                streamId = streamId,
                lineText = lineText,
                giftEmoji = giftEmoji
            )
        )
    }.getOrNull() ?: return GiftSendResult(sent = false)
    val body = res.body()
    if (res.isSuccessful && body != null) {
        refreshWalletFromBackend()
        return GiftSendResult(sent = true, duplicate = body.duplicate, linePosted = body.linePosted)
    }
    return GiftSendResult(sent = false)
}
/**
 * The live gift catalog: prices and availability are the admin panel's, so the app asks
 * the server and only falls back to this bundled list when it cannot.
 */
internal suspend fun AyerRepository.fetchGiftCatalogImpl(): List<GiftItem> {
    val bundled = getAvailableGifts()
    val api = platformApi ?: return bundled
    val res = runCatching { api.getGiftCatalog() }.getOrNull() ?: return bundled
    if (!res.isSuccessful) return bundled
    return GiftCatalogMapper.resolveCatalog(res.body()?.gifts, bundled)
}
/** The public gift feed: newest public gifts across the app. */
/**
 * The public gift feed. Null means the feed could not be read, which the caller has to tell
 * apart from a feed with nothing in it: an empty list is a quiet feed, not a failed request.
 */
internal suspend fun AyerRepository.fetchGiftFeedImpl(limit: Int = 20, catalog: List<GiftItem> = emptyList()): List<GiftFeedRow>? {
    val api = platformApi ?: return null
    val res = runCatching { api.getGiftFeed(limit) }.getOrNull() ?: return null
    if (!res.isSuccessful) return null
    return GiftCatalogMapper.feedRows(res.body()?.gifts, catalog.ifEmpty { getAvailableGifts() })
}

internal fun AyerRepository.getAvailableGiftsImpl(): List<GiftItem> {
    return listOf(
        GiftItem("gift_rose", "وردة حمراء", 5, "🌹", "تأثير الورود المتطايرة", nameRes = R.string.gift_rose_name, effectRes = R.string.gift_rose_effect),
        GiftItem("gift_heart", "قلب نيون", 15, "💖", "نبضات قلب مضيئة", nameRes = R.string.gift_heart_name, effectRes = R.string.gift_heart_effect),
        GiftItem("gift_crown", "تاج الملوك", 50, "👑", "تتويج المضيف بالتاج الذهبي", nameRes = R.string.gift_crown_name, effectRes = R.string.gift_crown_effect),
        GiftItem("gift_diamond", "ماسة زرقاء", 100, "💎", "بريق الألماس الملكي", nameRes = R.string.gift_diamond_name, effectRes = R.string.gift_diamond_effect),
        GiftItem("gift_car", "سيارة رياضية", 300, "🏎️", "مرور سيارة نفاثة بالشاشة", nameRes = R.string.gift_car_name, effectRes = R.string.gift_car_effect),
        GiftItem("gift_rocket", "صاروخ الفضاء", 600, "🚀", "انطلاق صاروخ مع ألعاب نارية", nameRes = R.string.gift_rocket_name, effectRes = R.string.gift_rocket_effect)
    )
}
