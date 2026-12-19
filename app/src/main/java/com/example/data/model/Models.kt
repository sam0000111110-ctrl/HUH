package com.example.data.model

import androidx.annotation.Keep
import androidx.annotation.StringRes
import androidx.room.Entity
import androidx.room.PrimaryKey
import com.google.firebase.Timestamp
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.PropertyName
import com.google.firebase.firestore.ServerTimestamp

/**
 * The status a profile has before anything has said otherwise.
 *
 * Absence of a status is not a status. A Firestore document that does not carry the field and a
 * server answer that leaves it out both mean "no news", so the local row keeps what it last knew,
 * and a row that never knew anything starts here. The create rule in `firestore.rules` allows a
 * document with no status at all (`!('status' in data) || data.status == 'ACTIVE'`), which is why
 * the app, not the document, supplies this value.
 */
const val DEFAULT_ACCOUNT_STATUS = "ACTIVE"

@Entity(tableName = "users")
data class UserProfile(
    @PrimaryKey val id: Long = 1L,
    val uid: String = "",
    val name: String = "",
    val age: Int = 0,
    val country: String = "",
    val countryCode: String = "",
    val gender: String = "",
    val pointsBalance: Int = 0,
    val totalAccumulatedPoints: Int = 0,
    val totalPointsSpent: Int = 0,
    val lastDailyClaimTime: Long = 0L,
    val ageVerified: Boolean = false,
    val ageVerificationStatus: String = "UNVERIFIED", // UNVERIFIED, PENDING_REVIEW, APPROVED, REJECTED
    val dob: String? = null,
    val acceptedTermsAt: Long? = null,
    val acceptedPrivacyAt: Long? = null,
    val isHost: Boolean = false,
    val hostStatus: String = "NONE", // NONE, PENDING, APPROVED
    val isAgent: Boolean = false,
    val isAdmin: Boolean = false,
    val adminRole: String = "NONE", // NONE, SUPER_ADMIN, FINANCE_ADMIN, MODERATION_ADMIN, AGENCY_MANAGER
    val status: String = DEFAULT_ACCOUNT_STATUS, // ACTIVE, SUSPENDED, BANNED
    val statusReason: String? = null,
    val underageLocked: Boolean = false,
    /**
     * Why the age lock is on, as the server states it: `UNDERAGE_SUBMISSION` for a birth date under
     * 18, which is the one reason a corrected date clears: the
     * UNDERAGE_LOCK_CLEARED_BY_CORRECTION branch of the submission transaction in
     * backend/src/ledgerStore.js, which is named rather than numbered because those lines move. Null
     * when the server has not said, and the gate screen keeps the wall rather than offering a form
     * the server would refuse.
     *
     * Stored, not carried: the gate screen reads this profile from the database, so a reason that
     * only exists in the object the repository built never reaches the screen. The column arrives
     * with MIGRATION_12_13.
     */
    val underageLockedReason: String? = null,
    val agentCommissionPercent: Int = 20,
    val subAgentsEarningsCoins: Int = 0,
    val subAgentsCount: Int = 0,
    val referralCode: String = "",
    val agencyName: String = "",
    val agencyId: String = "",
    val agencyRole: String = "",
    val agencyJoinedDate: String = "",
    val agencyManagerName: String = "",
    val agencyActiveHostsCount: Int = 0,
    val agencyMonthlyTargetProgress: Int = 0,
    val hostCommissionPercent: Int = 50,
    val hostEarningsCoins: Int = 0,
    val totalMatchesCount: Int = 0,
    val agencyLevel: String = "Lv.1 🌟",
    val bio: String = "",
    val phoneNumber: String = "",
    val email: String = "",
    val avatarResId: Int = com.example.R.drawable.img_user_avatar,
    val avatarCustomUri: String? = null,
    val profileVisibility: String = "PUBLIC",
    val directMessagePermission: String = "EVERYONE"
)

