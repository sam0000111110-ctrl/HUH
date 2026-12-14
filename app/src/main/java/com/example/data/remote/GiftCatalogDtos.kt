package com.example.data.remote

import com.squareup.moshi.JsonClass

@JsonClass(generateAdapter = true)
data class GiftCatalogResponseDto(
    val gifts: List<GiftDto> = emptyList()
)

@JsonClass(generateAdapter = true)
data class GiftDto(
    val giftId: String,
    val name: String,
    val nameEn: String = "",
    val emoji: String = "",
    val coinsCost: Int,
    /**
     * What this caller is actually charged, computed by the same function the ledger charges with.
     * Null when the server did not say - the picker then shows no price rather than working one out
     * (H158).
     */
    val userCoinsCost: Int? = null,
    val tier: String = "STANDARD",
    val animationKey: String = "",
    val soundKey: String = "",
    val sortOrder: Int = 0
)

@JsonClass(generateAdapter = true)
data class MyRankResponseDto(
    val rank: RankDto? = null,
    val tiers: List<RankTierDto> = emptyList()
)

@JsonClass(generateAdapter = true)
data class RankDto(
    val tier: String = "",
    val name: String = "",
    val nameEn: String = "",
    val minScore: Long = 0,
    val score: Long = 0,
    val nextTier: String? = null,
    val nextMinScore: Long? = null,
    val progress: Double = 0.0,
    /** Percent off the listed gift price this rank earns. 0 for the first tier. */
    val giftDiscountPercent: Int = 0
)

/**
 * One row of the creator leaderboard, exactly as the server computes it: a position over the
 * rank score, the score itself, and the tier that score resolves to. There is no follower count
 * and no live badge because the server does not compute either.
 */
@JsonClass(generateAdapter = true)
data class CreatorLeaderboardEntryDto(
    val position: Int = 0,
    val uid: String = "",
    val displayName: String = "",
    val countryCode: String = "",
    val tier: String = "",
    val tierName: String = "",
    val tierNameEn: String = "",
    val score: Long = 0
)

/**
 * The page, the caller's own position even when it falls outside the page, and the floor the
 * server sets under which there is no ranking to show yet.
 */
@JsonClass(generateAdapter = true)
data class CreatorLeaderboardResponseDto(
    val entries: List<CreatorLeaderboardEntryDto> = emptyList(),
    val totalRanked: Int = 0,
    val minimumRequired: Int = 0,
    val rankable: Boolean = false,
    val me: CreatorLeaderboardEntryDto? = null
)

@JsonClass(generateAdapter = true)
data class RankTierDto(
    val tier: String = "",
    val name: String = "",
    val nameEn: String = "",
    val minScore: Long = 0
)

@JsonClass(generateAdapter = true)
data class GiftReceivedDto(
    val giftId: String = "",
    val giftName: String = "",
    val coinsCost: Int = 0,
    val senderName: String = "",
    val createdAtMs: Long = 0
)

/**
 * The badge the server says an account carries. `kind` is a token ("AGENT"), never a display string:
 * the client renders the label it has for the kind, and the server publishes no badge at all while the
 * agent program is off.
 */
@JsonClass(generateAdapter = true)
data class AccountBadgeDto(
    val kind: String = ""
)

/** `GET /api/users/<uid>/public`: display name, badge, rank and the gifts an account received. */
@JsonClass(generateAdapter = true)
data class PublicProfileResponseDto(
    val uid: String = "",
    val displayName: String = "",
    val badge: AccountBadgeDto? = null,
    val rank: RankDto? = null,
    val giftsReceivedCount: Int = 0,
    val recentGifts: List<GiftReceivedDto> = emptyList()
)

@JsonClass(generateAdapter = true)
data class GiftFeedEntryDto(
    val id: String = "",
    val senderUid: String = "",
    val senderName: String = "",
    val recipientUid: String = "",
    val recipientName: String = "",
    val giftId: String = "",
    val giftName: String = "",
    val coinsCost: Int = 0,
    val streamId: String? = null,
    val createdAtMs: Long = 0
)

/** `GET /api/gifts/feed`: the public, newest-first gift feed every user can see. */
@JsonClass(generateAdapter = true)
data class GiftFeedResponseDto(
    val gifts: List<GiftFeedEntryDto> = emptyList()
)

/** One row of the admin catalog (`GET /api/admin/gifts`): the public fields plus availability. */
@JsonClass(generateAdapter = true)
data class AdminGiftDto(
    val giftId: String,
    val name: String,
    val nameEn: String = "",
    val emoji: String = "",
    val coinsCost: Int,
    val tier: String = "STANDARD",
    val animationKey: String = "",
    val soundKey: String = "",
    val sortOrder: Int = 0,
    val isActive: Boolean = true
)

/** Body and answer of `PUT /api/admin/gifts`: the whole catalog replaces the old one. */
@JsonClass(generateAdapter = true)
data class AdminGiftCatalogDto(
    val gifts: List<AdminGiftDto> = emptyList()
)
