package com.example.data.remote

import androidx.annotation.Keep
import com.example.calls.CallReliabilityConfigDto
import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass
import com.example.util.noticeRevokedSessions
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import org.json.JSONObject
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query
import java.util.concurrent.TimeUnit

@Keep
@JsonClass(generateAdapter = true)
data class AuthSyncRequestDto(
    val displayName: String,
    val email: String,
    val phoneNumber: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class BackendUserDto(
    val uid: String = "",
    val displayName: String = "",
    val email: String = "",
    val dob: String? = null,
    val ageYears: Int = 0,
    /**
     * Null when the server's answer does not carry the field. The summary merge keeps the local
     * value when this is null, for the same reason the Firestore document does: no news about
     * verification is not a denial of it.
     */
    val ageVerified: Boolean? = null,
    /**
     * Null when the answer says nothing about it, so a summary that omits the status cannot
     * overwrite the pair the row already holds. The server states it whenever it states
     * [ageVerified]; absence of both is no news, not "UNVERIFIED".
     */
    val ageVerificationStatus: String? = null,
    val isAdmin: Boolean = false,
    val adminRole: String = "NONE",
    /**
     * Empty when the server's answer does not carry the field. The summary merge keeps the local
     * status when this is blank, for the same reason the Firestore document does: no news is not
     * a status.
     */
    val status: String = "",
    val statusReason: String? = null,
    val underageLocked: Boolean = false,
    val underageLockedReason: String? = null,
    val isAgent: Boolean = false,
    val isHost: Boolean = false,
    val hostStatus: String = "NONE",
    val agentCommissionPercent: Int = 20,
    val hostCommissionPercent: Int = 50,
    val agencyId: String = "",
    val agencyName: String = "",
    val referralCode: String = "",
    val profileVisibility: String = "PUBLIC",
    val directMessagePermission: String = "EVERYONE"
)

@Keep
@JsonClass(generateAdapter = true)
data class EarningsAvailabilityDto(
    /**
     * Null when the payload did not carry the figure. A default of 0 here is a claim the account
     * can withdraw nothing, which is not the same fact as the server not saying: the payout screen
     * has a separate unknown state and every use of it is null-checked
     * (ui/screens/AgenciesScreen.kt:173), so the missing figure reaches it as missing.
     */
    val availableEarningsCoins: Int? = null,
    val unsettledCoins: Int = 0,
    val settlementHoldHours: Int = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class BackendWalletDto(
    val uid: String = "",
    val pointsBalance: Int = 0,
    val debtCoins: Int = 0,
    val heldCoins: Int = 0,
    val hostEarningsCoins: Int = 0,
    val subAgentsEarningsCoins: Int = 0,
    // Provenance: how much of each balance is free to use or to withdraw. Each one is a subset of
    // the number above it (freeCoinsRemaining <= pointsBalance, and the same for the two earnings
    // figures), and the server keeps them apart so a figure that cannot be withdrawn is never shown
    // as if it could. All three are 0 until the server starts writing them, so this DTO can ship
    // before anything fills them.
    val freeCoinsRemaining: Int = 0,
    val hostEarningsWithdrawableCoins: Int = 0,
    val subAgentsEarningsWithdrawableCoins: Int = 0,
    val reservedPayoutCoins: Int = 0,
    val platformRevenueCoins: Int = 0,
    val totalAccumulatedPoints: Int = 0,
    val totalPointsSpent: Int = 0,
    val lastDailyClaimMs: Long = 0L
)

@Keep
@JsonClass(generateAdapter = true)
data class BackendLedgerEntryDto(
    val entryUuid: String = "",
    val type: String = "",
    val amount: Int = 0,
    val balanceAfter: Int = 0,
    val description: String = "",
    val timestamp: Long = 0L
)

@Keep
@JsonClass(generateAdapter = true)
data class FeatureFlagsDto(
    val payoutsEnabled: Boolean = false,
    val missionRewardsEnabled: Boolean = false,
    val paidMediaEnabled: Boolean = false,
    val paidVideoEnabled: Boolean = false,
    val agenciesEnabled: Boolean = false,
    // The agent program. Off until the owner turns it on; when it is off the server publishes no
    // badge and refuses the agent routes, so the app has nothing to show.
    val agentRewardsEnabled: Boolean = false,
    // Keep a failed write on the device and replay it later. Off by default.
    val offlineWriteQueue: Boolean = false,
    // The admin live-hosts picker. Off by default; when it is off the route answers 503 and the
    // app hides the entry point instead of showing a list that cannot load.
    val adminLiveHostPickerEnabled: Boolean = false, val genderFieldEnabled: Boolean = false,
    // Paid chat images are scored at upload when this is on, images only: a priced video is never
    // scored, and each score is a provider call the owner pays for, so it ships off with no request.
    val chatMediaModerationEnabled: Boolean = false
)

/**
 * The server-side overrides for one language: `{ lang, version, copy: { key: text } }`.
 * An empty table is a valid answer and means "use the bundled strings".
 */
@Keep
@JsonClass(generateAdapter = true)
data class AppCopyResponseDto(
    val lang: String = "",
    val version: String = "",
    // Named "entries" here so the data class's own copy() stays unambiguous; on the wire it
    // still arrives as the backend's "copy" object.
    @Json(name = "copy") val entries: Map<String, String> = emptyMap()
)

@Keep
@JsonClass(generateAdapter = true)
data class WalletSummaryResponseDto(
    val user: BackendUserDto,
    val wallet: BackendWalletDto,
    val transactions: List<BackendLedgerEntryDto> = emptyList(),
    val featureFlags: FeatureFlagsDto = FeatureFlagsDto(),
    // Null when the server build predates subscriptions, which is the same as "not a member".
    val subscription: SubscriptionStatusDto? = null,
    /**
     * This account's public profile link, built by the server from its configured public address.
     * Null when none is configured, and then the profile offers no QR code and no share link: the
     * client must not assemble one, because the domain is not the app's to invent (H57).
     */
    val profileShareUrl: String? = null,
    // What is actually withdrawable right now, computed by the server. Null on a server build that
    // predates it, and the screen then falls back to the earnings buckets it already has.
    val earningsAvailability: EarningsAvailabilityDto? = null,
    /**
     * The stage schedule a paid-media unlock publishes (H33): the four amounts the server charges,
     * the price of the next tap, and how many stages are paid already.
     *
     * All three are nullable and default to null because only a tiered unlock response carries
     * them. An item with no staged tiers, and the 409 that refuses a price the buyer did not see,
     * publish none of them; `nextStagePriceCoins` is additionally null, by design, once all four
     * stages are paid. Null means "the server published no schedule", and the screen then shows no
     * price rather than computing one: the local `round(price * stage / 4)` formula is exactly the
     * disagreement H33 removed.
     */
    val stagePrices: List<Int>? = null,
    val nextStagePriceCoins: Int? = null,
    val deliveredStage: Int? = null,
    /**
     * True when this unlock was an idempotent replay: the stage was already paid for, so the server
     * charged nothing and answered 200 with the wallet as it stands (backend/src/routes/wallet.js
     * "Already paid for this stage"). The buyer must not be told coins were deducted.
     */
    val duplicate: Boolean = false,
    /** How many stages the server holds as paid for this message, on a replay. */
    val chargedStages: Int = 0,
    /**
     * The agency offers addressed to this account's verified contact, carried by the sign-in call so an
     * invitee learns they were invited without opening a screen they have no reason to know about yet.
     * Empty on a server build that predates invites, and empty when nothing is pending.
     */
    val pendingAgencyInvites: List<AgencyInviteDto> = emptyList(),
    /**
     * The badge the server publishes for this account, or null. It is absent while the agent program
     * is off, which is why "no badge" and "not read yet" are the same answer here.
     */
    val badge: AccountBadgeDto? = null,
    /**
     * What this account may pass on, and what it holds. Null on a server build that predates the
     * program; the transfer screen is unreachable without it.
     */
    val agentRewards: AgentRewardsDto? = null
)

/**
 * A gift the platform gave an agent, and what became of it.
 *
 * `status` is HELD until the agent passes it on, then TRANSFERRED. `coinsValue` is the catalog value
 * at issue time: what the gift is worth in the app, not a price anyone pays for it.
 */
@Keep
@JsonClass(generateAdapter = true)
data class AgentGiftGrantDto(
    val id: String = "",
    // Null when the issuance carried coins and no catalog gift.
    val giftId: String? = null,
    val giftName: String = "",
    val coinsValue: Int = 0,
    val status: String = "",
    val receivedFromUid: String? = null,
    val transferredToUid: String? = null,
    val createdAtMs: Long = 0,
    // Null while the grant is still held.
    val transferredAtMs: Long? = null
)

/** What the wallet says about the agent program: whether this account may pass things on, and what it holds. */
@Keep
@JsonClass(generateAdapter = true)
data class AgentRewardsDto(
    val canTransfer: Boolean = false,
    val heldGiftCount: Int = 0,
    val heldGifts: List<AgentGiftGrantDto> = emptyList(),
    val receivedGiftCount: Int = 0,
    val receivedGifts: List<AgentGiftGrantDto> = emptyList()
)

/** One agent-to-account coin move, as the server recorded it. No price, no seller. */
@Keep
@JsonClass(generateAdapter = true)
data class AgentCoinTransferDto(
    val id: String = "",
    val fromUid: String = "",
    val toUid: String = "",
    val coins: Int = 0,
    // Null when the sender left the note out.
    val note: String? = null,
    val createdAtMs: Long = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class AgentTransferRequestDto(
    val recipientUid: String = "",
    val coins: Int = 0,
    val note: String? = null,
    // One key per tap, like the payout request: a resend of this tap reuses it.
    val idempotencyKey: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class AgentGiftTransferRequestDto(
    val grantId: String = "",
    val recipientUid: String = "",
    val idempotencyKey: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class AgentTransferResponseDto(
    val transfer: AgentCoinTransferDto? = null,
    val duplicate: Boolean = false
)

@Keep
@JsonClass(generateAdapter = true)
data class AgentGiftTransferResponseDto(
    val grant: AgentGiftGrantDto? = null,
    val duplicate: Boolean = false
)

@Keep
@JsonClass(generateAdapter = true)
data class DailyBonusResponseDto(
    val wallet: BackendWalletDto,
    val creditedCoins: Int = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class MissionRewardRequestDto(
    val missionId: String
)

@Keep
@JsonClass(generateAdapter = true)
data class MissionRewardResponseDto(
    val wallet: BackendWalletDto,
    val creditedCoins: Int = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class ApplyHostRequestDto(
    val agencyName: String = "",
    // The recruiting sub-agent's code. It is what attributes this host to that sub-agent; an empty
    // or unknown code attributes nobody, which is the honest outcome rather than a guess.
    val agentCode: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class ApplyHostResponseDto(
    val user: BackendUserDto,
    // What the code did: NO_CODE, APPLIED, KEPT_EXISTING (a valid code that changed nothing because
    // this host already had an attribution) or UNKNOWN_CODE (it matched no sub-agent). Null on a
    // server build that predates it.
    val agentCodeOutcome: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class SetSubAgentCommissionRequestDto(
    val commissionPercent: Int
)

@Keep
@JsonClass(generateAdapter = true)
data class SetSubAgentCommissionResponseDto(
    val membership: AgencySubAgentDto,
    val previousCommissionPercent: Int? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class UnlockPaidMediaRequestDto(
    val chatId: String,
    val messageId: String,
    // Reveal stage 1..4 for tiered paid images; null = single full unlock (legacy).
    val stage: Int? = null,
    // The full price the buyer saw. The server refuses with 409 PRICE_CHANGED if it differs.
    val expectedPriceCoins: Int? = null
)

/** A buyer asking for their coins back on one paid message. The price is never sent. */
data class PaidMediaRefundRequestDto(
    val chatId: String,
    val messageId: String
)

/**
 * What happened to the copies the buyer was handed, when the refund paid out. Reported rather than
 * thrown (backend/src/paidMediaRefundRevoke.js), because the money is already back and the buyer has
 * to be told the file may still be reachable.
 */
data class PaidMediaRefundRevocationDto(
    // Null means the server did not say. A default of false would turn an omitted field into the
    // claim "the copy was not withdrawn", the opposite of what a half-sent answer can support.
    val revoked: Boolean? = null,
    val complete: Boolean? = null,
    val error: String? = null
)

/** The server's answer: its status, its reason and the sentence the buyer should read. */
data class PaidMediaRefundResponseDto(
    val messageId: String? = null,
    val status: String? = null,
    val reason: String? = null,
    val message: String? = null,
    val requestId: String? = null,
    val revocation: PaidMediaRefundRevocationDto? = null,
    // Set only when the refund had already happened: the amount that went back, so the app can say
    // what was returned instead of only that the request was refused.
    val refundedCoins: Int? = null
)

/**
 * One paid-media purchase the server holds a charge for, and whether it still owes the buyer.
 *
 * `undeliveredCoins` is zero when the content arrived or the money already went back, which is the
 * server's way of telling the app a debt is over; `refunded` names the second case on its own. A
 * purchase the server could not read is left out entirely, and the app keeps whatever it holds for
 * it rather than reading an omission as a settlement.
 */
data class PaidMediaRecoveryPurchaseDto(
    val chatId: String? = null,
    val messageId: String? = null,
    val undeliveredCoins: Int? = null,
    val refunded: Boolean? = null
)

data class PaidMediaRecoveryResponseDto(
    val count: Int? = null,
    val purchases: List<PaidMediaRecoveryPurchaseDto>? = null
)

data class SendGiftRequestDto(
    val recipientUid: String,
    val giftId: String,
    val giftName: String,
    val coinsCost: Int,
    val idempotencyKey: String,
    val streamId: String? = null,
    /**
     * The line the room shows for this gift, in the sender's language.
     *
     * The server writes that line itself, in the request that charges the coins, because a chat
     * line marked as a gift is what every viewer plays an animation for. The wording is still the
     * app's; only the authority to publish it is the server's.
     */
    val lineText: String? = null,
    val giftEmoji: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class SendGiftResponseDto(
    val senderWallet: BackendWalletDto,
    val recipientEarningsAdded: Int = 0,
    val agentCommissionAdded: Int = 0,
    val duplicate: Boolean = false,
    /**
     * Whether the gift's chat line was published. The coins moved either way, so a false is not a
     * failed gift: it is the part of the send the buyer can still act on.
     */
    val linePosted: Boolean = true
)

@Keep
@JsonClass(generateAdapter = true)
data class StreamViewerBlockRequestDto(
    val viewerUid: String,
    val blocked: Boolean
)

@Keep
@JsonClass(generateAdapter = true)
data class StreamViewerBlockResponseDto(
    val ok: Boolean = false,
    val blockedViewerUids: List<String> = emptyList(),
    /** False when the block is in force in the room but the chat row it also needs was not written. */
    val chatRowWritten: Boolean = true
)

@Keep
@JsonClass(generateAdapter = true)
data class VerifyPlayPurchaseRequestDto(
    val packageName: String,
    val productId: String,
    val purchaseToken: String,
    val orderId: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class ChatPushNotifyRequestDto(
    val recipientUid: String,
    val chatId: String? = null,
    val text: String? = null,
    // The stored message this notification is about. The server takes the notification text from
    // that document and refuses a request without it, and the notify call is best-effort, so a
    // missing id would turn every notification off with nothing in a log: no default.
    val messageId: String
)

@Keep
@JsonClass(generateAdapter = true)
data class BoostStatusDto(
    val boostedUntilMs: Long = 0L,
    val coinsCost: Int = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class BoostPurchaseRequestDto(
    val entryType: String = "BOOST_PROFILE",
    val amount: Int,
    val idempotencyKey: String
)

@Keep
@JsonClass(generateAdapter = true)
data class BoostPurchaseResponseDto(
    val coinsCost: Int = 0,
    val boostedUntilMs: Long = 0L
)

@Keep
@JsonClass(generateAdapter = true)
data class VerifyPlayPurchaseResponseDto(
    val wallet: BackendWalletDto,
    val creditedCoins: Int = 0,
    val debtSettled: Int = 0,
    /** Extra coins the server adds on the account's first pack; 0 on every later one. */
    val firstPurchaseBonusCoins: Int = 0,
    val alreadyCredited: Boolean = false,
    val duplicate: Boolean = false
)

@Keep
@JsonClass(generateAdapter = true)
data class SubmitAgeVerificationRequestDto(
    val displayName: String,
    val email: String,
    val dob: String,
    val ageYears: Int,
    val acceptedTermsAt: Long,
    val acceptedPrivacyAt: Long
)

@Keep
@JsonClass(generateAdapter = true)
data class SubmitAgeVerificationResponseDto(
    val submission: AdminAgeVerificationItemDto
)

@Keep
@JsonClass(generateAdapter = true)
data class AdminAgeVerificationItemDto(
    val uid: String = "",
    val displayName: String = "",
    val email: String = "",
    val dob: String = "",
    val ageYears: Int = 0,
    val status: String = "PENDING_REVIEW",
    val rejectionReason: String? = null,
    val submittedAtMs: Long = 0L
)

@Keep
@JsonClass(generateAdapter = true)
data class AdminAgeVerificationsResponseDto(
    val submissions: List<AdminAgeVerificationItemDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class ReviewAgeRequestDto(
    val decision: String,
    val reason: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class ReviewAgeResponseDto(
    val submission: AdminAgeVerificationItemDto,
    val user: BackendUserDto
)

@Keep
@JsonClass(generateAdapter = true)
data class CreatePayoutRequestDto(
    val amountCoins: Int,
    val payoutMethod: String = "BANK_TRANSFER",
    // Minted for one tap. The transport can resend this POST when a connection drops after the
    // server committed; the same key makes the resend answer with the request that exists.
    val idempotencyKey: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class PayoutRequestDto(
    val id: String = "",
    val uid: String = "",
    val displayName: String = "",
    val amountCoins: Int = 0,
    val usdEquivalentCents: Long = 0L,
    val payoutMethod: String = "BANK_TRANSFER",
    // Empty when the payload carried no status. It must not default to a state that offers an
    // action: "PENDING_REVIEW" here meant a renamed or dropped key made every row look cancelable,
    // and the card then offered a cancel the server refuses with 409. Empty is unknown, and both
    // rules built on it (canCancelPayout, isAwaitingPayoutReview) answer no to unknown.
    val status: String = "",
    val reviewerNote: String? = null,
    val paymentReference: String? = null,
    val createdAtMs: Long = 0L,
    // Set from the response envelope, not from the row: this answer came from a resend of a
    // request the server already had.
    val duplicate: Boolean = false
)

@Keep
@JsonClass(generateAdapter = true)
data class ServerGiftDto(
    val giftId: String = "",
    val giftName: String = "",
    val emoji: String = "",
    val coinsCost: Int = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class EconomyConfigDto(
    val hostCommissionPercent: Int = 50,
    val agentCommissionPercent: Int = 20,
    val platformCommissionPercent: Int = 30,
    val minPlatformPercent: Int = 15,
    /**
     * Null when the server's config did not carry the value. These three used to default to
     * 250 coins per dollar, a 500 coin payout floor and a 24 hour hold, so the admin screen could
     * show numbers as the platform's settings before anything had been read.
     */
    val coinsPerUsd: Int? = null,
    val minPayoutCoins: Int? = null,
    val payoutHoldHours: Int? = null,
    val dailyFreeRewardCapCoins: Int = 30
)

@Keep
@JsonClass(generateAdapter = true)
data class UpdateEconomyConfigRequestDto(
    val hostCommissionPercent: Int? = null,
    val agentCommissionPercent: Int? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class AdminUserSummaryDto(
    val uid: String = "",
    val displayName: String = "",
    val status: String = "",
    val isHost: Boolean = false,
    val agencyName: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class BadgeLevelDto(
    val level: Int = 0,
    val nameAr: String = "",
    val nameEn: String = "",
    val minBroadcastSeconds: Long = 0,
    val minTotalViews: Long = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class BadgeLevelsResponseDto(
    val levels: List<BadgeLevelDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class BadgeStatsDto(
    val uid: String = "",
    val totalBroadcastSeconds: Long = 0,
    val totalViews: Long = 0,
    val currentLevel: Int = 0,
    val updatedAtMs: Long = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class MyBadgeStatusDto(
    val stats: BadgeStatsDto = BadgeStatsDto(),
    val currentLevel: Int = 0,
    val currentBadge: BadgeLevelDto? = null,
    val nextBadge: BadgeLevelDto? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class SignOutRevocationDto(
    val ok: Boolean = false,
    val revocationEnabled: Boolean = false,
    val revoked: Boolean = false,
    val revokedAfterMs: Long? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class BadgeUserDto(
    val uid: String = "",
    val displayName: String = "",
    val phoneNumber: String = "",
    // A number the client posted is stored with this false; only a number the token proved is true.
    // Absent means typed, never verified.
    val phoneVerified: Boolean = false,
    val emailVerified: Boolean = false,
    val totalBroadcastSeconds: Long = 0,
    val totalViews: Long = 0,
    val currentLevel: Int = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class BadgeUsersResponseDto(
    val users: List<BadgeUserDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class UpdateBadgeLevelsRequestDto(
    val levels: List<BadgeLevelDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class CreatePayoutResponseDto(
    val request: PayoutRequestDto,
    val wallet: BackendWalletDto,
    // True when the server answered a resend with the request it already had, instead of a 409.
    val duplicate: Boolean = false
)

/** The one field POST /api/payouts/cancel reads: the caller's own request id. */
data class CancelPayoutRequestDto(
    val requestId: String
)

@Keep
@JsonClass(generateAdapter = true)
data class PayoutListResponseDto(
    val payouts: List<PayoutRequestDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class ReviewPayoutRequestDto(
    val decision: String,
    val note: String? = null,
    val paymentReference: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class AgencySubAgentDto(
    val id: String = "",
    val uid: String = "",
    val name: String = "",
    val country: String = "",
    // Null when the server did not compute a figure, which happens when no host is attributed to
    // this sub-agent. A missing figure must not read as a real zero.
    val hostsCount: Int? = null,
    val monthlyRevenueCoins: Int? = null,
    val agentCommissionEarned: Int? = null,
    /** The commission rate captured for this membership when the sub-agent accepted the invite. */
    val commissionPercent: Int? = null,
    /**
     * True when this row is a uid the server minted before invites existed. Such a row has no account
     * behind it: it cannot sign in, set a payout destination or be notified, so no screen may offer to.
     */
    val legacyMinted: Boolean = false,
    /** Null when the server did not send a state. The default used to be the word "نشط" (active). */
    val status: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class AgencyDashboardResponseDto(
    val user: BackendUserDto,
    val wallet: BackendWalletDto,
    val subAgents: List<AgencySubAgentDto> = emptyList(),
    val payouts: List<PayoutRequestDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class CreateAgencyInviteRequestDto(
    // Only what delivering the invite needs. The invitee signs up in their own account and accepts
    // there; the primary never names a uid, and the server never invents one.
    val inviteePhone: String = "",
    val inviteeEmail: String = "",
    // Null means "the rate I hold", which is what the server offers when the field is absent.
    val commissionPercent: Int? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class AgencyInviteDto(
    val id: String = "",
    val agencyId: String = "",
    val inviterUid: String = "",
    val inviteePhone: String = "",
    val inviteeEmail: String = "",
    val commissionPercent: Int? = null,
    /** PENDING, ACCEPTED, DECLINED, EXPIRED or CANCELLED. Never blank from this server. */
    val state: String = "",
    val createdAtMs: Long? = null,
    val expiresAtMs: Long? = null,
    val decidedAtMs: Long? = null,
    /** The account that accepted, when one has. Null until then. */
    val acceptedUid: String? = null,
    /** Only on the invitee's own list: who is asking, so they can tell an agency they know. */
    val invitingAgencyName: String = "",
    val inviterName: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class AgencyInviteListDto(
    val invites: List<AgencyInviteDto> = emptyList(),
    val pendingCount: Int = 0
)

@Keep
@JsonClass(generateAdapter = true)
data class CreateAgencyInviteResponseDto(
    val invite: AgencyInviteDto,
    val openInvitesCount: Int = 0,
    /**
     * What the server did about telling the person the invite is for.
     *
     * Null only from a server that predates this field. The app never reads a missing answer as
     * "delivered": the notification is the one thing it cannot check for itself, and claiming it
     * happened is exactly the sentence this field exists to stop it writing.
     */
    val delivery: AgencyInviteDeliveryDto? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class AgencyInviteDeliveryDto(
    /** True only when a notification actually reached a device. */
    val delivered: Boolean = false,
    /**
     * The server's own reason code when nothing was delivered; DELIVERED when it was.
     *
     * Not called `reason`, which is what the field is on the server: `dtoNullParity.test.js` only
     * watches field names exactly one response DTO owns, and a second `reason` would take
     * ModerationReportDto's own `reason` out of that check without anyone deciding to.
     */
    val reasonCode: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class AgencyInviteEnvelopeDto(
    val invite: AgencyInviteDto
)

@Keep
@JsonClass(generateAdapter = true)
data class AcceptAgencyInviteResponseDto(
    val invite: AgencyInviteDto,
    val membership: AgencySubAgentDto
)

@Keep
@JsonClass(generateAdapter = true)
data class AdminUpdateRolesRequestDto(
    val isAgent: Boolean? = null,
    val isHost: Boolean? = null,
    val isAdmin: Boolean? = null,
    val adminRole: String? = null,
    val agentCommissionPercent: Int? = null,
    val hostCommissionPercent: Int? = null,
    val agencyName: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class AdminUpdateRolesResponseDto(
    val user: BackendUserDto
)

@Keep
@JsonClass(generateAdapter = true)
data class UpdateUserStatusRequestDto(
    val status: String,
    val reason: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class TerminatedSessionsDto(
    val waitingHoldId: String? = null,
    val endedStreamIds: List<String> = emptyList(),
    val endedCallIds: List<String> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class UpdateUserStatusResponseDto(
    val user: BackendUserDto,
    val terminatedSessions: TerminatedSessionsDto? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class HostApplicationsListResponseDto(
    val applications: List<BackendUserDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class ReviewHostApplicationRequestDto(
    val decision: String,
    val hostCommissionPercent: Int? = null,
    val reason: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class AuditLogItemDto(
    val id: Long = 0L,
    val actorUid: String = "",
    val action: String = "",
    val targetId: String? = null,
    val createdAtMs: Long = 0L
)

@Keep
@JsonClass(generateAdapter = true)
data class AuditLogsListResponseDto(
    val logs: List<AuditLogItemDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class SubmitModerationSampleRequestDto(
    val streamId: String? = null,
    val sampleType: String = "STREAM_FRAME",
    val imageBase64: String? = null,
    val imageUrl: String? = null,
    val textContent: String = "",
    val clientSignalHint: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class ModerationSampleDto(
    val id: String = "",
    val streamId: String? = null,
    val userUid: String = "",
    val sampleType: String = "STREAM_FRAME",
    val provider: String = "",
    // Empty when the payload carried no status, so a missing field is not reported as clean.
    val status: String = "",
    val riskScore: Double = 0.0,
    val labels: List<String> = emptyList(),
    val estimatedCostUsd: Double = 0.0,
    val actionTaken: String = "NONE",
    val reviewerUid: String? = null,
    val details: String = "",
    val createdAtMs: Long = 0L,
    val reviewedAtMs: Long? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class ModerationDailyUsageDto(
    val dayKey: String = "",
    val sampleCount: Int = 0,
    val estimatedCostUsd: Double = 0.0
)

@Keep
@JsonClass(generateAdapter = true)
data class SubmitModerationSampleResponseDto(
    val sample: ModerationSampleDto,
    val shouldTerminateStream: Boolean = false,
    val streamEnded: Boolean = false,
    val sampleIntervalSeconds: Int = 30,
    val dailyUsage: ModerationDailyUsageDto? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class ModerationSamplesListResponseDto(
    val samples: List<ModerationSampleDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class ReviewModerationSampleRequestDto(
    val decision: String,
    val note: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class ReviewModerationSampleResponseDto(
    val sample: ModerationSampleDto
)

@Keep
@JsonClass(generateAdapter = true)
data class EmergencyStopStreamRequestDto(
    val reason: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class EmergencyStopStreamResponseDto(
    val ok: Boolean = false,
    val streamEnded: Boolean = false,
    val action: String = "",
    val stream: LiveStreamDto? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class CreateReportRequestDto(
    val reportType: String,
    val targetUserId: String? = null,
    val streamId: String? = null,
    // Reference to the reported chat message when there is one (e.g. a paid image).
    val chatId: String? = null,
    val messageId: String? = null,
    val reason: String,
    val details: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class ModerationReportDto(
    val id: String = "",
    val reportType: String = "",
    val targetUserId: String? = null,
    val streamId: String? = null,
    val reporterUid: String = "",
    val reason: String = "",
    val details: String = "",
    val status: String = "PENDING_REVIEW",
    val actionTaken: String? = null,
    val createdAtMs: Long = 0L
)

@Keep
@JsonClass(generateAdapter = true)
data class ModerationReportsListResponseDto(
    val reports: List<ModerationReportDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class ResolveReportRequestDto(
    // No defaults: a caller that forgot to name the outcome used to resolve the report as RESOLVED
    // by omission. The compiler now asks for both.
    val status: String,
    val actionTaken: String
)

@Keep
@JsonClass(generateAdapter = true)
data class BlockUserRequestDto(
    val blockedUid: String
)

@Keep
@JsonClass(generateAdapter = true)
data class BlockedUsersResponseDto(
    val blockedUsers: List<String> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class DeleteAccountResponseDto(
    val deleted: Boolean = false,
    val uid: String = "",
    /**
     * The server's own answer to "is the Firebase Auth record gone". The server deletes it through
     * the Admin SDK and reports the result here; the client's delete is only a second attempt.
     */
    val authRecordGone: Boolean = false,
    /**
     * Whether the credential still works at Firebase. Absent from an older server, so it stays null
     * rather than defaulting to a claim about sign-in that nothing made.
     */
    val signInStillPossible: Boolean? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class JoinMatchRequestDto(
    val displayName: String,
    val country: String = "",
    /**
     * The requester's own country code, or null when the app does not know it. The default used to
     * be "SA", so a user who never set a country queued as a Saudi one and their partner was shown
     * a flag for a place nobody had said.
     */
    val countryCode: String? = null,
    val userGender: String = "ANY",
    val bio: String = "",
    val chatType: String = "VIDEO",
    val genderFilter: String = "ANY",
    val countryFilter: String = "ANY"
)

@Keep
@JsonClass(generateAdapter = true)
data class MatchPartnerDto(
    val uid: String = "",
    val name: String = "",
    /** Null when the server did not send an age. The default used to be 21, an age the app made up. */
    val age: Int? = null,
    val country: String = "",
    /** Null when the server did not send a country code. The default used to be "SA". */
    val countryCode: String? = null,
    val gender: String = "ANY",
    val bio: String = ""
)

@Keep
@JsonClass(generateAdapter = true)
data class MatchJoinPollResponseDto(
    val status: String = "WAITING", // WAITING, MATCHED, IDLE
    val queueSize: Int = 0,
    val waitSeconds: Int = 0,
    val matchId: String? = null,
    val roomName: String? = null,
    val livekitUrl: String? = null,
    val token: String? = null,
    val expiresAtMs: Long = 0L,
    val chatType: String? = null,
    /**
     * What the server charged for this match, as the ledger recorded it. Null when the server did
     * not say, which is not the same as zero: the screen then shows no price rather than the one it
     * would have worked out for itself from the price table (H146).
     */
    val costCoins: Int? = null,
    /**
     * Whether the gender filter this side paid for could be applied. The engine skips the filter
     * when the other side never declared a gender, so the pair still matches and the surcharge is
     * given back; false says that happened (H146). Null when the server did not say.
     */
    val genderFilterApplied: Boolean? = null,
    /** Coins returned because the filter above could not be applied. Null when the server did not say. */
    val filterRefundCoins: Int? = null,
    val partner: MatchPartnerDto? = null,
    val wallet: BackendWalletDto? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class LeaveMatchRequestDto(
    val matchId: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class LiveStreamDto(
    val id: String = "",
    val roomName: String = "",
    val hostUid: String = "",
    val hostName: String = "",
    val hostCountry: String = "",
    /**
     * Null when the payload did not say. The default used to be "SA", so a host whose country the
     * server never sent was shown to viewers under a Saudi flag.
     */
    val hostCountryCode: String? = null,
    /**
     * The room's public link, built by the server from its configured public address.
     *
     * Null when none is configured. The client must never assemble this itself: the app used to
     * build `https://ayer.app/live/<id>` from a domain this product does not own, so every link
     * it shared was dead.
     */
    val shareUrl: String? = null,
    val title: String = "",
    val category: String = "",
    val agencyName: String? = null,
    val isAgencyStream: Boolean = false,
    val isVip: Boolean = false,
    val viewersCount: Int = 0,
    val diamondsReceived: Int = 0,
    /**
     * Null when the payload did not say. The default used to be the literal "LIVE", so a room the
     * server said nothing about still drew a pill claiming someone was broadcasting.
     */
    val status: String? = null,
    val startedAtMs: Long = 0L,
    /**
     * True when the server did not know when the room actually started and stamped an estimate
     * once; false when the start is the room's own; null when the payload did not say.
     *
     * Nullable on purpose. The field used to be a non-null Boolean with a default, and this
     * module's Moshi honours Kotlin defaults, so a payload that stopped carrying the key would
     * have read as "a real start" - the client would have drawn a timer from a number nobody
     * measured. Absence now means "no timer", which is the fail-closed direction.
     */
    val startedAtEstimated: Boolean? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class LiveStreamsListResponseDto(
    val streams: List<LiveStreamDto> = emptyList()
)

@Keep
@JsonClass(generateAdapter = true)
data class StartStreamRequestDto(
    val title: String,
    val category: String = "تعارف وسوالف",
    val hostName: String = "",
    /** Null when the host's own profile does not carry a country; the server is not told a guess. */
    val hostCountry: String? = null,
    /** Null when the host's own profile does not carry a code. The default used to be "SA". */
    val hostCountryCode: String? = null
)

@Keep
@JsonClass(generateAdapter = true)
data class StreamSessionResponseDto(
    val stream: LiveStreamDto,
    val livekitUrl: String = "",
    val token: String = "",
    val expiresAtMs: Long = 0L,
    val role: String = "SUBSCRIBER"
)

/**
 * One host who is live right now, as `GET /api/admin/live-hosts` returns it.
 *
 * `startedAtEstimated` true means the server stamped the start time instead of measuring it, so the
 * row must not draw an elapsed timer.
 */
@Keep
@JsonClass(generateAdapter = true)
data class AdminLiveHostDto(
    val uid: String = "",
    val name: String = "",
    val country: String = "",
    val countryCode: String = "",
    // Nullable on purpose: the server sends null for streamId on routes that are not this one, and
    // the DTO null-parity test fails a non-null field whose name can arrive null. A live host always
    // carries one, so the row only becomes tappable when it is there.
    val streamId: String? = null,
    val roomName: String = "",
    val title: String = "",
    val category: String = "",
    val viewersCount: Int = 0,
    val startedAt: String = "",
    val startedAtMs: Long = 0L,
    val startedAtEstimated: Boolean = false
)

@Keep
@JsonClass(generateAdapter = true)
data class AdminLiveHostsResponseDto(
    val count: Int = 0,
    val hosts: List<AdminLiveHostDto> = emptyList()
)

/**
 * `GET /api/pricing`, read once at launch for the one field that decides whether this build may run.
 *
 * Deliberately separate from [PricingDto]: the launch read happens before there is an account or a
 * repository behind it, and it must not depend on the price table parsing, or a malformed price
 * would decide whether the version floor is enforced. Moshi ignores the fields this class does not
 * name, so both classes read the same route.
 */
@JsonClass(generateAdapter = true)
data class LaunchPricingDto(
    val minSupportedVersionCode: Int = 0
)

interface BackendPlatformApi {
    @GET("api/config/flags")
    suspend fun getFeatureFlags(): Response<FeatureFlagsDto>

    @GET("api/config/call-reliability")
    suspend fun getCallReliabilityConfig(): Response<CallReliabilityConfigDto>

    /**
     * Copy overrides for [lang]. Sending the ETag of the table already on the device turns
     * an unchanged table into a 304 with no body.
     */
    @GET("api/config/copy")
    suspend fun getAppCopy(
        @Query("lang") lang: String,
        @Header("If-None-Match") etag: String? = null
    ): Response<AppCopyResponseDto>

    /**
     * Tells the server this session is ending.
     *
     * With `AUTH_REVOKE_ON_LOGOUT` off the server answers `{ok: true, revocationEnabled: false}` and
     * writes nothing, so this call is inert until the flag is turned on; with it on, the account's
     * tokens minted before this moment stop being accepted. The answer is not read for authority
     * here - the sign-out does not wait on it.
     */
    @POST("api/auth/logout")
    suspend fun postSignOutRevocation(
        @Header("Authorization") bearerToken: String
    ): Response<SignOutRevocationDto>

    @POST("api/auth/sync")
    suspend fun syncAuth(
        @Header("Authorization") bearerToken: String,
        @Body body: AuthSyncRequestDto
    ): Response<WalletSummaryResponseDto>

    /**
     * Passing coins to another account. Agents only: the server refuses every other account with
     * AGENT_ONLY, and there is no price on this call - it is not a purchase.
     */
    @POST("api/agent/transfer")
    suspend fun transferAgentCoins(
        @Header("Authorization") bearerToken: String,
        @Header("Idempotency-Key") idempotencyKey: String,
        @Body body: AgentTransferRequestDto
    ): Response<AgentTransferResponseDto>

    /** Passing on a gift the platform gave this account. Same account rule as the coins above. */
    @POST("api/agent/gift-transfer")
    suspend fun transferAgentGift(
        @Header("Authorization") bearerToken: String,
        @Header("Idempotency-Key") idempotencyKey: String,
        @Body body: AgentGiftTransferRequestDto
    ): Response<AgentGiftTransferResponseDto>

    @GET("api/wallet/summary")
    suspend fun getWalletSummary(
        @Header("Authorization") bearerToken: String,
        @Query("limit") limit: Int = 50
    ): Response<WalletSummaryResponseDto>

    @POST("api/wallet/daily-bonus")
    suspend fun claimDailyBonus(
        @Header("Authorization") bearerToken: String,
        // Non-nullable with no default on purpose: the server's free-coin device cap is skipped
        // when this header is missing, so a call site that forgets it must not compile.
        @Header("X-Device-Id") deviceId: String
    ): Response<DailyBonusResponseDto>

    @POST("api/wallet/mission-reward")
    suspend fun claimMissionReward(
        @Header("Authorization") bearerToken: String,
        @Body body: MissionRewardRequestDto,
        // See claimDailyBonus: the cap is skipped without this header.
        @Header("X-Device-Id") deviceId: String
    ): Response<MissionRewardResponseDto>

    @POST("api/host/apply")
    suspend fun applyForHost(
        @Header("Authorization") bearerToken: String,
        @Body body: ApplyHostRequestDto
    ): Response<ApplyHostResponseDto>

    @POST("api/agency/sub-agents/{uid}/rate")
suspend fun setSubAgentCommission(
    @Header("Authorization") bearerToken: String,
    @Path("uid") uid: String,
    @Body body: SetSubAgentCommissionRequestDto
): Response<SetSubAgentCommissionResponseDto>

@GET("api/gifts")
    suspend fun getGiftCatalog(): Response<GiftCatalogResponseDto>

    @GET("api/ranks/me")
    suspend fun getMyRank(@Header("Authorization") bearerToken: String): Response<MyRankResponseDto>

    /** The creator leaderboard, plus this account's own position when it is off the page. */
    @GET("api/ranks/leaderboard")
    suspend fun getCreatorLeaderboard(
        @Header("Authorization") bearerToken: String,
        @Query("limit") limit: Int
    ): Response<CreatorLeaderboardResponseDto>

    /** The prices the server will charge, for the UI to display. Public, no auth needed. */
    @GET("api/pricing")
    suspend fun getPricing(): Response<PricingDto>

    /**
     * The same public payload, read before sign-in for `minSupportedVersionCode` alone. The floor
     * has to be known while the login screen is up, which is before any repository exists.
     */
    @GET("api/pricing")
    suspend fun getLaunchPricing(): Response<LaunchPricingDto>

    /** Profile boost: the server price and when the current one runs out. */
    @GET("api/boost/status")
    suspend fun getBoostStatus(
        @Header("Authorization") bearerToken: String
    ): Response<BoostStatusDto>

    /**
     * Buy a 24-hour profile boost. The server prices it; `amount` is only a claim it verifies,
     * so a modified client cannot buy attention for one coin.
     */
    @POST("api/wallet/spend")
    suspend fun buyProfileBoost(
        @Header("Authorization") bearerToken: String,
        @Body body: BoostPurchaseRequestDto
    ): Response<BoostPurchaseResponseDto>

    /** The public gift feed: what makes a gift visible to everyone, not only to the two people. */
    @GET("api/gifts/feed")
    suspend fun getGiftFeed(@Query("limit") limit: Int = 20): Response<GiftFeedResponseDto>

    /** A public profile: display name, rank and received gifts. No balance, no contact data. */
    @GET("api/users/{uid}/public")
    suspend fun getPublicProfile(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String
    ): Response<PublicProfileResponseDto>

    @POST("api/wallet/gift")
    suspend fun sendGift(
        @Header("Authorization") bearerToken: String,
        @Body body: SendGiftRequestDto
    ): Response<SendGiftResponseDto>

    @POST("api/paid-media/unlock")
    suspend fun unlockPaidMedia(
        @Header("Authorization") bearerToken: String,
        @Body body: UnlockPaidMediaRequestDto
    ): Response<WalletSummaryResponseDto>

    /**
     * A buyer asking for their coins back on a paid image or video. The server decides: a failed
     * delivery is refunded at once, anything else waits for a reviewer, and a refusal comes back
     * as 409 carrying the sentence the buyer should read. The client never decides eligibility.
     */
    @POST("api/paid-media/refund")
    suspend fun requestPaidMediaRefund(
        @Header("Authorization") bearerToken: String,
        @Body body: PaidMediaRefundRequestDto
    ): Response<PaidMediaRefundResponseDto>

    /**
     * The caller's own paid-media purchases, so the refund action on a message can be rebuilt after
     * the app restarts. Read only: it answers what a refund would pay, and the refund itself is
     * still the POST above with the server's own decision behind it.
     */
    @GET("api/paid-media/recovery")
    suspend fun getPaidMediaRecovery(
        @Header("Authorization") bearerToken: String
    ): Response<PaidMediaRecoveryResponseDto>

    @POST("api/billing/verify-play-subscription")
    suspend fun verifyPlaySubscription(
        @Header("Authorization") bearerToken: String,
        @Body body: VerifyPlaySubscriptionRequestDto
    ): Response<VerifyPlaySubscriptionResponseDto>

    @POST("api/billing/verify-play-purchase")
    suspend fun verifyPlayPurchase(
        @Header("Authorization") bearerToken: String,
        @Body body: VerifyPlayPurchaseRequestDto
    ): Response<VerifyPlayPurchaseResponseDto>

    @POST("api/push/chat-notify")
    suspend fun notifyChatMessage(
        @Header("Authorization") bearerToken: String,
        @Body body: ChatPushNotifyRequestDto
    ): Response<Unit>

    @POST("api/age-verification/submit")
    suspend fun submitAgeVerification(
        @Header("Authorization") bearerToken: String,
        @Body body: SubmitAgeVerificationRequestDto,
        @Header("X-Device-Id") deviceId: String? = null
    ): Response<SubmitAgeVerificationResponseDto>

    @GET("api/agency/dashboard")
    suspend fun getAgencyDashboard(
        @Header("Authorization") bearerToken: String
    ): Response<AgencyDashboardResponseDto>

    @POST("api/agency/invites")
    suspend fun createAgencyInvite(
        @Header("Authorization") bearerToken: String,
        @Body body: CreateAgencyInviteRequestDto
    ): Response<CreateAgencyInviteResponseDto>

    @GET("api/agency/invites")
    suspend fun getAgencyInvites(
        @Header("Authorization") bearerToken: String
    ): Response<AgencyInviteListDto>

    /** The offers addressed to this account's verified contact, which is the invitee's own list. */
    @GET("api/agency/invites/mine")
    suspend fun getMyAgencyInvites(
        @Header("Authorization") bearerToken: String
    ): Response<AgencyInviteListDto>

    @POST("api/agency/invites/{id}/accept")
    suspend fun acceptAgencyInvite(
        @Header("Authorization") bearerToken: String,
        @Path("id") id: String
    ): Response<AcceptAgencyInviteResponseDto>

    @POST("api/agency/invites/{id}/decline")
    suspend fun declineAgencyInvite(
        @Header("Authorization") bearerToken: String,
        @Path("id") id: String
    ): Response<AgencyInviteEnvelopeDto>

    @POST("api/agency/invites/{id}/cancel")
    suspend fun cancelAgencyInvite(
        @Header("Authorization") bearerToken: String,
        @Path("id") id: String
    ): Response<AgencyInviteEnvelopeDto>

    @POST("api/payouts/request")
    suspend fun createPayoutRequest(
        @Header("Authorization") bearerToken: String,
        @Body body: CreatePayoutRequestDto
    ): Response<CreatePayoutResponseDto>

    // The host's own way out of a request that has not been paid. It answers the same envelope as a
    // request: the cancelled row and the wallet it moved. A request that is already decided comes
    // back 409 PAYOUT_ALREADY_FINALIZED, and one that is not the caller's comes back 404 on purpose.
    @POST("api/payouts/cancel")
    suspend fun cancelPayoutRequest(
        @Header("Authorization") bearerToken: String,
        @Body body: CancelPayoutRequestDto
    ): Response<CreatePayoutResponseDto>

    @GET("api/payouts")
    suspend fun getMyPayouts(
        @Header("Authorization") bearerToken: String
    ): Response<PayoutListResponseDto>

    @POST("api/reports")
    suspend fun createReport(
        @Header("Authorization") bearerToken: String,
        @Body body: CreateReportRequestDto
    ): Response<Unit>

    @GET("api/blocks")
    suspend fun getBlocks(
        @Header("Authorization") bearerToken: String
    ): Response<BlockedUsersResponseDto>

    @POST("api/blocks")
    suspend fun blockUser(
        @Header("Authorization") bearerToken: String,
        @Body body: BlockUserRequestDto
    ): Response<BlockedUsersResponseDto>

    @DELETE("api/blocks/{blockedUid}")
    suspend fun unblockUser(
        @Header("Authorization") bearerToken: String,
        @Path("blockedUid") blockedUid: String
    ): Response<BlockedUsersResponseDto>

    @DELETE("api/account")
    suspend fun deleteAccount(
        @Header("Authorization") bearerToken: String
    ): Response<DeleteAccountResponseDto>

    // Matchmaking & LiveKit Broadcasts
    @POST("api/match/join")
    suspend fun joinMatchQueue(
        @Header("Authorization") bearerToken: String,
        @Body body: JoinMatchRequestDto
    ): Response<MatchJoinPollResponseDto>

    @GET("api/match/poll")
    suspend fun pollMatchQueue(
        @Header("Authorization") bearerToken: String
    ): Response<MatchJoinPollResponseDto>

    @POST("api/match/leave")
    suspend fun leaveMatchQueue(
        @Header("Authorization") bearerToken: String,
        @Body body: LeaveMatchRequestDto
    ): Response<Unit>

    @GET("api/streams")
    suspend fun listLiveStreams(
        @Header("Authorization") bearerToken: String,
        @Query("category") category: String? = null
    ): Response<LiveStreamsListResponseDto>

    @POST("api/streams")
    suspend fun startLiveStream(
        @Header("Authorization") bearerToken: String,
        @Body body: StartStreamRequestDto
    ): Response<StreamSessionResponseDto>

    @POST("api/streams/{id}/join")
    suspend fun joinLiveStream(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String
    ): Response<StreamSessionResponseDto>

    @POST("api/streams/{id}/leave")
    suspend fun leaveLiveStream(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String
    ): Response<Unit>

    @POST("api/streams/{id}/end")
    suspend fun endLiveStream(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String
    ): Response<Unit>

    @POST("api/moderation/samples")
    suspend fun submitModerationSample(
        @Header("Authorization") bearerToken: String,
        @Body body: SubmitModerationSampleRequestDto
    ): Response<SubmitModerationSampleResponseDto>

    @POST("api/streams/{id}/emergency-stop")
    suspend fun emergencyStopStream(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String,
        @Body body: EmergencyStopStreamRequestDto
    ): Response<EmergencyStopStreamResponseDto>

    @POST("api/streams/{id}/block")
    suspend fun setStreamViewerBlocked(
        @Header("Authorization") bearerToken: String,
        @Path("id") streamId: String,
        @Body body: StreamViewerBlockRequestDto
    ): Response<StreamViewerBlockResponseDto>

    // Admin Endpoints
    @GET("api/admin/age-verifications")
    suspend fun listAdminAgeVerifications(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String = "PENDING_REVIEW"
    ): Response<AdminAgeVerificationsResponseDto>

    @POST("api/admin/age-verifications/{uid}/review")
    suspend fun reviewAdminAgeVerification(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: ReviewAgeRequestDto
    ): Response<ReviewAgeResponseDto>


    /** Live hosts, most-watched first as the server sorts them. Behind ADMIN_LIVE_HOST_PICKER_ENABLED. */
    @GET("api/admin/live-hosts")
    suspend fun listAdminLiveHosts(
        @Header("Authorization") bearerToken: String,
        @Query("limit") limit: Int = 50
    ): Response<AdminLiveHostsResponseDto>

    @GET("api/admin/payouts")
    suspend fun listAdminPayouts(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String? = null
    ): Response<PayoutListResponseDto>

    @POST("api/admin/payouts/{requestId}/review")
    suspend fun reviewAdminPayout(
        @Header("Authorization") bearerToken: String,
        @Path("requestId") requestId: String,
        @Body body: ReviewPayoutRequestDto
    ): Response<CreatePayoutResponseDto>

    @POST("api/admin/users/{uid}/roles")
    suspend fun updateUserRolesAdmin(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: AdminUpdateRolesRequestDto
    ): Response<AdminUpdateRolesResponseDto>

    @POST("api/admin/users/{uid}/status")
    suspend fun updateUserStatusAdmin(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: UpdateUserStatusRequestDto
    ): Response<UpdateUserStatusResponseDto>

    @GET("api/admin/host-applications")
    suspend fun listAdminHostApplications(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String = "PENDING"
    ): Response<HostApplicationsListResponseDto>

    @POST("api/admin/host-applications/{uid}/review")
    suspend fun reviewAdminHostApplication(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: ReviewHostApplicationRequestDto
    ): Response<ApplyHostResponseDto>

    @GET("api/admin/audit-logs")
    suspend fun listAdminAuditLogs(
        @Header("Authorization") bearerToken: String,
        @Query("limit") limit: Int = 100
    ): Response<AuditLogsListResponseDto>

    /**
     * H48: who an account is, before an operator suspends or bans it. USER_STATUS only on the
     * server; 404 means there is no such account.
     */
    @GET("api/admin/users/{uid}")
    suspend fun getAdminUser(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String
    ): Response<AdminUserSummaryDto>

    @GET("api/admin/economy/config")
    suspend fun getEconomyConfigAdmin(
        @Header("Authorization") bearerToken: String
    ): Response<EconomyConfigDto>

    @PUT("api/admin/economy/config")
    suspend fun updateEconomyConfigAdmin(
        @Header("Authorization") bearerToken: String,
        @Body body: UpdateEconomyConfigRequestDto
    ): Response<EconomyConfigDto>

    @GET("api/admin/reports")
    suspend fun listAdminReports(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String = "PENDING_REVIEW"
    ): Response<ModerationReportsListResponseDto>

    @POST("api/admin/reports/{reportId}/resolve")
    suspend fun resolveAdminReport(
        @Header("Authorization") bearerToken: String,
        @Path("reportId") reportId: String,
        @Body body: ResolveReportRequestDto
    ): Response<Unit>

    @GET("api/badges/config")
    suspend fun getBadgeConfig(
        @Header("Authorization") bearerToken: String
    ): Response<BadgeLevelsResponseDto>

    @GET("api/badges/me")
    suspend fun getMyBadgeStatus(
        @Header("Authorization") bearerToken: String
    ): Response<MyBadgeStatusDto>

    @GET("api/admin/badges/levels")
    suspend fun getBadgeLevelsAdmin(
        @Header("Authorization") bearerToken: String
    ): Response<BadgeLevelsResponseDto>

    @PUT("api/admin/badges/levels")
    suspend fun updateBadgeLevelsAdmin(
        @Header("Authorization") bearerToken: String,
        @Body body: UpdateBadgeLevelsRequestDto
    ): Response<BadgeLevelsResponseDto>

    @GET("api/admin/gifts")
    suspend fun getGiftCatalogAdmin(
        @Header("Authorization") bearerToken: String
    ): Response<AdminGiftCatalogDto>

    @PUT("api/admin/gifts")
    suspend fun updateGiftCatalogAdmin(
        @Header("Authorization") bearerToken: String,
        @Body body: AdminGiftCatalogDto
    ): Response<AdminGiftCatalogDto>

    @GET("api/admin/badges/users")
    suspend fun listAdminBadgeUsers(
        @Header("Authorization") bearerToken: String,
        @Query("phoneOnly") phoneOnly: Boolean = true
    ): Response<BadgeUsersResponseDto>

    @GET("api/admin/moderation/samples")
    suspend fun listAdminModerationSamples(
        @Header("Authorization") bearerToken: String,
        @Query("status") status: String = "QUEUE"
    ): Response<ModerationSamplesListResponseDto>

    @POST("api/admin/moderation/samples/{sampleId}/review")
    suspend fun reviewAdminModerationSample(
        @Header("Authorization") bearerToken: String,
        @Path("sampleId") sampleId: String,
        @Body body: ReviewModerationSampleRequestDto
    ): Response<ReviewModerationSampleResponseDto>

    companion object {
        /**
         * The minimum version code the server publishes, or null when it publishes none or the call
         * cannot be made. Null means no gate: the client never invents a floor, and a failed fetch
         * must not lock a user out of a build that may be perfectly current.
         */
        suspend fun publishedMinSupportedVersionCodeAtLaunch(): Int? {
            val url = com.example.BuildConfig.CALL_BACKEND_URL.trim()
            val isAllowedScheme = url.startsWith("https://") ||
                (com.example.BuildConfig.DEBUG && url.startsWith("http://"))
            if (!isAllowedScheme) return null
            val api = runCatching { create(url) }.getOrNull() ?: return null
            val res = runCatching { api.getLaunchPricing() }.getOrNull() ?: return null
            if (!res.isSuccessful) return null
            return res.body()?.minSupportedVersionCode?.takeIf { it > 0 }
        }

        fun create(baseUrl: String): BackendPlatformApi {
            val normalized = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
            val client = clientFor()

            return Retrofit.Builder()
                .baseUrl(normalized)
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create())
                .build()
                .create(BackendPlatformApi::class.java)
        }

        /**
         * The one client every platform call goes through, built in one place so its settings can be
         * asserted instead of inherited. Same shape as the other four backend clients
         * (`FriendsApi.clientFor`, `CallBackApi.clientFor`, the two stream clients): the attestation
         * interceptor is a parameter so a unit test can drive this exact chain without a Play
         * Integrity verdict.
         */
        internal fun clientFor(
            appCheck: Interceptor = com.example.util.AppCheckInterceptor()
        ): OkHttpClient {
            val logger = HttpLoggingInterceptor().apply {
                // Request URLs carry stream ids, chat ids and admin paths; keep them
                // out of release logcat entirely and log only in debug builds.
                level = if (com.example.BuildConfig.DEBUG) {
                    HttpLoggingInterceptor.Level.BASIC
                } else {
                    HttpLoggingInterceptor.Level.NONE
                }
                redactHeader("Authorization")
            }
            return OkHttpClient.Builder()
                .connectTimeout(12, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .addInterceptor(appCheck)
                .addInterceptor(logger)
                // One line, the same one the other four backend clients carry: a refusal on any of
                // them reaches the same guard.
                .noticeRevokedSessions()
                // Never resend a request on its own. OkHttp's default is true, which re-sends a POST
                // whose connection dropped, so this line is what keeps the client from creating a
                // second attempt at all - defence in depth on every route this client carries,
                // whether or not that route has an idempotency key (H178). It is a premise, so
                // BackendPlatformApiClientTest fails if it is removed or flipped to true, and that
                // test asserts the built client rather than the text of this comment.
                .retryOnConnectionFailure(false)
                .build()
        }

        fun extractErrorInfo(response: Response<*>, fallback: String): Pair<String, String> {
            return try {
                val raw = response.errorBody()?.string().orEmpty()
                if (raw.isBlank()) return "" to fallback
                val json = JSONObject(raw)
                val code = json.optString("error").orEmpty()
                val msg = json.optString("message").takeIf { it.isNotBlank() } ?: fallback
                code to msg
            } catch (_: Throwable) {
                "" to fallback
            }
        }

        fun extractErrorMessage(response: Response<*>, fallback: String): String {
            return extractErrorInfo(response, fallback).second
        }

        /**
         * The same lookup with a lazy fallback, so a caller can resolve the fallback text from
         * resources only when the server did not send a message of its own.
         */
        fun extractErrorInfo(response: Response<*>, fallback: () -> String): Pair<String, String> {
            return try {
                val raw = response.errorBody()?.string().orEmpty()
                if (raw.isBlank()) return "" to fallback()
                val json = JSONObject(raw)
                val code = json.optString("error").orEmpty()
                val msg = json.optString("message").takeIf { it.isNotBlank() } ?: fallback()
                code to msg
            } catch (_: Throwable) {
                "" to fallback()
            }
        }

        fun extractErrorMessage(response: Response<*>, fallback: () -> String): String {
            return extractErrorInfo(response, fallback).second
        }
    }
    /**
     * Asks the server to score a paid image the seller has just uploaded.
     *
     * `200 {cleared: true}` means the image can be sold; `403` with `error` and `message` means it was
     * refused and the object deleted, and `message` is the sentence to show the seller; `503
     * FEATURE_DISABLED` means the server has chat media moderation off, which is not a refusal. The
     * client only calls this when the flag it read from `/api/config/flags` says it is on, so a `503`
     * here means the flag moved under it.
     */
    @POST("api/chat/media-verify")
    suspend fun postChatMediaVerify(
        @Header("Authorization") bearerToken: String,
        @Body body: ChatMediaVerifyRequestDto
    ): Response<ChatMediaVerifyResponseDto>
    // Per-admin permission grants. Every method carries the bearer like the rest of the interface -
    // without it these arrived unauthenticated and the server answered 401 - and returns the whole
    // Response so a refusal's own message can be read instead of a status line.
    @GET("api/admin/permissions/catalog")
    suspend fun getAdminPermissionCatalog(
        @Header("Authorization") bearerToken: String
    ): Response<AdminPermissionCatalogDto>

    @GET("api/admin/users/{uid}/permissions")
    suspend fun getAdminUserPermissions(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String
    ): Response<AdminUserPermissionsDto>

    @POST("api/admin/users/{uid}/permissions")
    suspend fun setAdminUserPermissions(
        @Header("Authorization") bearerToken: String,
        @Path("uid") uid: String,
        @Body body: AdminPermissionsUpdateDto
    ): Response<AdminUserPermissionsDto>

}

/**
 * Which paid object to score: the chat and the message the seller just sent. The server reads the
 * object's path from the protected document rather than from this body, so a caller cannot point it
 * at someone else's file.
 */
@Keep
@JsonClass(generateAdapter = true)
data class ChatMediaVerifyRequestDto(
    val chatId: String,
    val messageId: String
)

/**
 * The verdict. `cleared` is the only success; a refusal carries the code and the Arabic sentence the
 * seller is shown, and a flag-off server answers `503` with `error: FEATURE_DISABLED`.
 */
@Keep
@JsonClass(generateAdapter = true)
data class ChatMediaVerifyResponseDto(
    val cleared: Boolean = false,
    val verdict: String? = null,
    val error: String? = null,
    val message: String? = null
)

// One permission the platform has, the group the panel shows it under, and whether granting it moves
// money - the server decides all three, so the screen never keeps its own copy of the list.
data class AdminPermissionDto(
    val name: String = "",
    val group: String = "PLATFORM",
    val money: Boolean = false
)

data class AdminPermissionCatalogDto(
    val permissions: List<AdminPermissionDto> = emptyList(),
    val roles: Map<String, List<String>> = emptyMap(),
    val superAdminExcluded: List<String> = emptyList()
)

data class AdminImplicitExclusionDto(val excludes: List<String> = emptyList())

data class AdminUserPermissionsDto(
    val uid: String = "",
    val adminRole: String = "NONE",
    // Null means "never granted individually": the role's preset is what applies, and the panel says
    // "from the role" rather than showing an empty list.
    val explicit: List<String>? = null,
    val resolved: List<String> = emptyList(),
    val preset: List<String> = emptyList(),
    val implicit: AdminImplicitExclusionDto? = null,
    val added: List<String> = emptyList(),
    val removed: List<String> = emptyList(),
    val previous: List<String>? = null
)

data class AdminPermissionsUpdateDto(
    val permissions: List<String> = emptyList(),
    // The route reads this for the two-person payout rule; without it every money change from the
    // panel is a 409 with no way to name an approver.
    val approvedBy: String? = null
)