/**
 * The role this profile actually holds, and the only place the app should read it from.
 *
 * Only a role this build recognises grants anything. An unrecognised one grants nothing - a role
 * newer than the app must not be read as the most powerful one it knows - and a blank one grants
 * nothing either: `isAdmin` is a boolean, not a role, and treating it as SUPER_ADMIN is the
 * fail-open this property exists to remove. An admin account carries an explicit role.
 */
val UserProfile.effectiveAdminRole: String
    get() {
        val norm = adminRole.trim().uppercase()
        return if (norm in AdminRoleScopes.ASSIGNABLE_ROLES) norm else AdminRoleScopes.NONE
    }

val UserProfile.hasAnyAdminPrivilege: Boolean
    get() = effectiveAdminRole != AdminRoleScopes.NONE

/**
 * Whether this account is stopped. One definition, in [com.example.util.isBlockedAccountStatus]:
 * this used to carry its own copy of the three statuses, and the gate carried a third.
 */
val UserProfile.isAccountBlocked: Boolean
    get() = underageLocked || com.example.util.isBlockedAccountStatus(status)

object AdminRoleScopes {
    const val NONE = "NONE"
    const val SUPER_ADMIN = "SUPER_ADMIN"
    const val FINANCE_ADMIN = "FINANCE_ADMIN"
    const val MODERATION_ADMIN = "MODERATION_ADMIN"
    const val AGENCY_MANAGER = "AGENCY_MANAGER"

    val ASSIGNABLE_ROLES = setOf(
        SUPER_ADMIN,
        FINANCE_ADMIN,
        MODERATION_ADMIN,
        AGENCY_MANAGER
    )

    fun canReviewAge(role: String): Boolean = role in setOf(SUPER_ADMIN, MODERATION_ADMIN)
    fun canModerateReports(role: String): Boolean = role in setOf(SUPER_ADMIN, MODERATION_ADMIN)
    fun canManageUserStatus(role: String): Boolean = role in setOf(SUPER_ADMIN, MODERATION_ADMIN)
    fun canReviewModerationSamples(role: String): Boolean = role in setOf(SUPER_ADMIN, MODERATION_ADMIN)
    fun canReviewPayouts(role: String): Boolean = role in setOf(SUPER_ADMIN, FINANCE_ADMIN)
    fun canReadEconomyConfig(role: String): Boolean = role in setOf(SUPER_ADMIN, FINANCE_ADMIN)
    fun canWriteEconomyConfig(role: String): Boolean = role == SUPER_ADMIN
    fun canManageHostApplications(role: String): Boolean = role in setOf(SUPER_ADMIN, AGENCY_MANAGER)
    fun canWriteAgencyRoles(role: String): Boolean = role in setOf(SUPER_ADMIN, AGENCY_MANAGER)
    fun canAssignAdminRoles(role: String): Boolean = role == SUPER_ADMIN
    fun canManageCalls(role: String): Boolean = role in setOf(SUPER_ADMIN, FINANCE_ADMIN)
    fun canReadAuditLogs(role: String): Boolean = role in ASSIGNABLE_ROLES
    fun canReadBadges(role: String): Boolean = role == SUPER_ADMIN
    fun canWriteBadges(role: String): Boolean = role == SUPER_ADMIN

    fun displayNameArabic(role: String): String = when (role.trim().uppercase()) {
        SUPER_ADMIN -> "مدير عام (Super Admin)"
        FINANCE_ADMIN -> "مراقب مالي (Finance Admin)"
        MODERATION_ADMIN -> "مشرف سلامة (Moderation Admin)"
        AGENCY_MANAGER -> "مدير وكالات (Agency Manager)"
        else -> "مستخدم"
    }
}

val UserProfile.currentAgencyLevel: String
    get() = if (agencyLevel.isNotBlank()) agencyLevel else if (isAgent) "Lv.4 الماسي 💎" else "Lv.1 🌟"

