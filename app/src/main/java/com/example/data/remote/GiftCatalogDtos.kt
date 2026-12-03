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
    val progress: Double = 0.0
)

@JsonClass(generateAdapter = true)
data class RankTierDto(
    val tier: String = "",
    val name: String = "",
    val nameEn: String = "",
    val minScore: Long = 0
)