data class UserEngagementState(
    val dailyStreakDays: Int = 0,
    val todayStreamMinutes: Int = 0,
    val targetStreamMinutes: Int = 30,
    val todayMatchesCount: Int = 0,
    val targetMatchesCount: Int = 5,
    val todayGiftsSent: Int = 0,
    val targetGiftsSent: Int = 3,
    val todayEngagementPoints: Int = 0,
    val dailyMilestoneClaimed: Boolean = false
)

data class FirestoreRandomChatMessage(
    val id: String = "",
    val matchId: String = "",
    val senderId: String = "",
    val senderName: String = "",
    val text: String = "",
    val translatedText: String? = null,
    val timestamp: Long = System.currentTimeMillis(),
    val status: String = "SENT"
)


@Entity(tableName = "transactions")
data class PointTransaction(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val type: String, // DAILY_FREE, PURCHASE, MATCH_SPEND, GIFT_SENT, CALL_SPEND, AGENT_COMMISSION
    val amount: Int,
    val description: String,
    val timestamp: Long = System.currentTimeMillis()
)

data class SubAgentItem(
    val id: String,
    val name: String,
    val country: String,
    // Null means the server did not compute a figure, not that the figure is zero.
    val hostsCount: Int? = null,
    val monthlyRevenueCoins: Int? = null,
    val agentCommissionEarned: Int? = null,
    /** The rate captured for this membership at recruit time, when the server sent it. */
    val commissionPercent: Int? = null,
    val status: String = "نشط"
)

data class LiveStreamRoom(
    val id: String,
    val title: String,
    val hostName: String,
    val hostCountry: String = "العالم 🌐",
    val hostCountryCode: String = "🌍",
    val viewersCount: Int = 1200,
    val category: String = "موسيقى وتواصل",
    val entryCost: Int = 0,
    val isVip: Boolean = false,
    val hostBio: String = "",
    val diamondsReceived: Int = 1240,
    val imageResId: Int? = null,
    val agencyName: String? = null,
    val isAgencyStream: Boolean = true,
    val previewClipSeconds: Int = 4,
    val previewClipTitle: String = "مقطع متحرك (4 ثوانٍ)",
    // No default label: a badge that asserts the room was reviewed is a trust claim the
    // client cannot make. The server sends it for rooms it actually verified, and the
    // card renders nothing when it is absent.
    val previewBadge: String = "",
    // Null when the server did not say when the stream started. The default used to be "now minus
    // twelve minutes", so a room with no start time still showed a timer that began twelve minutes
    // ago - a duration the app invented and displayed as the broadcast's age.
    val startedAt: Long? = null,
    /**
     * The room's public link as the server built it, or null when it configured none. Null means
     * no share action: the app does not know the operator's domain and must not invent one.
     */
    val shareUrl: String? = null,
    val hostUid: String = "",
    val roomName: String = "",
    /**
     * The room's liveness as the server reported it. Null when the payload did not say, and then
     * the card draws no LIVE pill at all: an absent liveness must not look like a statement about
     * liveness, and a pill is a claim that someone is broadcasting right now.
     */
    val status: String? = null
)

/**
 * A viewer in a live room (H81).
 *
 * The uid is the identity a block is keyed on; the name is only what the host reads on screen.
 * Blocking used to be keyed on the name, which meant a viewer who copied someone else's display
 * name got that other person blocked, and a viewer who never commented could not be blocked at all.
 */
data class StreamViewer(
    val uid: String,
    val name: String
)

/**
 * A per-send identifier for a gift animation (H98).
 *
 * The overlay keys the sound and the confetti on identity, so two sends of the same gift have to
 * look different to it. Pure and deterministic on its inputs so the rule can be tested: the time
 * alone can repeat inside a millisecond, and a nonce alone can collide across sessions.
 */
object GiftSendId {
    fun next(nowMs: Long, nonce: Int): String = "gift_${nowMs}_$nonce"

    fun next(): String = next(System.currentTimeMillis(), (1000..9999).random())
}

data class GiftItem(
    val id: String,
    val name: String,
    val pointsCost: Int,
    val emoji: String,
    val soundEffectDesc: String,
    // A bundled gift carries resource ids so its name and effect follow the device language.
    // A gift that came from the server catalog has none and keeps the server's own text.
    @StringRes val nameRes: Int? = null,
    @StringRes val effectRes: Int? = null,
    // Server catalog slots: the app plays `gift_<animationKey>` / `gift_<soundKey>` from
    // res/raw when the file exists, and falls back to the emoji overlay when it does not.
    val animationKey: String = "",
    val soundKey: String = "",
    val tier: String = "STANDARD",
    /** What this user is charged, as the server published it, or null when it did not say (H158). */
    val userCoinsCost: Int? = null,
    /**
     * Identifies this one send, not the gift in the catalog (H98).
     *
     * The overlay keys its sound on the sound name and its confetti on [id], and remote gifts were
     * emitted with the constant id "remote_gift". So the second of two gifts inside the same three
     * seconds was silent and got no burst: the app treated a second send as the same event. Every
     * emission now carries its own id, and the overlay keys on this instead.
     */
    val sendId: String = ""
)

data class StreamMessage(
    val id: String,
    val senderName: String,
    val originalText: String,
    val translatedText: String? = null,
    val isSystem: Boolean = false,
    val isGift: Boolean = false,
    val giftEmoji: String? = null,
    val senderId: String = "",
    /**
     * The sender's level as the server reported it on this message. Null when the payload does not
     * carry one, and then the pill shows no level badge: the level used to be the literal "Lv.7"
     * for every sender, so every viewer saw everyone else at the same invented rank.
     */
    val senderLevel: Int? = null,
    /**
     * The sender's VIP status as the server reported it on this message. Null when the payload does
     * not carry one, and then no VIP chip is drawn: absent means not VIP.
     *
     * Written only when the sender's own token claim says so, because the message rule accepts the
     * field only as that claim allows. Never written as false: a present field that is not true is
     * refused, which would fail the whole post.
     */
    val senderVip: Boolean? = null
)

data class MatchCandidate(
    val id: String,
    val name: String,
    /** Null when no age is known: nothing on screen may invent one. */
    val age: Int? = null,
    val country: String,
    val countryCode: String,
    val gender: String,
    val language: String,
    val bio: String,
    val interests: List<String>,
    val imageResId: Int? = null
)

enum class MatchChatType(
    val code: String,
    val title: String,
    val iconEmoji: String
) {
    // No price here on purpose: the server prices a match and the app shows its figure. A bundled
    // number was a second opinion that could disagree with the charge (H158).
    VIDEO("VIDEO", "فيديو", "🎥"),
    VOICE("VOICE", "صوت", "🎙️"),
    TEXT("TEXT", "كتابة", "💬");

    companion object {
        fun fromCode(code: String): MatchChatType =
            entries.find { it.code.equals(code, ignoreCase = true) } ?: VIDEO
    }
}

data class CoinPackage(
    val id: String,
    val coins: Int,
    val bonusCoins: Int,
    val priceUsd: Double,
    val isPopular: Boolean = false,
    val tag: String? = null,
    @StringRes val tagRes: Int? = null,
    val productId: String = id
)

enum class NotificationType {
    NEW_REFERRAL,        // إشعار انضمام إحالة جديدة
    COMMISSION_PAYOUT,   // إشعار وصول دفعة عمولة أرباح
    WITHDRAWAL_PAID,     // إشعار تنفيذ طلب سحب الأرباح
    SYSTEM_ALERT         // إشعار نظام عام
}

@Entity(tableName = "notifications")
data class AppNotification(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val title: String,
    val message: String,
    val type: NotificationType,
    val amountCoins: Int? = null,
    val timestamp: Long = System.currentTimeMillis(),
    val isRead: Boolean = false,
    val senderName: String? = null
)

enum class CallQualityMode {
    ADAPTIVE_SMART, // LiveKit Simulcast Adaptive Bitrate
    DATA_SAVER,     // توفير بيانات (منخفض 360p)
    HIGH_DEFINITION // أفضل جودة (عالي 1080p)
}

data class ActiveCallSession(
    val callId: String = "call_${System.currentTimeMillis()}",
    val roomName: String = "",
    val participantId: String = "partner_1",
    val participantName: String,
    /** Null when no age is known: nothing on screen may invent one. */
    val participantAge: Int? = null,
    /** Empty when no country is known: the app never invents one. */
    val participantCountry: String = "",
    val participantCountryCode: String = "AE",
    val participantAvatarRes: Int? = null,
    val isVideo: Boolean = true,
    val isOutgoing: Boolean = true,
    val callState: com.example.calls.CallLifecycleState = com.example.calls.CallLifecycleState.DIALING,
    /** Coins per started minute as the server published them, or null when it published none (H158). */
    val pointsCostPerMinute: Int? = null,
    val durationSeconds: Int = 0,
    val isMuted: Boolean = false,
    val isCameraEnabled: Boolean = true,
    val isFrontCamera: Boolean = true,
    val isSpeakerOn: Boolean = true,
    val isTranslationEnabled: Boolean = true,
    val qualityMode: CallQualityMode = CallQualityMode.ADAPTIVE_SMART,
    val isAudioPriorityWhenWeak: Boolean = true,
    val isNetworkWeak: Boolean = false,
    /** Which side the trouble is on, when causeAttribution is on and a call is actually bad. */
    val networkCauseText: String? = null,
    val isTorchOn: Boolean = false,
    val isSwitchingCamera: Boolean = false,
    val isCameraSwitchInProgress: Boolean = isSwitchingCamera,
    val reconnectAttempt: Int = 0,
    val downgradedToAudio: Boolean = false,
    val statusHint: String? = null,
    val liveSubtitles: String? = null
)

enum class FriendshipStatus {
    /**
     * No readable status came with the row. Not a friendship state, and never treated as one: an
     * accepted row is what lets someone past the FRIENDS_ONLY message gate.
     */
    UNKNOWN,
    ACCEPTED,
    PENDING_INCOMING,
    PENDING_OUTGOING,
    BLOCKED;

    companion object {
        /** Missing, blank and unrecognised all resolve to [UNKNOWN], never to ACCEPTED. */
        fun parse(raw: String?): FriendshipStatus {
            val name = raw?.trim()?.uppercase().orEmpty()
            if (name.isEmpty()) return UNKNOWN
            return FriendshipStatus.entries.firstOrNull { it.name == name } ?: UNKNOWN
        }
    }
}

data class FriendItem(
    val id: String,
    val name: String,
    val country: String,
    /** Null when the friend row carries no age: the app never invents one. */
    val age: Int? = null,
    val avatarResId: Int? = null,
    val status: FriendshipStatus = FriendshipStatus.UNKNOWN,
    val lastMessage: String = "",
    val unreadCount: Int = 0,
    val isOnline: Boolean = true
)

data class PrivateChatMessage(
    val id: String = "msg_${System.currentTimeMillis()}_${(0..999).random()}",
    val senderId: String, // "me" or friend's uid
    val text: String? = null,
    val textColorHex: String = "#FFFFFF",
    val bgColorHex: String = "#1E1B2E",
    val mediaResId: Int? = null,
    val mediaUri: String? = null,
    val mediaPriceCoins: Int = 0,
    // Storage path of the gated paid object (paid_media/...), carried in the sender-only
    // protected document so the backend can find and deliver the bytes after charging.
    val mediaStoragePath: String? = null,
    // The server's 512 px WebP thumbnail for this image, written onto the message document after
    // the upload is processed. Null on every message the image pipeline did not touch - the flag
    // off, a failed processing, an older message - and the bubble keeps the original then.
    val mediaThumbPath: String? = null,
    // Staged-reveal renditions: gated storage paths of the blurriest-to-original tiers,
    // carried in the sender-only protected document. The backend delivers one tier per
    // paid stage.
    val mediaTierPaths: List<String>? = null,
    // "video" for a paid video: the bubble shows a time-staged player instead of the
    // swipe-to-reveal image. Written by the seller; the rules forbid changing it later.
    val mediaKind: String? = null,
    // Claimed length of the full video. The server caps it; it is a client claim.
    val mediaDurationMs: Long = 0L,
    val isUnlocked: Boolean = false,
    val unlockProgress: Float = 0f, // 0.0 to 1.0 scratch progress
    // Moderation removed this paid image; the bubble shows a removal notice instead.
    val mediaRemovedByModeration: Boolean = false,
    // The server revoked this buyer's unlock after a refund. Additive only: the seller renders
    // from the same document, so mediaUri, mediaResId, isUnlocked and hasPaidMedia stay as they
    // are and this flag is what hides the media from the buyer.
    val unlockRevoked: Boolean = false,
    // How many deliveries of this paid listing have failed since the last one that arrived, read
    // from the seller-only protected document and merged onto the message by applyDeliveryFailures.
    // The seller's bubble says a buyer could not be delivered this file when it is above zero; the
    // number itself is never shown, because a count of failed deliveries is bookkeeping and the
    // sentence is what the seller needs. Zero for every message in a buyer's thread.
    val deliveryFailureCount: Int = 0,
    val isVoiceMessage: Boolean = false,
    val voiceDurationSeconds: Int = 5,
    val voiceFilePath: String? = null,
    val voiceAudioBase64: String? = null,
    val translatedText: String? = null,
    val callLogRecordId: String? = null,
    val callLogIsVideo: Boolean = false,
    val callLogStatus: String? = null, // ENDED, REJECTED, MISSED, FAILED, BLOCKED_BUDGET
    val callLogDurationSeconds: Int = 0,
    val timestamp: Long = System.currentTimeMillis()
)

data class DailyMissionItem(
    val id: String,
    val title: String,
    val description: String,
    val iconName: String, // e.g. "live", "chat", "match", "gift", "login"
    val currentProgress: Int,
    val targetProgress: Int,
    val rewardPoints: Int,
    val isClaimed: Boolean = false,
    val unit: String = "",
    // Set on the bundled missions so the copy follows the device language; a mission from the
    // server keeps its own text and leaves these null.
    @StringRes val titleRes: Int? = null,
    @StringRes val descriptionRes: Int? = null,
    @StringRes val unitRes: Int? = null
) {
    val isCompleted: Boolean get() = currentProgress >= targetProgress
    val progressFraction: Float get() = if (targetProgress > 0) (currentProgress.toFloat() / targetProgress).coerceIn(0f, 1f) else 0f
}

data class LiveStreamReport(
    val id: String = "rep_${System.currentTimeMillis()}_${(100..999).random()}",
    val streamId: String,
    val streamTitle: String,
    val hostName: String,
    val reporterId: String,
    val reporterName: String,
    val reason: String,
    val details: String = "",
    // Set when the report is about a specific chat message (e.g. a paid image), so the
    // moderator sees exactly what was reported.
    val chatId: String? = null,
    val messageId: String? = null,
    val timestamp: Long = System.currentTimeMillis(),
    val status: String = "PENDING_REVIEW"
)

data class UserProfileReport(
    val id: String = "urep_${System.currentTimeMillis()}_${(100..999).random()}",
    val targetUserId: String,
    val targetUserName: String,
    val reporterId: String,
    val reporterName: String,
    val reason: String,
    val details: String = "",
    // Set when the report is about a specific chat message (e.g. a paid image), so the
    // moderator sees exactly what was reported.
    val chatId: String? = null,
    val messageId: String? = null,
    val timestamp: Long = System.currentTimeMillis(),
    val status: String = "PENDING_REVIEW"
)

enum class ProfileVisibilityOption(val title: String, val desc: String) {
    PUBLIC("عام للجميع", "يمكن لأي شخص العثور على بروفايلك ورؤيته"),
    FRIENDS_ONLY("الأصدقاء والمتابعين فقط", "يستطيع الأصدقاء المضافون فقط تصفح بروفايلك"),
    PRIVATE_HIDDEN("خاص ومخفي", "بروفايلك مخفي تماماً من قائمة البحث والبطاقات العشوائية")
}

enum class DirectMessagePermission(val title: String, val desc: String) {
    EVERYONE("الجميع", "يمكن لأي مستخدم إرسال رسائل خاصة لك"),
    FRIENDS_ONLY("الأصدقاء فقط", "الرسائل الخاصة مسموحة للأصدقاء المضافين فقط"),
    VERIFIED_VIP_ONLY("الموثقين 18+ فقط", "يُسمح فقط للحسابات الموثقة 18+"),
    NOBODY("إيقاف الرسائل الخاصة", "لا يمكن لأي شخص إرسال رسائل خاصة");

    companion object {
        /**
         * The stored value read as one of the four, or null when it is not one. Never invents a
         * value and never throws: [valueOf] throws on anything else, and the settings collector
         * around it swallows the throw.
         */
        fun parseOrNull(raw: String?): DirectMessagePermission? {
            val name = raw?.trim()?.uppercase().orEmpty()
            if (name.isEmpty()) return null
            return entries.firstOrNull { it.name == name }
        }
    }
}

/**
 * The setting the screen shows for a stored value.
 *
 * Absent is not corruption. A field that was never written means open - a new account accepts
 * messages from everyone until its owner closes it - so the toggle shows
 * [DirectMessagePermission.EVERYONE]. A value that is present and not one of the four is
 * corruption, and `evaluateDirectMessageGate` refuses it, so the toggle shows
 * [DirectMessagePermission.NOBODY] instead of a setting that would let messages through while the
 * gate refuses every one of them.
 */
fun storedDirectMessagePermission(raw: String?): DirectMessagePermission =
    DirectMessagePermission.parseOrNull(raw)
        ?: if (raw == null) DirectMessagePermission.EVERYONE else DirectMessagePermission.NOBODY

enum class LeaderboardScope {
    GLOBAL,
    AGENCY
}

enum class LeaderboardTimeframe {
    TODAY,
    THIS_WEEK,
    ALL_TIME
}

data class CreatorLeaderboardItem(
    /** The server's position for this account. There is no client-side position. */
    val rank: Int,
    val id: String,
    val name: String,
    val country: String,
    val countryCode: String,
    /** The server's rank score for the account, the same number the tier is resolved from. */
    val pointsAccumulated: Int,
    val tier: String = "",
    val tierName: String = "",
    val isCurrentUser: Boolean = false
)

@Keep
@IgnoreExtraProperties
data class FirestoreUserDoc(
    @DocumentId val id: String = "",
    var uid: String = "",
    var displayName: String = "",
    var email: String = "",
    var photoUrl: String? = null,
    /**
     * Null when the document does not carry the field, which is how a document written before the
     * field existed reads and how a caller that says nothing about the bio leaves it. An explicit
     * blank is the document saying the person cleared it, and that lands: the merge in
     * [com.example.data.repository.AyerRepository.applyRemoteUserSnapshot] keeps the row's value
     * only when this is null. A plain `String` could not tell the two apart, so a bio cleared on
     * one device never reached another - the same defect gender below had.
     */
    var bio: String? = null,
    var country: String = "",
    var countryCode: String = "",
    /**
     * Null when the document does not carry the field, which is how a document written before the
     * field existed reads and how a caller that says nothing about gender leaves it. An explicit
     * blank is the document saying the person withdrew the declaration, and that lands: the merge
     * in [com.example.data.repository.AyerRepository.applyRemoteUserSnapshot] keeps the row's value
     * only when this is null. A plain `String` could not tell the two apart, so a clear on one
     * device never reached another.
     */
    var gender: String? = null,
    var age: Int = 0,
    var dob: String? = null,
    var acceptedTermsAt: Timestamp? = null,
    var acceptedPrivacyAt: Timestamp? = null,
    /**
     * Null when the document does not carry the field, which is how a document written before the
     * field existed reads. A missing field is not a negative: the merge in
     * [com.example.data.repository.AyerRepository.applyRemoteUserSnapshot] keeps the local value
     * when this is null, so a verified adult whose document arrives without the field is not sent
     * back to the age gate. An explicit `false` is the document saying verification is gone, and
     * that still lands.
     */
    var ageVerified: Boolean? = null,
    /**
     * Null when the document says nothing about it, so the pair is read from the flag in every
     * mapping: a document that states no `ageVerified` states no status either, and one that states
     * the flag carries the status beside it.
     */
    var ageVerificationStatus: String? = null,
    @get:PropertyName("isAdmin") @set:PropertyName("isAdmin")
    var isAdmin: Boolean? = null,
    var adminRole: String = "NONE",
    /**
     * Empty when the document does not carry the field, which is how a document written before the
     * field existed reads, and how the create payload in `FirestoreChatService.syncUserOnSignIn`
     * writes one: it sets no status at all.
     *
     * A missing field is not a value. `AyerRepository.applyRemoteUserSnapshot` keeps the local
     * status when this is blank, so a document that says nothing cannot move an account out of
     * SUSPENDED, and a blank here must never be read as "unknown, therefore blocked".
     */
    var status: String = "",
    var statusReason: String? = null,
    /**
     * Null when the document does not carry the field, which is how a document written before the
     * lock existed reads. That distinction matters at the merge: an explicit false is the server
     * saying the lock is off, and a missing field must not be read as one.
     */
    var underageLocked: Boolean? = null,
    var underageLockedReason: String? = null,
    @get:PropertyName("isAgent") @set:PropertyName("isAgent")
    var isAgent: Boolean? = null,
    @get:PropertyName("isHost") @set:PropertyName("isHost")
    var isHost: Boolean? = null,
    var hostStatus: String? = null,
    var agentCommissionPercent: Int? = null,
    var hostCommissionPercent: Int? = null,
    var pointsBalance: Int? = null,
    var totalAccumulatedPoints: Int? = null,
    var totalPointsSpent: Int? = null,
    var hostEarningsCoins: Int? = null,
    var subAgentsEarningsCoins: Int? = null,
    var subAgentsCount: Int? = null,
    var profileVisibility: String = "PUBLIC",
    var directMessagePermission: String = "EVERYONE",
    @ServerTimestamp var createdAt: Timestamp? = null,
    @ServerTimestamp var updatedAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class AgeVerificationSubmissionDoc(
    @DocumentId val id: String = "",
    var userId: String = "",
    var displayName: String = "",
    var email: String = "",
    var dob: String = "",
    var ageYears: Int = 0,
    var status: String = "PENDING_REVIEW",
    var rejectionReason: String? = null,
    var reviewedBy: String? = null,
    var acceptedTermsAt: Timestamp? = null,
    var acceptedPrivacyAt: Timestamp? = null,
    @ServerTimestamp var submittedAt: Timestamp? = null,
    @ServerTimestamp var reviewedAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class ModerationReportDoc(
    @DocumentId val id: String = "",
    var reportType: String = "USER_PROFILE",
    var targetUserId: String? = null,
    var targetUserName: String? = null,
    var streamId: String? = null,
    var streamTitle: String? = null,
    var hostName: String? = null,
    var reporterId: String = "",
    var reporterName: String = "",
    var reason: String = "",
    var details: String = "",
    var status: String = "PENDING_REVIEW",
    @ServerTimestamp var createdAt: Timestamp? = null
)


