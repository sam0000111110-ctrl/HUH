package com.example.data.repository

import android.content.Context
import android.util.Log
import com.example.BuildConfig
import com.example.R
import com.example.data.AyerError
import com.example.data.AgentTransferUnanswered
import com.example.data.agentTransferFailure
import com.example.data.InsufficientCoinsException
import com.example.data.SecurityErrorState
import com.example.data.spendFailure
import org.json.JSONObject
import com.example.data.local.NotificationDao
import com.example.data.local.CallDao
import com.example.data.local.PendingWriteDao
import com.example.data.local.TransactionDao
import com.example.data.local.UserDao
import com.example.data.model.AgeVerificationSubmissionDoc
import com.example.data.model.AppNotification
import com.example.data.model.CoinPackage
import com.example.data.model.CreatorLeaderboardItem
import com.example.data.model.DEFAULT_ACCOUNT_STATUS
import com.example.data.model.DailyMissionItem
import com.example.data.model.FirestoreRandomChatMessage
import com.example.data.model.FirestoreUserDoc
import com.example.data.model.GiftItem
import com.example.data.model.LeaderboardScope
import com.example.data.model.LeaderboardTimeframe
import com.example.data.model.LiveStreamReport
import com.example.data.model.LiveStreamRoom
import com.example.data.model.NotificationType
import com.example.data.model.PointTransaction
import com.example.data.model.SubAgentItem
import com.example.data.model.SignedInAccount
import com.example.data.model.UserEngagementState
import com.example.data.model.UserProfile
import com.example.data.model.UserProfileReport
import com.example.billing.PlayBillingManager
import com.example.data.remote.EarningsAvailabilityDto
import com.example.data.remote.toServerPricing
import com.example.data.remote.AdminAgeVerificationItemDto
import com.example.data.remote.FriendsApi
import com.example.data.remote.FriendTargetRequestDto
import com.example.data.remote.AdminLiveHostDto
import com.example.data.remote.AdminUpdateRolesRequestDto
import com.example.data.remote.AdminUserSummaryDto
import com.example.data.remote.ApplyHostRequestDto
import com.example.data.remote.SetSubAgentCommissionRequestDto
import com.example.data.remote.AuditLogItemDto
import com.example.data.remote.AuthSyncRequestDto
import com.example.data.remote.BadgeLevelDto
import com.example.data.remote.BadgeUserDto
import com.example.data.remote.MyBadgeStatusDto
import com.example.data.remote.UpdateBadgeLevelsRequestDto
import com.example.data.remote.BackendLedgerEntryDto
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BackendUserDto
import com.example.data.remote.BackendWalletDto
import com.example.calls.CallReliabilityStore
import com.example.calls.SharedPreferencesCallReliabilityCache
import com.example.calls.StreamRejoinResult
import com.example.data.remote.BlockUserRequestDto
import com.example.data.remote.CancelPayoutRequestDto
import com.example.data.remote.ChatPushNotifyRequestDto
import com.example.data.remote.CreatePayoutRequestDto
import com.example.data.remote.CreateReportRequestDto
import com.example.data.remote.EconomyConfigDto
import com.example.data.remote.EmergencyStopStreamRequestDto
import com.example.data.remote.EmergencyStopStreamResponseDto
import com.example.data.offline.OfflineWriteQueue
import com.example.data.offline.PendingWrite
import com.example.data.offline.RoomPendingWriteStore
import com.example.data.remote.FeatureFlagsDto
import com.example.data.remote.FirestoreChatService
import com.example.data.remote.JoinMatchRequestDto
import com.example.data.remote.LeaveMatchRequestDto
import com.example.data.remote.LiveStreamDto
import com.example.data.remote.MatchJoinPollResponseDto
import com.example.data.remote.MissionRewardRequestDto
import com.example.data.remote.ModerationReportDto
import com.example.data.remote.ModerationSampleDto
import com.example.data.remote.PayoutRequestDto
import com.example.data.remote.AgencyInviteDto
import com.example.data.remote.CreateAgencyInviteRequestDto
import com.example.data.remote.CreateAgencyInviteResponseDto
import com.example.data.remote.ResolveReportRequestDto
import com.example.data.remote.ReviewAgeRequestDto
import com.example.data.remote.ReviewHostApplicationRequestDto
import com.example.data.remote.ReviewModerationSampleRequestDto
import com.example.data.remote.ReviewPayoutRequestDto
import com.example.data.remote.SendGiftRequestDto
import com.example.data.remote.StreamViewerBlockRequestDto
import com.example.data.remote.PaidMediaRefundRequestDto
import com.example.data.remote.StartStreamRequestDto
import com.example.data.remote.StreamSessionResponseDto
import com.example.data.remote.SubmitAgeVerificationRequestDto
import com.example.data.remote.SubmitModerationSampleRequestDto
import com.example.data.remote.SubmitModerationSampleResponseDto
import com.example.data.remote.UnlockPaidMediaRequestDto
import com.example.data.remote.UpdateEconomyConfigRequestDto
import com.example.data.remote.UpdateUserStatusRequestDto
import com.example.data.remote.UpdateUserStatusResponseDto
import com.example.data.remote.VerifyPlayPurchaseRequestDto
import com.example.data.remote.VerifyPlaySubscriptionRequestDto
import com.example.data.remote.SubscriptionStatusDto
import com.example.util.AgePolicyUtils
import com.example.util.AppCopyFetch
import com.example.util.AppCopyOverrides
import com.example.util.AppCopyTable
import com.example.util.FirestoreClients
import com.example.util.SecurityUtils
import com.example.util.SharedPreferencesAppCopyCache
import com.example.util.trustedStreamStartMillis
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.messaging.FirebaseMessaging
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.tasks.await

/**
 * What actually happened to a moderation report the user sent.
 *
 * A report has two legs: the backend escalation that can turn a child-safety report into an
 * urgent case, and the Firestore document that the moderation queue reads. A Boolean could only
 * say "sent" or "not sent", so a report that reached the queue but not the escalation was shown
 * to the user as a failure, and the retry that followed put a second copy in the queue.
 */
enum class ReportSubmissionOutcome {
    /** The queue has the report and the backend accepted the escalation. */
    SENT_AND_ESCALATED,

    /** The queue has the report; the escalation failed twice and the gap is recorded on our side. */
    QUEUED_ESCALATION_FAILED,

    /** The queue does not have the report. The caller still offers the offline replay. */
    FAILED;

    /** True when the moderation queue received the report, whatever the escalation did. */
    val wasReceived: Boolean get() = this != FAILED
}

/** The error code written on a report whose escalation never landed. */
internal const val ESCALATION_FAILED_CODE = "ESCALATION_FAILED"

/** One escalation retry before the attempt counts as failed. */
internal suspend fun escalateWithRetry(attempt: suspend () -> Boolean): Boolean {
    repeat(2) { if (attempt()) return true }
    return false
}

/**
 * Delivers one report and says what really happened, instead of collapsing two independent legs
 * into one Boolean. Escalation goes first, as it always did; the Firestore write is the queue's
 * record and is what the user's "sent" refers to. A write that fails leaves the outcome FAILED so
 * the caller keeps its offline replay, and an escalation that fails twice leaves the report
 * received with the gap recorded rather than pushed onto the user as a failure.
 */
internal suspend fun deliverModerationReport(
    escalate: suspend () -> Boolean,
    persist: suspend () -> Boolean,
    queueForReplay: suspend () -> Unit,
    recordGap: suspend (String) -> Unit
): ReportSubmissionOutcome {
    val escalated = escalateWithRetry(escalate)
    if (!persist()) {
        queueForReplay()
        return ReportSubmissionOutcome.FAILED
    }
    if (!escalated) {
        recordGap("escalation failed twice; the report is in the queue")
        return ReportSubmissionOutcome.QUEUED_ESCALATION_FAILED
    }
    return ReportSubmissionOutcome.SENT_AND_ESCALATED
}

open class AyerRepository(
    private val context: Context,
    private val userDao: UserDao,
    private val transactionDao: TransactionDao,
    private val notificationDao: NotificationDao,
    private val pendingWriteDao: PendingWriteDao? = null,
    private val callDao: CallDao? = null,
    private val platformApi: BackendPlatformApi? = buildOptionalPlatformApi(),
    private val friendsApi: FriendsApi? = buildOptionalFriendsApi(),
    /**
     * Where the bearer token on every authenticated call comes from.
     *
     * Production reads it from the signed-in Firebase session, and that session is a process-wide
     * static: a unit test has no way to sign one in, so the token was the one input no test could
        val bearer = getBearerHeader()
     * the call is still refused before it leaves the device.
     */
    private val bearerTokenProvider: suspend () -> String? = { firebaseIdToken() },
    /**
     * The Firestore service every read and write in this class goes through.
     *
     * Built here by default, exactly as it always was, so every existing construction is unchanged.
     * It is a parameter for one reason: a unit test can hand in a subclass whose
     * [FirestoreChatService.syncUserOnSignIn] answers without a Firestore connection. Under
     * Robolectric the real call fails, so the document came back null and the branch that builds the
     * row from it never ran in any test in this repo.
     */
    private val firestoreChatService: FirestoreChatService =
        FirestoreChatService(context.applicationContext)
) {
    companion object {
        /**
         * How many ledger entries one wallet summary asks for: the most the server will send.
         *
         * The response carries a page, not the ledger, so the history screen has to treat the rows
         * it holds as a window (P6-01). Asking for the ceiling is what makes that window as wide as
         * the server allows rather than fifty rows wide.
         */
        internal const val WALLET_LEDGER_LIMIT = 200

        /**
         * The coins the next tap will actually take, from the server's own schedule.
         *
         * [stage] null is the "open everything" button: the charge is the whole price minus the
         * stages already paid. A stage is the delta up to that stage's cumulative target. Every
         * number here comes from the schedule the server published, in integer arithmetic, so the
         * label and the balance gate can never disagree with the ledger.
         */
        internal fun paidMediaNextCharge(
            totalPriceCoins: Int,
            stage: Int?,
            contract: PaidMediaStageContract?
        ): Int {
            val schedule = contract?.stagePrices
            if (schedule.isNullOrEmpty()) return totalPriceCoins.coerceAtLeast(0)
            val paidStages = contract.deliveredStage ?: 0
            val paidSoFar = if (paidStages in 1..schedule.size) schedule[paidStages - 1] else 0
            // The price the server locked for this image, not the bubble's copy of the message: a
            // seller who moved the price after this bubble drew it must not make the app quote a
            // number the ledger will not charge. stagePrices.last() is target(4), the full price.
            val lockedTotal = schedule.last()
            val unpaid = (lockedTotal - paidSoFar).coerceAtLeast(0)
            if (stage == null) return unpaid
            if (stage <= paidStages) return 0
            if (stage in 1..schedule.size) {
                // The server charges stageTarget(stage) - stageTarget(chargedStages), so the base is
                // what this buyer has already paid, not the stage before the one being bought.
                return (schedule[stage - 1] - paidSoFar).coerceAtLeast(0)
            }
            return unpaid
        }

        /**
         * The raw value the per-device cap is keyed on, before hashing.
         *
         * The platform's ANDROID_ID is per app-signing-key and per user and survives a data clear
         * or a reinstall, so a farmer cannot reset the cap by clearing the app. The stored UUID is
         * only a fallback for the platforms that hand us nothing, where a per-install id is all
         * that exists.
         */
        internal fun installDeviceIdSource(androidId: String?, storedFallback: () -> String): String =
            androidId?.takeIf { it.isNotBlank() } ?: storedFallback()

        /**
         * The body of the chat-notify request. The server needs the id of the stored message: it
         * reads the notification text from that document and refuses a request without it.
         */
        internal fun chatPushNotifyBody(
            senderUid: String,
            friendUid: String,
            messageId: String,
            text: String?
        ): com.example.data.remote.ChatPushNotifyRequestDto =
            com.example.data.remote.ChatPushNotifyRequestDto(
                recipientUid = friendUid,
                chatId = listOf(senderUid, friendUid).sorted().joinToString("_"),
                text = text,
                messageId = messageId
            )

        private fun buildOptionalPlatformApi(): BackendPlatformApi? {
            val url = BuildConfig.CALL_BACKEND_URL.trim()
            val isAllowedScheme = url.startsWith("https://") ||
                (BuildConfig.DEBUG && url.startsWith("http://"))
            return if (isAllowedScheme) BackendPlatformApi.create(url) else null
        }

        private fun buildOptionalFriendsApi(): FriendsApi? {
            val url = BuildConfig.CALL_BACKEND_URL.trim()
            val isAllowedScheme = url.startsWith("https://") ||
                (BuildConfig.DEBUG && url.startsWith("http://"))
            return if (isAllowedScheme) FriendsApi.create(url) else null
        }

        /**
         * The signed-in session's ID token, or null when there is no session.
         *
         * Read from [FirebaseAuth] on every call rather than kept: the SDK refreshes the token, and
         * a copy held anywhere else goes stale within the hour.
         */
        private suspend fun firebaseIdToken(): String? = try {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        } catch (_: Throwable) {
            null
        }
    }

    val userProfile: Flow<UserProfile?> = userDao.getUserProfile()

    /**
     * The amount the server has reserved for a payout, taken from the same wallet response that
     * sets the balance. Deliberately not a column on the profile entity: it is a display figure the
     * next refresh overwrites, and a Room migration to store that is not worth the risk. Zero means
     * nothing is reserved, which is also what the app shows before the first wallet response.
     */
    private val _reservedPayoutCoins = MutableStateFlow(0)
    val reservedPayoutCoins: StateFlow<Int> = _reservedPayoutCoins.asStateFlow()

    /**
     * How much of each balance is free to use or to withdraw, from the same wallet response as the
     * balances themselves. Not Room columns: they are figures the next wallet response overwrites,
     * the same trade [reservedPayoutCoins] makes, and a display figure does not earn a schema
     * migration. Zero is also what the app shows before the first wallet response, and the server
     * sends zero until it starts writing them.
     */
    private val _freeCoinsRemaining = MutableStateFlow(0)
    val freeCoinsRemaining: StateFlow<Int> = _freeCoinsRemaining.asStateFlow()
    private val _hostEarningsWithdrawableCoins = MutableStateFlow(0)
    val hostEarningsWithdrawableCoins: StateFlow<Int> = _hostEarningsWithdrawableCoins.asStateFlow()
    private val _subAgentsEarningsWithdrawableCoins = MutableStateFlow(0)
    val subAgentsEarningsWithdrawableCoins: StateFlow<Int> = _subAgentsEarningsWithdrawableCoins.asStateFlow()

    /**
     * The part of the earnings that cannot be withdrawn: each bucket minus the part of it the
     * server says is withdrawable, added together. Computed here rather than on the screen so the
     * figure and the balance above it come from one wallet response and cannot disagree, and
     * clamped at zero so a response that says more is withdrawable than earned shows nothing
     * rather than a negative line.
     */
    private val _nonWithdrawableEarningsCoins = MutableStateFlow(0)
    val nonWithdrawableEarningsCoins: StateFlow<Int> = _nonWithdrawableEarningsCoins.asStateFlow()
    /** The newest page of transactions. The history screen is bounded; see [transactionCount]. */
    val transactions: Flow<List<PointTransaction>> = transactionDao.getRecentTransactions()

    /** The real number of transactions held on the device, which the page above does not show. */
    val transactionCount: Flow<Int> = transactionDao.getTransactionCount()

    /** Lifetime earned and spent, computed over the whole table so the page size cannot skew them. */
    val totalEarned: Flow<Long> = transactionDao.getTotalEarned()
    val totalSpent: Flow<Long> = transactionDao.getTotalSpent()

    /**
     * True when the rows above are a page of the account's ledger rather than all of it (P6-01).
     *
     * The wallet summary sends at most [WALLET_LEDGER_LIMIT] entries, and the table is replaced with
     * exactly those on every refresh, so on a long-lived account the two aggregates above cover the
     * last page only. The screen has to say so instead of printing them as lifetime figures.
     */
    private val _historyWindowTruncated = MutableStateFlow(false)
    val historyWindowTruncated: StateFlow<Boolean> = _historyWindowTruncated.asStateFlow()

    /**
     * One page of transactions older than the given row, for the history list's "load older".
     * Failure is returned rather than swallowed: the screen has to tell "no more history" apart
     * from "that page did not load".
     */
    suspend fun transactionsBefore(beforeTimestamp: Long, beforeId: Long): Result<List<PointTransaction>> =
        runCatching { transactionDao.getTransactionsBefore(beforeTimestamp, beforeId) }
    val notifications: Flow<List<AppNotification>> = notificationDao.getAllNotifications()
    val unreadNotificationCount: Flow<Int> = notificationDao.getUnreadCount()

    private val _blockedUserIds = MutableStateFlow<Set<String>>(emptySet())
    val blockedUserIds = _blockedUserIds.asStateFlow()

    /**
     * The server's own answer to "what can be withdrawn now" - earnings out of the settlement hold.
     * Null until the server sends one; the screen must not invent it from the buckets, because the
     * hold lives only on the server.
     */
    private val _earningsAvailability = MutableStateFlow<EarningsAvailabilityDto?>(null)
    val earningsAvailability = _earningsAvailability.asStateFlow()

    private val _subAgents = MutableStateFlow<List<SubAgentItem>>(emptyList())
    val subAgents = _subAgents.asStateFlow()

    /** The offers this account has sent, which is the primary's pending-invite list. */
    private val _agencyInvites = MutableStateFlow<List<AgencyInviteDto>>(emptyList())
    val agencyInvites = _agencyInvites.asStateFlow()

    /** The offers addressed to this account's verified contact: the invitee's own list. */
    private val _myAgencyInvites = MutableStateFlow<List<AgencyInviteDto>>(emptyList())
    val myAgencyInvites = _myAgencyInvites.asStateFlow()

    private val _myPayouts = MutableStateFlow<List<PayoutRequestDto>>(emptyList())
    val myPayouts = _myPayouts.asStateFlow()

    private val _engagementState = MutableStateFlow(UserEngagementState())
    val engagementState = _engagementState.asStateFlow()

    private val _featureFlags = MutableStateFlow(FeatureFlagsDto())
    val featureFlags = _featureFlags.asStateFlow()

    /**
     * Turns the agency feature on for a test, and only for a test.
     *
     * It exists because a gate that cannot be turned on in a test is a gate nobody has seen pass:
     * everything behind `agenciesEnabled` was untested for that reason. It must never be wired to a
     * preference, a deep link or a remote flag - tests call it and nothing else does.
     */
    @androidx.annotation.VisibleForTesting
    internal fun setAgenciesEnabledForTesting(enabled: Boolean) {
        _featureFlags.value = _featureFlags.value.copy(agenciesEnabled = enabled)
    }

    /**
     * The account's VIP membership as the server reports it. Null until the first wallet
     * refresh, which is why the store treats null as "not a member" rather than guessing.
     */
    private val _subscriptionStatus = MutableStateFlow<SubscriptionStatusDto?>(null)
    val subscriptionStatus = _subscriptionStatus.asStateFlow()

    // The account's public profile link as the server built it. Null when the server configured no
    // public address, and then the profile shows no QR code and offers no link (H57).
    // The sentence for a first-sync failure the account mapping has no state for. Without it the
    // user was never told the sync failed and the app carried on with a token-built profile.
    private val pendingProfileStore = PendingProfileWriteStore(context.applicationContext)

    private val _syncNotice = MutableStateFlow<String?>(null)
    val syncNotice = _syncNotice.asStateFlow()
    fun clearSyncNotice() { _syncNotice.value = null }

    private val _profileShareUrl = MutableStateFlow<String?>(null)
    val profileShareUrl = _profileShareUrl.asStateFlow()

    /**
     * Call-reliability thresholds and flags. Every flag is off until the server turns it on,
     * so a failed or missing fetch leaves the app on today's behaviour.
     */
    val callReliability: CallReliabilityStore = CallReliabilityStore(
        SharedPreferencesCallReliabilityCache(context.applicationContext)
    ) {
        val api = platformApi
        if (api == null) {
            null
        } else {
            runCatching { api.getCallReliabilityConfig() }.getOrNull()
                ?.takeIf { it.isSuccessful }
                ?.body()
        }
    }

    suspend fun refreshCallReliability(): Boolean = callReliability.refresh()

    suspend fun refreshFeatureFlags(): FeatureFlagsDto {
        val api = platformApi ?: return _featureFlags.value
        val res = runCatching { api.getFeatureFlags() }.getOrNull()
        if (res != null && res.isSuccessful && res.body() != null) {
            _featureFlags.value = res.body()!!
        }
        return _featureFlags.value
    }

    /**
     * Copy overrides the backend can change without a release. Reads never wait on this: the
     * last table is already on disk, and a refresh that fails leaves it in place.
     */
    val appCopy: AppCopyOverrides = AppCopyOverrides(SharedPreferencesAppCopyCache(context.applicationContext)) { lang, etag ->
        val api = platformApi
        if (api == null) {
            AppCopyFetch.Failed
        } else {
            val res = runCatching { api.getAppCopy(lang, etag) }.getOrNull()
            val body = res?.body()
            when {
                res == null -> AppCopyFetch.Failed
                res.code() == 304 -> AppCopyFetch.NotModified
                res.isSuccessful && body != null -> AppCopyFetch.Updated(
                    AppCopyTable(
                        lang = body.lang.ifBlank { lang },
                        version = body.version,
                        etag = res.headers()["ETag"],
                        entries = body.entries
                    )
                )
                else -> AppCopyFetch.Failed
            }
        }
    }

    suspend fun refreshAppCopy(lang: String) {
        appCopy.refresh(lang)
    }

    internal fun setFeatureFlagsForTesting(flags: FeatureFlagsDto) {
        _featureFlags.value = flags
    }

    /** What a session holds before the server sends its own list. Sign-out returns to it. */
    private val defaultDailyMissions = listOf(
        DailyMissionItem(
            id = "mission_stream",
            title = "مشاهدة البث المباشر",
            description = "انضم إلى بث مباشر وادعمه اليوم (موثّق من الخادم)",
            iconName = "live",
            currentProgress = 0,
            targetProgress = 1,
            rewardPoints = 10,
            unit = "بث",
            titleRes = R.string.mission_stream_title,
            descriptionRes = R.string.mission_stream_desc,
            unitRes = R.string.mission_stream_unit
        ),
        DailyMissionItem(
            id = "mission_matches",
            title = "إجراء مطابقة عشوائية",
            description = "أكمل مطابقة حقيقية عبر طابور الخادم (موثّق من الخادم)",
            iconName = "match",
            currentProgress = 0,
            targetProgress = 1,
            rewardPoints = 10,
            unit = "مطابقة",
            titleRes = R.string.mission_matches_title,
            descriptionRes = R.string.mission_matches_desc,
            unitRes = R.string.mission_matches_unit
        ),
        DailyMissionItem(
            id = "mission_gifts",
            title = "إرسال هدية تشجيعية",
            description = "أرسل هدية موثقة في البث المباشر (موثّق من الخادم)",
            iconName = "gift",
            currentProgress = 0,
            targetProgress = 1,
            rewardPoints = 5,
            unit = "هدية",
            titleRes = R.string.mission_gifts_title,
            descriptionRes = R.string.mission_gifts_desc,
            unitRes = R.string.mission_gifts_unit
        )
    )

    private val _dailyMissions = MutableStateFlow(defaultDailyMissions)

    val dailyMissions = _dailyMissions.asStateFlow()

    internal fun getInstallDeviceIdHash(): String {
        // ANDROID_ID is per app-signing-key and per user, and it survives clearing app data and
        // reinstalling, so the free-coin device cap cannot be reset by a farmer who does either.
        // It changes only on a factory reset. The stored UUID is the fallback for a platform that
        // hands us nothing, where a per-install id is the best that exists.
        val androidId = try {
            android.provider.Settings.Secure.getString(
                context.applicationContext.contentResolver,
                android.provider.Settings.Secure.ANDROID_ID
            )
        } catch (_: Throwable) {
            null
        }
        val raw = installDeviceIdSource(androidId) {
            val prefs = context.applicationContext.getSharedPreferences("ayer_device_prefs", Context.MODE_PRIVATE)
            prefs.getString("install_device_uuid", null) ?: UUID.randomUUID().toString().also {
                prefs.edit().putString("install_device_uuid", it).apply()
            }
        }
        return PlayBillingManager.sha256Hex(raw)
    }

    val flaggedStreamIds = firestoreChatService.flaggedStreamIds
    val submittedReports = firestoreChatService.submittedReports

    private suspend fun getBearerHeader(): String? =
        bearerTokenProvider()?.takeIf { it.isNotBlank() }?.let { "Bearer $it" }

    private suspend fun handleSecurityErrorResponse(
        res: retrofit2.Response<*>,
        fallback: () -> String
    ): String {
        val (code, msg) = BackendPlatformApi.extractErrorInfo(res, fallback)
        SecurityErrorState.forCode(code)?.let { applySecurityChange(it, msg) }
        return msg
    }

    /**
     * Writes what the server refused on. Only the fields the refusal named are touched, so a
     * server that has not rejected an account cannot make the device say it did.
     */
    private suspend fun applySecurityChange(change: SecurityErrorState.Change, msg: String) {
        if (change.accountBlockState != null) {
            userDao.updateAccountBlockState(
                change.accountBlockState,
                msg,
                underageLocked = change.underageLocked ?: false
            )
            return
        }
        val cur = userDao.getUserProfileSync() ?: UserProfile()
        userDao.insertUser(
            cur.copy(
                ageVerified = change.ageVerified ?: cur.ageVerified,
                // The pair moves together here too: a change that turns verification off without
                // naming a status cannot leave the row saying APPROVED beside a false flag, which
                // is the pair the gate screen and the entry check then disagree about.
                ageVerificationStatus = when {
                    change.ageVerificationStatus != null -> change.ageVerificationStatus
                    change.ageVerified == false -> "UNVERIFIED"
                    else -> cur.ageVerificationStatus
                },
                underageLocked = change.underageLocked ?: cur.underageLocked,
                statusReason = msg
            )
        )
    }

    /**
     * What the wallet says about the agent program, as the server published it on the last read.
     *
     * Null means the server build predates the program, or the program is off; either way there is
     * nothing to show and nothing to offer. It is never derived on the client.
     */
    private val _agentRewards = MutableStateFlow<com.example.data.remote.AgentRewardsDto?>(null)
    val agentRewards: StateFlow<com.example.data.remote.AgentRewardsDto?> = _agentRewards.asStateFlow()

    private suspend fun applyAuthoritativeSummary(
        backendUser: BackendUserDto? = null,
        wallet: BackendWalletDto,
        ledgerEntries: List<BackendLedgerEntryDto>? = null
    ) {
        val current = userDao.getUserProfileSync() ?: UserProfile()
        val updated = current.copy(
            uid = backendUser?.uid?.ifBlank { current.uid } ?: current.uid,
            // The name is deliberately not taken from the backend. The users document is the one
            // source of truth for it: firestore.rules compares the name this client posts on a
            // stream message (and, next, on a call) to `users/{uid}.displayName`, so a row that
            // the backend overwrote would post a name the document does not hold and be refused.
            // The backend copy is written at first sync and never updated, so before this line was
            // removed every wallet refresh put that first name back into the row and undid a
            // rename.
            email = backendUser?.email?.ifBlank { current.email } ?: current.email,
            dob = backendUser?.dob ?: current.dob,
            age = backendUser?.ageYears?.takeIf { it > 0 } ?: current.age,
            ageVerified = backendUser?.ageVerified ?: current.ageVerified,
            // The pair moves together here too: an answer that says nothing about verification
            // says nothing about the status either, and a row left at `true` / "UNVERIFIED" is two
            // fields disagreeing about the same fact. This is the third mapping of that pair - the
            // document snapshot and the snapshot merge above already read it this way.
            ageVerificationStatus = if (backendUser?.ageVerified == null) {
                current.ageVerificationStatus
            } else {
                backendUser.ageVerificationStatus ?: current.ageVerificationStatus
            },
            isAdmin = backendUser?.isAdmin ?: current.isAdmin,
            adminRole = backendUser?.adminRole?.ifBlank { current.adminRole } ?: current.adminRole,
            status = backendUser?.status?.ifBlank { current.status } ?: current.status,
            statusReason = backendUser?.statusReason ?: current.statusReason,
            underageLocked = backendUser?.underageLocked ?: current.underageLocked,
            // The reason decides whether the gate offers the birth-date form or a wall, so it comes
            // from the same payload that carries the flag rather than being inferred from it.
            underageLockedReason = if (backendUser?.underageLocked == false) {
                null
            } else {
                backendUser?.underageLockedReason ?: current.underageLockedReason
            },
            isAgent = backendUser?.isAgent ?: current.isAgent,
            isHost = backendUser?.isHost ?: current.isHost,
            hostStatus = backendUser?.hostStatus?.ifBlank { current.hostStatus } ?: current.hostStatus,
            agentCommissionPercent = backendUser?.agentCommissionPercent ?: current.agentCommissionPercent,
            hostCommissionPercent = backendUser?.hostCommissionPercent ?: current.hostCommissionPercent,
            agencyId = backendUser?.agencyId?.ifBlank { current.agencyId } ?: current.agencyId,
            agencyName = backendUser?.agencyName?.ifBlank { current.agencyName } ?: current.agencyName,
            referralCode = backendUser?.referralCode?.ifBlank { current.referralCode } ?: current.referralCode,
            profileVisibility = backendUser?.profileVisibility?.ifBlank { current.profileVisibility } ?: current.profileVisibility,
            directMessagePermission = backendUser?.directMessagePermission?.ifBlank { current.directMessagePermission } ?: current.directMessagePermission,
            pointsBalance = wallet.pointsBalance,
            hostEarningsCoins = wallet.hostEarningsCoins,
            subAgentsEarningsCoins = wallet.subAgentsEarningsCoins,
            totalAccumulatedPoints = wallet.totalAccumulatedPoints,
            totalPointsSpent = wallet.totalPointsSpent,
            lastDailyClaimTime = wallet.lastDailyClaimMs
        )
        userDao.insertUser(updated)
        // Written in the same call as the balance, from the same wallet response, so the balance
        // and the reserved line can never contradict each other on screen.
        _reservedPayoutCoins.value = wallet.reservedPayoutCoins
        // Read from the same response as the balances above, so the withdrawable subset can never
        // be larger than the balance it belongs to on screen.
        _freeCoinsRemaining.value = wallet.freeCoinsRemaining
        _hostEarningsWithdrawableCoins.value = wallet.hostEarningsWithdrawableCoins
        _subAgentsEarningsWithdrawableCoins.value = wallet.subAgentsEarningsWithdrawableCoins
        _nonWithdrawableEarningsCoins.value = nonWithdrawableEarningsTotal(
            hostEarningsCoins = wallet.hostEarningsCoins,
            hostEarningsWithdrawableCoins = wallet.hostEarningsWithdrawableCoins,
            subAgentsEarningsCoins = wallet.subAgentsEarningsCoins,
            subAgentsEarningsWithdrawableCoins = wallet.subAgentsEarningsWithdrawableCoins
        )
        if (ledgerEntries != null) {
            transactionDao.clearAll()
            ledgerEntries.forEach { entry ->
                transactionDao.insertTransaction(
                    PointTransaction(
                        type = entry.type,
                        amount = entry.amount,
                        description = entry.description,
                        timestamp = if (entry.timestamp > 0L) entry.timestamp else System.currentTimeMillis()
                    )
                )
            }
        }
        // P6-01: a full page means the server has older entries it did not send, so the rows in the
        // table are a window and the two totals computed from them are that window's totals.
        _historyWindowTruncated.value = ledgerEntries != null && ledgerEntries.size >= WALLET_LEDGER_LIMIT
    }

    /**
     * Reads the signed-in account from Firestore and writes the row the rest of the app runs on.
     *
     * The FirebaseUser stops at this edge: the four fields the sync reads are taken once, into a
     * [SignedInAccount], and [syncSignedInAccount] does the work. That split is not cosmetic. A
     * FirebaseUser is an abstract class with no constructor a test can build (22 abstract members,
     * several typed by Firebase's own obfuscated internals) and there is no mocking library in this
     * module, so a signature that takes one is a signature no unit test here can call. The document
     * branch below, the one that turns the server's document into the row, was unreachable for that
     * reason; it is covered now, and the four getter calls above it are what a test still cannot run.
     */
    suspend fun syncAuthenticatedUser(firebaseUser: FirebaseUser): Result<UserProfile> =
        syncSignedInAccount(
            SignedInAccount(
                uid = firebaseUser.uid,
                displayName = firebaseUser.displayName,
                email = firebaseUser.email,
                photoUrl = firebaseUser.photoUrl?.toString()
            )
        )

    internal suspend fun syncSignedInAccount(account: SignedInAccount): Result<UserProfile> {
        val remoteResult = firestoreChatService.syncUserOnSignIn(account)
        val localExisting = userDao.getUserProfileSync()

        val remoteDoc = remoteResult.getOrNull()
        // The document's own name, and nothing else. A blank one is healed in the document first,
        // so the row and the document always hold the same value: posting a name the document does
        // not hold is what firestore.rules refuses. A document name cannot be blank through this
        // app (updateUserProfileFields falls back to مستخدم HUH and the create payload requires
        // 1..80 characters), so this only fires on a hand-edited document, and the heal is retried
        // at every sign-in until it takes.
        var documentName = remoteDoc?.displayName?.trim().orEmpty()
        if (remoteDoc != null && documentName.isBlank()) {
            val fallback = (account.displayName?.trim()?.takeIf { it.isNotBlank() }
                ?: account.email?.substringBefore('@')?.trim()?.takeIf { it.isNotBlank() }
                ?: "مستخدم HUH").take(80)
            runCatching {
                firestoreChatService.updateUserProfileFields(
                    uid = account.uid,
                    displayName = fallback,
                    bio = remoteDoc.bio,
                    country = remoteDoc.country
                )
            }
            documentName = fallback
        }
        // A profile write whose document write failed left its base on the row. Re-push only the
        // fields the document has not moved since, and drop the ones it has: the document is what every
        // other device reads, so it wins wherever the two disagree. No clock is compared - the base is
        // the document's own content at the moment of the edit, so the question is "did this field
        // move", which both sides can answer.
        val pendingBase = decodePendingProfileWrite(pendingProfileStore.read(account.uid))
        var retriedFields: PendingProfileWrite? = null
        var droppedPendingFields = false
        if (remoteDoc != null && pendingBase != null) {
            val survivors = survivingPendingFields(pendingBase, remoteDoc)
            droppedPendingFields = survivors != pendingBase
            if (survivors != null) {
                val pushed = runCatching {
                    firestoreChatService.updateUserProfileFieldsPartial(
                        uid = account.uid,
                        displayName = survivors.displayName,
                        bio = survivors.bio,
                        country = survivors.country,
                        gender = survivors.gender
                    )
                }.getOrNull()
                // Kept for the next sign-in when the retry itself failed: clearing it here would drop
                // the edit in silence, which is the defect this exists to remove.
                if (pushed?.isSuccess == true) {
                    retriedFields = survivors
                    pendingProfileStore.write(account.uid, null)
                }
            } else {
                pendingProfileStore.write(account.uid, null)
            }
        }
        val resolvedProfile = if (remoteDoc != null) {
            UserProfile(
                id = 1L,
                uid = account.uid,
                name = retriedFields?.displayName ?: documentName,
                age = remoteDoc.age,
                country = retriedFields?.country ?: remoteDoc.country,
                countryCode = remoteDoc.countryCode,
                gender = retriedFields?.gender ?: remoteDoc.gender ?: localExisting?.gender.orEmpty(),
                pointsBalance = remoteDoc.pointsBalance ?: localExisting?.pointsBalance ?: 0,
                totalAccumulatedPoints = remoteDoc.totalAccumulatedPoints ?: localExisting?.totalAccumulatedPoints ?: 0,
                totalPointsSpent = remoteDoc.totalPointsSpent ?: localExisting?.totalPointsSpent ?: 0,
                lastDailyClaimTime = localExisting?.lastDailyClaimTime ?: 0L,
                // Absence is not a denial: a document with no ageVerified leaves the row as it
                // was, and a first sync with no previous row starts unverified.
                ageVerified = remoteDoc.ageVerified ?: localExisting?.ageVerified ?: false,
                // The pair moves together: a document that says nothing about verification says
                // nothing about the status either, and a row left at `true` / "UNVERIFIED" is two
                // fields disagreeing about the same fact.
                ageVerificationStatus = if (remoteDoc.ageVerified == null) {
                    localExisting?.ageVerificationStatus ?: "UNVERIFIED"
                } else {
                    remoteDoc.ageVerificationStatus ?: localExisting?.ageVerificationStatus ?: "UNVERIFIED"
                },
                dob = remoteDoc.dob,
                acceptedTermsAt = remoteDoc.acceptedTermsAt?.toDate()?.time,
                acceptedPrivacyAt = remoteDoc.acceptedPrivacyAt?.toDate()?.time,
                isHost = remoteDoc.isHost ?: localExisting?.isHost ?: false,
                hostStatus = remoteDoc.hostStatus ?: localExisting?.hostStatus ?: "NONE",
                isAgent = remoteDoc.isAgent ?: localExisting?.isAgent ?: false,
                isAdmin = remoteDoc.isAdmin ?: localExisting?.isAdmin ?: false,
                adminRole = remoteDoc.adminRole.ifBlank { localExisting?.adminRole ?: "NONE" },
                // Absence is not a value: a document with no status leaves the row as it was,
                // and a first sync starts the row at the default the profile itself declares
                // rather than at a second copy of the string.
                status = remoteDoc.status.ifBlank {
                    localExisting?.status ?: DEFAULT_ACCOUNT_STATUS
                },
                statusReason = remoteDoc.statusReason ?: localExisting?.statusReason,
                // The document is the mirror the rules read, so an explicit false there is the
                // server saying the lock is off and has to land: with `||` a corrected user stayed
                // locked until an unrelated wallet refresh ran. A document that does not carry the
                // field is not a statement either way, so it keeps whatever this device knew.
                underageLocked = remoteDoc.underageLocked ?: (localExisting?.underageLocked == true),
                underageLockedReason = remoteDoc.underageLockedReason
                    ?: if (remoteDoc.underageLocked == false) null else localExisting?.underageLockedReason,
                agentCommissionPercent = remoteDoc.agentCommissionPercent ?: localExisting?.agentCommissionPercent ?: 20,
                subAgentsEarningsCoins = remoteDoc.subAgentsEarningsCoins ?: localExisting?.subAgentsEarningsCoins ?: 0,
                subAgentsCount = remoteDoc.subAgentsCount ?: localExisting?.subAgentsCount ?: 0,
                referralCode = localExisting?.referralCode ?: "HUH-${account.uid.take(6).uppercase()}",
                agencyName = localExisting?.agencyName ?: "",
                agencyId = localExisting?.agencyId ?: "",
                agencyRole = localExisting?.agencyRole ?: "",
                agencyJoinedDate = localExisting?.agencyJoinedDate ?: "",
                agencyManagerName = localExisting?.agencyManagerName ?: "",
                agencyActiveHostsCount = localExisting?.agencyActiveHostsCount ?: 0,
                agencyMonthlyTargetProgress = localExisting?.agencyMonthlyTargetProgress ?: 0,
                hostCommissionPercent = remoteDoc.hostCommissionPercent ?: localExisting?.hostCommissionPercent ?: 50,
                hostEarningsCoins = remoteDoc.hostEarningsCoins ?: localExisting?.hostEarningsCoins ?: 0,
                totalMatchesCount = localExisting?.totalMatchesCount ?: 0,
                agencyLevel = localExisting?.agencyLevel ?: "Lv.1 🌟",
                bio = retriedFields?.bio ?: remoteDoc.bio ?: localExisting?.bio.orEmpty(),
                phoneNumber = localExisting?.phoneNumber ?: "",
                email = remoteDoc.email.ifBlank { account.email.orEmpty() },
                avatarResId = localExisting?.avatarResId ?: com.example.R.drawable.img_user_avatar,
                avatarCustomUri = remoteDoc.photoUrl ?: localExisting?.avatarCustomUri,
                profileVisibility = remoteDoc.profileVisibility,
                directMessagePermission = remoteDoc.directMessagePermission
            )
        } else {
            (localExisting ?: UserProfile()).copy(
                id = 1L,
                uid = account.uid,
                name = localExisting?.name?.takeIf { it.isNotBlank() }
                    ?: account.displayName
                    ?: account.email?.substringBefore('@')
                    ?: "مستخدم HUH",
                email = account.email ?: localExisting?.email.orEmpty(),
                avatarCustomUri = account.photoUrl ?: localExisting?.avatarCustomUri,
                referralCode = localExisting?.referralCode?.takeIf { it.isNotBlank() }
                    ?: "HUH-${account.uid.take(6).uppercase()}"
            )
        }

        userDao.insertUser(resolvedProfile)
        // Authoritative backend PostgreSQL sync (wallet, transactions, role flags, blocks)
        val api = platformApi
        val bearer = getBearerHeader()
        if (api != null && bearer != null) {
            runCatching {
                val res = api.syncAuth(
                    bearer,
                    AuthSyncRequestDto(
                        displayName = resolvedProfile.name,
                        email = resolvedProfile.email,
                        phoneNumber = resolvedProfile.phoneNumber.trim().takeIf { it.isNotBlank() }
                    )
                )
                if (res.isSuccessful && res.body() != null) {
                    val body = res.body()!!
                    _featureFlags.value = body.featureFlags
                    _subscriptionStatus.value = body.subscription
                    _profileShareUrl.value = body.profileShareUrl?.trim()?.takeIf { it.isNotBlank() }
                    _agentRewards.value = body.agentRewards
                    applyAuthoritativeSummary(body.user, body.wallet, body.transactions)
                    // The offers addressed to this account come with the sign-in answer, so an invitee
                    // finds out on the call every account makes rather than by opening a screen they
                    // have no reason to know about yet.
                    surfaceSignInInvites(body.pendingAgencyInvites)
                } else {
                    // The error body can be read once, so the code and the sentence come from one read.
                    val (code, sentence) = BackendPlatformApi.extractErrorInfo(res) { context.getString(R.string.err_account_sync_failed) }
                    SecurityErrorState.forCode(code)?.let { applySecurityChange(it, sentence) }
                    // A code the mapping knows already changed the profile and the gate says so.
                    // Any other code used to end in silence; the user hears it instead.
                    if (SecurityErrorState.forCode(code) == null) {
                        Log.w("AyerRepository", "first sync refused: http=${res.code()} code=$code")
                        _syncNotice.value = sentence
                    }
                }
                val blocksRes = api.getBlocks(bearer)
                if (blocksRes.isSuccessful && blocksRes.body() != null) {
                    _blockedUserIds.value = blocksRes.body()!!.blockedUsers.toSet()
                }
            }.onFailure { e ->
                if (e is kotlinx.coroutines.CancellationException) throw e
                Log.w("AyerRepository", "first sync failed", e)
                _syncNotice.value = context.getString(R.string.err_account_sync_failed)
            }
        }
        runCatching {
            val fcmToken = FirebaseMessaging.getInstance().token.await()
            if (!fcmToken.isNullOrBlank()) {
                firestoreChatService.saveFcmToken(account.uid, fcmToken)
            }
        }
        if (droppedPendingFields) {
            _syncNotice.value = context.getString(R.string.vm_profile_edit_replaced)
        }
        if (remoteResult.isFailure && localExisting == null) {
            return Result.failure(remoteResult.exceptionOrNull() ?: IllegalStateException("Sync failed"))
        }
        return Result.success(userDao.getUserProfileSync() ?: resolvedProfile)
    }

    suspend fun applyRemoteUserSnapshot(doc: FirestoreUserDoc) {
        val current = userDao.getUserProfileSync() ?: UserProfile()
        if (current.uid.isNotBlank() && doc.uid.isNotBlank() && current.uid != doc.uid) return
        userDao.insertUser(
            current.copy(
                uid = doc.uid.ifBlank { current.uid },
                name = doc.displayName.ifBlank { current.name },
                email = doc.email.ifBlank { current.email },
                bio = doc.bio ?: current.bio,
                country = doc.country.ifBlank { current.country },
                countryCode = doc.countryCode.ifBlank { current.countryCode },
                // Absent keeps the row, an explicit blank is the clear landing. Reading a blank as
                // "no news" is what kept a withdrawn gender alive on every other device.
                gender = doc.gender ?: current.gender,
                age = if (doc.age > 0) doc.age else current.age,
                dob = doc.dob ?: current.dob,
                acceptedTermsAt = doc.acceptedTermsAt?.toDate()?.time ?: current.acceptedTermsAt,
                acceptedPrivacyAt = doc.acceptedPrivacyAt?.toDate()?.time ?: current.acceptedPrivacyAt,
                // Same rule as the status above: a document that says nothing about verification
                // keeps what the row already knew. An explicit false still clears it.
                ageVerified = doc.ageVerified ?: current.ageVerified,
                // Same rule for the status beside it: no news about verification keeps the pair,
                // an explicit false or true carries the status the document states.
                ageVerificationStatus = if (doc.ageVerified == null) {
                    current.ageVerificationStatus
                } else {
                    doc.ageVerificationStatus ?: current.ageVerificationStatus
                },
                isAdmin = doc.isAdmin ?: current.isAdmin,
                adminRole = doc.adminRole.ifBlank { current.adminRole },
                status = doc.status.ifBlank { current.status },
                statusReason = doc.statusReason ?: current.statusReason,
                underageLocked = doc.underageLocked ?: current.underageLocked,
                underageLockedReason = doc.underageLockedReason
                    ?: if (doc.underageLocked == false) null else current.underageLockedReason,
                isAgent = doc.isAgent ?: current.isAgent,
                isHost = doc.isHost ?: current.isHost,
                hostStatus = doc.hostStatus ?: current.hostStatus,
                agentCommissionPercent = doc.agentCommissionPercent ?: current.agentCommissionPercent,
                hostCommissionPercent = doc.hostCommissionPercent ?: current.hostCommissionPercent,
                pointsBalance = doc.pointsBalance ?: current.pointsBalance,
                totalAccumulatedPoints = doc.totalAccumulatedPoints ?: current.totalAccumulatedPoints,
                totalPointsSpent = doc.totalPointsSpent ?: current.totalPointsSpent,
                hostEarningsCoins = doc.hostEarningsCoins ?: current.hostEarningsCoins,
                subAgentsEarningsCoins = doc.subAgentsEarningsCoins ?: current.subAgentsEarningsCoins,
                subAgentsCount = doc.subAgentsCount ?: current.subAgentsCount,
                profileVisibility = doc.profileVisibility.ifBlank { current.profileVisibility },
                directMessagePermission = doc.directMessagePermission.ifBlank { current.directMessagePermission }
            )
        )
    }

    fun observeRemoteUserDoc(uid: String): Flow<FirestoreUserDoc?> =
        firestoreChatService.observeUserDoc(uid)

    fun observeAgeVerification(uid: String): Flow<AgeVerificationSubmissionDoc?> =
        firestoreChatService.observeAgeVerification(uid)

    suspend fun submitAgeVerification(
        uid: String,
        displayName: String,
        email: String,
        dobInput: String,
        acceptedTerms: Boolean,
        acceptedPrivacy: Boolean
    ): Result<AgePolicyUtils.AgeCheckResult> {
        if (!acceptedTerms || !acceptedPrivacy) {
            return Result.failure(IllegalArgumentException("يجب الموافقة على شروط الاستخدام وسياسة الخصوصية أولاً."))
        }
        val check = AgePolicyUtils.evaluateDob(dobInput)
        if (!check.isValidFormat || !check.isAdult) {
            return Result.failure(IllegalArgumentException(check.errorMessage ?: "غير مؤهل عمرياً (+18 مطلوب)."))
        }

        val now = System.currentTimeMillis()
        val api = platformApi
        val bearer = getBearerHeader()
        var resolvedVerified = false
        var resolvedStatus = "PENDING_REVIEW"

        if (api != null && bearer != null) {
            val backendRes = runCatching {
                api.submitAgeVerification(
                    bearerToken = bearer,
                    body = SubmitAgeVerificationRequestDto(
                        displayName = displayName,
                        email = email,
                        dob = check.normalizedDob,
                        ageYears = check.ageYears,
                        acceptedTermsAt = now,
                        acceptedPrivacyAt = now
                    ),
                    deviceId = getInstallDeviceIdHash()
                )
            }
            val httpRes = backendRes.getOrNull()
            if (httpRes != null) {
                if (!httpRes.isSuccessful) {
                    val errMsg = handleSecurityErrorResponse(httpRes) { context.getString(R.string.err_age_verification_failed) }
                    return Result.failure(IllegalStateException(errMsg))
                }
                val sub = httpRes.body()?.submission
                if (sub != null) {
                    resolvedStatus = sub.status.ifBlank { "PENDING_REVIEW" }
                    resolvedVerified = resolvedStatus == "APPROVED"
                }
            }
        }

        val remote = firestoreChatService.submitAgeVerification(
            uid = uid,
            displayName = displayName,
            email = email,
            dob = check.normalizedDob,
            ageYears = check.ageYears
        )
        // The Firestore write is the application of record: the backend answers what the ledger
        // holds, but a refused write means the application the moderator reviews was never filed.
        // Reporting PENDING_REVIEW because the API answered is a user told their application was
        // submitted when it was not, so a failure surfaces whatever `api` is.
        if (remote.isFailure) {
            return Result.failure(remote.exceptionOrNull() ?: IllegalStateException("تعذر إرسال طلب التحقق."))
        }

        userDao.updateAgeVerificationState(
            ageVerified = resolvedVerified,
            status = resolvedStatus,
            dob = check.normalizedDob,
            age = check.ageYears,
            acceptedTermsAt = now,
            acceptedPrivacyAt = now,
            underageLocked = false
        )
        return Result.success(check)
    }

    /**
     * Removes this device's push registration from the account that is still signed in.
     *
     * Called from the sign-out sequence before `signOut()`, because the write needs the session.
     * Failure is returned, not thrown: a user who taps sign out has to end up signed out on this
     * device even with no network.
     */
    open suspend fun clearPushRegistration(): Result<Unit> =
        try {
            firestoreChatService.clearCurrentUserFcmToken()
        } catch (cancelled: CancellationException) {
            // The bound in the sign-out sequence fired. Rethrown, so the sequence reports a
            // timeout instead of "could not remove the push registration".
            throw cancelled
        } catch (t: Throwable) {
            Result.failure(t)
        }

    /**
     * Tells the server this session is ending, so a token captured before the sign-out stops working
     * instead of living until it expires.
     *
     * Best effort by design: no signed-in session or no backend means there is nothing to tell and
     * the sign-out carries on, and a failure is returned rather than thrown so the caller can log it
     * and finish. The answer body is not read - with `AUTH_REVOKE_ON_LOGOUT` off the server writes
     * nothing and says so, and that is a success for this call.
     */
    open suspend fun notifyServerSignOut(): Result<Unit> {
        val api = platformApi ?: return Result.success(Unit)
        val bearer = getBearerHeader() ?: return Result.success(Unit)
        return try {
            val res = api.postSignOutRevocation(bearer)
            if (res.isSuccessful) {
                Result.success(Unit)
            } else {
                Result.failure(IllegalStateException("sign-out revocation answered ${res.code()}"))
            }
        } catch (cancelled: CancellationException) {
            // The bound in the sign-out sequence fired. Rethrown, so the sequence reports a timeout
            // instead of "could not tell the server".
            throw cancelled
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * Drops everything this device holds about the account that is leaving.
     *
     * It used to clear three tables. Call records, admin alerts and the offline write queue
     * survived sign-out, and five pieces of per-account state fetched into memory were never
     * reset, so the next person to sign in on the same phone inherited them.
     */
    suspend fun clearLocalSessionData() {
        // Every step is on its own: one store that will not clear used to throw out of here and
        // skip the rest, leaving the departed account's data on the device while the app reported
        // a clean sign-out.
        clearStep("stopObserving") { firestoreChatService.stopObserving() }
        clearStep("users") { userDao.clearAll() }
        clearStep("point_transactions") { transactionDao.clearAll() }
        clearStep("notifications") { notificationDao.clearAll() }
        clearStep("call_records") { callDao?.clearAllCallRecords() }
        clearStep("call_admin_alerts") { callDao?.clearAllAlerts() }
        clearStep("pending_writes") { pendingWriteDao?.clearAll() }
        // The profile write waiting to be re-pushed belongs to the account that is leaving: it holds
        // that account's name, bio and country, and sign-out clears everything else about it.
        clearStep("pending_profile_write") { pendingProfileStore.clearAll() }
        clearStep("engagement") { _engagementState.value = UserEngagementState() }
        clearStep("blocked_users") { _blockedUserIds.value = emptySet() }
        clearStep("sub_agents") { _subAgents.value = emptyList() }
        clearStep("payouts") { _myPayouts.value = emptyList() }
        clearStep("subscription") { _subscriptionStatus.value = null }
        clearStep("daily_missions") { _dailyMissions.value = defaultDailyMissions }
    }

    /** One sign-out cleanup step. Reported, never thrown: the rest of the sequence still runs. */
    private inline fun clearStep(name: String, block: () -> Unit) {
        runCatching(block).onFailure {
            Log.w("AyerRepository", "Sign-out could not clear $name", it)
        }
    }

    /**
     * Fills the per-account state a signed-in session fetches, so a sign-out test can prove the
     * sequence empties it. Mirrors what the network calls set; never used in production.
     */
    @androidx.annotation.VisibleForTesting
    internal fun seedAccountScopedStateForTesting() {
        _blockedUserIds.value = setOf("u_blocked")
        _subAgents.value = listOf(
            SubAgentItem(
                id = "agent_1",
                name = "وكيل",
                country = "SA",
                hostsCount = 2,
                monthlyRevenueCoins = 100,
                agentCommissionEarned = 10
            )
        )
        _myPayouts.value = listOf(PayoutRequestDto(id = "payout_1", uid = "u_first", amountCoins = 50))
        _subscriptionStatus.value = SubscriptionStatusDto(active = true, planId = "gold")
        _dailyMissions.value = listOf(
            DailyMissionItem(
                id = "mission_seeded",
                title = "مهمة",
                description = "وصف",
                iconName = "live",
                currentProgress = 1,
                targetProgress = 1,
                rewardPoints = 10
            )
        )
    }

    fun observeFirestoreMatchMessages(matchId: String): Flow<List<FirestoreRandomChatMessage>> {
        return firestoreChatService.observeMatchMessages(matchId)
    }

    suspend fun sendFirestoreMatchMessage(
        matchId: String,
        senderId: String,
        senderName: String,
        text: String,
        translatedText: String? = null
    ): Result<FirestoreRandomChatMessage> {
        return firestoreChatService.sendMessage(
            matchId = matchId,
            senderId = senderId,
            senderName = senderName,
            text = text,
            translatedText = translatedText
        )
    }

    fun stopFirestoreChat() {
        firestoreChatService.stopObserving()
    }

    /**
     * The offline write queue, when the app was given a database to keep it in. Off unless the
     * server turns the `offlineWriteQueue` flag on, and every caller asks the queue itself, so a
     * flag that flips off takes effect on the next write without any other change.
     */
    private val offlineQueue: OfflineWriteQueue? by lazy {
        pendingWriteDao?.let { dao ->
            OfflineWriteQueue(RoomPendingWriteStore(dao), enabled = { _featureFlags.value.offlineWriteQueue })
        }
    }

    /**
     * Sends a live-stream report and reports which leg landed. A report whose Firestore write
     * fails is kept on disk and replayed later when the offline queue is on, and the caller sees
     * [ReportSubmissionOutcome.FAILED]; a report the queue took counts as received even when the
     * backend escalation failed, with the gap logged on our side.
     */
    suspend fun submitLiveStreamReport(report: LiveStreamReport): ReportSubmissionOutcome {
        val api = platformApi
        val bearer = getBearerHeader()
        val outcome = deliverModerationReport(
            escalate = {
                if (api == null || bearer == null) {
                    false
                } else {
                    runCatching {
                        api.createReport(
                            bearer,
                            CreateReportRequestDto(
                                reportType = "LIVE_STREAM",
                                streamId = report.streamId,
                                reason = report.reason,
                                details = report.details
                            )
                        ).isSuccessful
                    }.getOrDefault(false)
                }
            },
            persist = { firestoreChatService.submitStreamModerationReport(report).isSuccess },
            queueForReplay = {
                offlineQueue?.enqueue(
                    kind = OfflineWriteQueue.KIND_STREAM_REPORT,
                    idempotencyKey = report.id,
                    payload = encodeStreamReport(report)
                )
            },
            recordGap = { why ->
                Log.w("AyerRepository", "live-stream report ${report.id} queued but not escalated: $why")
                firestoreChatService.markReportEscalationFailed(
                    reportId = report.id,
                    atMs = System.currentTimeMillis(),
                    code = ESCALATION_FAILED_CODE
                )
            }
        )
        if (outcome.wasReceived) {
            notificationDao.insertNotification(
                AppNotification(
                    title = "تم استلام البلاغ الأمني 🛡️",
                    message = "تم إرسال بلاغك عن بث ${report.hostName} لقائمة المراجعة الإدارية.",
                    type = NotificationType.SYSTEM_ALERT
                )
            )
        }
        return outcome
    }

    /**
     * Replays whatever the queue is allowed to try now, oldest first, and stops at the first
     * write that fails again so ordering is never broken. Returns how many landed.
     */
    suspend fun drainOfflineQueue(limit: Int = 20): Int {
        val queue = offlineQueue ?: return 0
        var sent = 0
        for (write in queue.due(limit)) {
            val ok = when (write.kind) {
                OfflineWriteQueue.KIND_STREAM_REPORT -> {
                    val report = decodeStreamReport(write.payload)
                    report != null && firestoreChatService.submitStreamModerationReport(report).isSuccess
                }
                else -> false
            }
            if (ok) {
                queue.recordSuccess(write)
                sent += 1
            } else {
                queue.recordFailure(write)
                break
            }
        }
        return sent
    }

    /** How many writes are waiting. Reads nothing unless the queue exists. */
    suspend fun pendingOfflineWrites(): Int = offlineQueue?.pendingCount() ?: 0

    private fun encodeStreamReport(report: LiveStreamReport): String {
        val json = JSONObject()
        json.put("id", report.id)
        json.put("streamId", report.streamId)
        json.put("streamTitle", report.streamTitle)
        json.put("hostName", report.hostName)
        json.put("reporterId", report.reporterId)
        json.put("reporterName", report.reporterName)
        json.put("reason", report.reason)
        json.put("details", report.details)
        json.put("chatId", report.chatId ?: "")
        json.put("messageId", report.messageId ?: "")
        return json.toString()
    }

    private fun decodeStreamReport(payload: String): LiveStreamReport? = try {
        val json = JSONObject(payload)
        LiveStreamReport(
            id = json.getString("id"),
            streamId = json.getString("streamId"),
            streamTitle = json.getString("streamTitle"),
            hostName = json.getString("hostName"),
            reporterId = json.getString("reporterId"),
            reporterName = json.getString("reporterName"),
            reason = json.getString("reason"),
            details = json.optString("details"),
            chatId = json.optString("chatId").ifBlank { null },
            messageId = json.optString("messageId").ifBlank { null }
        )
    } catch (_: Throwable) {
        null
    }

    suspend fun recordChatMessageEngagement() {
        val current = _engagementState.value
        _engagementState.value = current.copy(
            todayEngagementPoints = current.todayEngagementPoints + 2
        )
    }

    suspend fun recordMatchEngagement() {
        val current = _engagementState.value
        val newMatches = current.todayMatchesCount + 1
        _engagementState.value = current.copy(
            todayMatchesCount = newMatches,
            todayEngagementPoints = current.todayEngagementPoints + 5
        )
        _dailyMissions.value = _dailyMissions.value.map { mission ->
            if (mission.id == "mission_matches") {
                mission.copy(currentProgress = newMatches.coerceAtMost(mission.targetProgress))
            } else mission
        }
    }

    suspend fun recordStreamWatchEngagement(minutes: Int = 5) {
        val current = _engagementState.value
        val newMins = current.todayStreamMinutes + minutes
        _engagementState.value = current.copy(
            todayStreamMinutes = newMins,
            todayEngagementPoints = current.todayEngagementPoints + 10
        )
        _dailyMissions.value = _dailyMissions.value.map { mission ->
            if (mission.id == "mission_stream") {
                mission.copy(currentProgress = newMins.coerceAtMost(mission.targetProgress))
            } else mission
        }
    }

    suspend fun recordGiftEngagement() {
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

    suspend fun claimDailyMissionReward(missionId: String): Boolean {
        if (!_featureFlags.value.missionRewardsEnabled) return false
        val currentMissions = _dailyMissions.value
        val target = currentMissions.find { it.id == missionId } ?: return false
        if (!target.isCompleted || target.isClaimed) return false

        val api = platformApi ?: return false
        val bearer = getBearerHeader() ?: return false
        val res = runCatching {
            api.claimMissionReward(bearer, MissionRewardRequestDto(missionId = missionId), getInstallDeviceIdHash())
        }.getOrNull() ?: return false

        if (res.isSuccessful && res.body() != null) {
            applyAuthoritativeSummary(wallet = res.body()!!.wallet)
            refreshWalletFromBackend()
            _dailyMissions.value = currentMissions.map {
                if (it.id == missionId) it.copy(isClaimed = true) else it
            }
            val currentEng = _engagementState.value
            _engagementState.value = currentEng.copy(
                todayEngagementPoints = currentEng.todayEngagementPoints + res.body()!!.creditedCoins
            )
            return true
        }
        return false
    }

    suspend fun claimDailyMilestoneReward(): Boolean {
        // Server-side verifiable missions only (WP-1 A1): unverified milestone minting is permanently disabled
        return false
    }

    /**
     * The creator leaderboard as the server ranks it, plus this account's own position. Null
     * means the read failed, which the card shows as a retry; an empty page is a different
     * answer and comes back with `rankable = false`.
     */
    suspend fun fetchCreatorLeaderboard(limit: Int = 20): com.example.data.remote.CreatorLeaderboardResponseDto? {
        val api = platformApi ?: return null
        val bearer = getBearerHeader() ?: return null
        val res = runCatching { api.getCreatorLeaderboard(bearer, limit) }.getOrNull() ?: return null
        if (!res.isSuccessful) return null
        return res.body()
    }

    suspend fun updateAccountSettings(
        name: String,
        bio: String,
        country: String,
        phoneNumber: String,
        avatarResId: Int = com.example.R.drawable.img_user_avatar,
        avatarCustomUri: String? = null, gender: String?
    ): Result<Unit> {
        val cleanName = name.trim()
        val cleanBio = bio.trim()
        val cleanCountry = country.trim()
        // The document's values at the moment of this edit are what a retry compares against. A record
        // already on the row is kept: it holds the base from the edit that failed first, and replacing
        // it with the unpushed row would make the retry push the row's own value as if it were the
        // document's.
        val before = userDao.getUserProfileSync()
        val editingUid = runCatching { FirebaseAuth.getInstance().currentUser?.uid }.getOrNull().orEmpty()
        val base = decodePendingProfileWrite(pendingProfileStore.read(editingUid))
            ?: PendingProfileWrite(
                displayName = before?.name,
                bio = before?.bio,
                country = before?.country,
                gender = before?.gender
            )
        userDao.updateAccountSettings(
            name = cleanName,
            bio = cleanBio,
            country = cleanCountry,
            phoneNumber = phoneNumber.trim(),
            avatarResId = avatarResId,
            avatarCustomUri = avatarCustomUri, gender = gender
        )
        val uid = runCatching { FirebaseAuth.getInstance().currentUser?.uid }.getOrNull()
        if (uid.isNullOrBlank()) return Result.success(Unit)
        val written = firestoreChatService
            .updateUserProfileFields(uid, cleanName, cleanBio, cleanCountry, gender)
        pendingProfileStore.write(editingUid, if (written.isSuccess) null else base.encode())
        return written
    }

    /** Server-side profile boost state: when it runs out and what one costs. */
    suspend fun fetchBoostStatus(): com.example.data.remote.BoostStatusDto? {
        val api = platformApi ?: return null
        val bearer = getBearerHeader() ?: return null
        return try {
            val res = api.getBoostStatus(bearer)
            if (res.isSuccessful) res.body() else null
        } catch (t: Throwable) {
            null
        }
    }

    /**
     * Buys a profile boost. Returns the new expiry, or the server's own message when the
     * balance is short. The price is the server's; the amount here is only what the UI showed.
     */
    suspend fun purchaseProfileBoost(amountCoins: Int): Result<Long> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_buy_requires_finance_server))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required_first))
        return try {
            val res = api.buyProfileBoost(
                bearer,
                com.example.data.remote.BoostPurchaseRequestDto(
                    amount = amountCoins,
                    idempotencyKey = "boost_${java.util.UUID.randomUUID()}"
                )
            )
            if (res.isSuccessful && res.body() != null) {
                refreshWalletFromBackend()
                Result.success(res.body()!!.boostedUntilMs)
            } else {
                // A short balance is the one refusal with an action behind it: the caller opens
                // the store instead of showing a dead end.
                val (code, message) = BackendPlatformApi.extractErrorInfo(res) { context.getString(R.string.err_boost_activate_failed) }
                Result.failure(spendFailure(code, message) { context.getString(R.string.err_boost_activate_failed) })
            }
        } catch (t: Throwable) {
            Result.failure(IllegalStateException(t.localizedMessage ?: "تعذر الاتصال بالخادم المالي."))
        }
    }

    /** What the server granted for a Play subscription: the period, the coins, the state. */
    data class PlaySubscriptionGrant(
        val active: Boolean,
        val creditedCoins: Int,
        val state: String?,
        val status: SubscriptionStatusDto?
    )

    /**
     * Sends a subscription receipt to the server. The app never grants a membership itself:
     * the server verifies the receipt with Google, credits the allowance once per paid period,
     * and answers with the state the store should show.
     */
    suspend fun verifyPlaySubscription(
        productId: String,
        purchaseToken: String,
        orderId: String?
    ): Result<PlaySubscriptionGrant> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_subscription_requires_server))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_google_subscription))
        return try {
            val res = api.verifyPlaySubscription(
                bearer,
                VerifyPlaySubscriptionRequestDto(
                    packageName = context.packageName,
                    productId = productId,
                    purchaseToken = purchaseToken,
                    orderId = orderId
                )
            )
            if (res.isSuccessful && res.body() != null) {
                val body = res.body()!!
                body.subscription?.let { _subscriptionStatus.value = it }
                refreshWalletFromBackend()
                Result.success(PlaySubscriptionGrant(body.active, body.creditedCoins, body.state, body.subscription))
            } else {
                Result.failure(
                    IllegalStateException(
                        BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_subscription_confirm_failed) }
                    )
                )
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun refreshWalletFromBackend(): Result<Unit> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_finance_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_invalid))
        return try {
            val res = api.getWalletSummary(bearer, WALLET_LEDGER_LIMIT)
            if (res.isSuccessful && res.body() != null) {
                val body = res.body()!!
                _featureFlags.value = body.featureFlags
                _subscriptionStatus.value = body.subscription
                applyAuthoritativeSummary(body.user, body.wallet, body.transactions)
                _earningsAvailability.value = body.earningsAvailability
                _agentRewards.value = body.agentRewards
                Result.success(Unit)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_wallet_refresh_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * Why a transfer cannot be attempted at all, in the app's own words.
     *
     * No client, no signed-in session and an empty recipient are the same three cases for a coin
     * move and a gift move, so they are decided once here rather than twice in the two callers.
     */
    private fun agentTransferRefusal(api: BackendPlatformApi?, bearer: String?): AyerError = when {
        api == null -> AyerError(R.string.err_finance_server_unavailable)
        bearer == null -> AyerError(R.string.err_login_invalid)
        else -> AyerError(R.string.agent_transfer_err_recipient_invalid)
    }

    /**
     * Passes coins to another account. Agents only, and the server is the one that decides that: a
     * normal account answers AGENT_ONLY whatever this client thinks it is.
     *
     * Nothing here is a sale. There is no price field on the request and no wording about buying,
     * because an agent distributes what the platform gave it and the app must not describe a shop
     * that does not exist.
     */
    suspend fun transferAgentCoins(
        recipientUid: String,
        coins: Int,
        note: String?,
        idempotencyKey: String
    ): Result<com.example.data.remote.AgentTransferResponseDto> {
        val api = platformApi
        val bearer = getBearerHeader()
        val target = recipientUid.trim()
        if (api == null || bearer == null || target.isBlank()) {
            return Result.failure(agentTransferRefusal(api, bearer))
        }
        return try {
            val res = api.transferAgentCoins(
                bearer,
                idempotencyKey,
                com.example.data.remote.AgentTransferRequestDto(
                    recipientUid = target,
                    coins = coins,
                    note = note?.trim()?.takeIf { it.isNotBlank() }
                )
            )
            val body = res.body()
            if (res.isSuccessful && body != null) {
                // The wallet moved, so the balance the sheet shows is the server's new one.
                refreshWalletFromBackend()
                Result.success(body)
            } else {
                val (code, message) = BackendPlatformApi.extractErrorInfo(res) { context.getString(R.string.agent_transfer_err_generic) }
                Result.failure(agentTransferFailure(code, message) { context.getString(R.string.agent_transfer_err_generic) })
            }
        } catch (t: Throwable) {
            // No answer: whether it landed is unknown, so the sheet keeps its key for the retry.
            Result.failure(AgentTransferUnanswered(t))
        }
    }

    /** Passes on a gift the platform gave this account. The grant moves; no coin moves. */
    suspend fun transferAgentGift(
        grantId: String,
        recipientUid: String,
        idempotencyKey: String
    ): Result<com.example.data.remote.AgentGiftTransferResponseDto> {
        val api = platformApi
        val bearer = getBearerHeader()
        val target = recipientUid.trim()
        if (api == null || bearer == null || target.isBlank()) {
            return Result.failure(agentTransferRefusal(api, bearer))
        }
        return try {
            val res = api.transferAgentGift(
                bearer,
                idempotencyKey,
                com.example.data.remote.AgentGiftTransferRequestDto(grantId = grantId, recipientUid = target)
            )
            val body = res.body()
            if (res.isSuccessful && body != null) {
                refreshWalletFromBackend()
                Result.success(body)
            } else {
                val (code, message) = BackendPlatformApi.extractErrorInfo(res) { context.getString(R.string.agent_transfer_err_generic) }
                Result.failure(agentTransferFailure(code, message) { context.getString(R.string.agent_transfer_err_generic) })
            }
        } catch (t: Throwable) {
            // No answer: whether it landed is unknown, so the sheet keeps its key for the retry.
            Result.failure(AgentTransferUnanswered(t))
        }
    }

    /** What the server credited for a Play purchase, bonus included when it is the first. */
    /**
     * What a verified Play purchase actually did.
     *
     * The server answers `alreadyCredited`/`duplicate` for a token it has already credited and
     * `debtSettled` for coins that went against an outstanding balance rather than the wallet. The
     * client used to keep only the credit and the bonus, so a re-delivered purchase announced coins
     * that were never added and a debt-settling purchase announced a balance rise that did not
     * happen.
     */
    data class PlayPurchaseCredit(
        val creditedCoins: Int,
        val firstPurchaseBonusCoins: Int = 0,
        val alreadyCredited: Boolean = false,
        val duplicate: Boolean = false,
        val debtSettled: Int = 0
    )

    suspend fun verifyAndCreditPlayPurchase(
        productId: String,
        purchaseToken: String,
        orderId: String?
    ): Result<PlayPurchaseCredit> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_coins_require_server))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_google_purchase))
        return try {
            val res = api.verifyPlayPurchase(
                bearer,
                VerifyPlayPurchaseRequestDto(
                    packageName = context.packageName,
                    productId = productId,
                    purchaseToken = purchaseToken,
                    orderId = orderId
                )
            )
            if (res.isSuccessful && res.body() != null) {
                val body = res.body()!!
                refreshWalletFromBackend()
                Result.success(
                    PlayPurchaseCredit(
                        creditedCoins = body.creditedCoins,
                        firstPurchaseBonusCoins = body.firstPurchaseBonusCoins,
                        alreadyCredited = body.alreadyCredited,
                        duplicate = body.duplicate,
                        debtSettled = body.debtSettled
                    )
                )
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_purchase_verify_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(IllegalStateException(t.localizedMessage ?: "تعذر الاتصال بخادم التحقق المالي."))
        }
    }

    suspend fun claimDailyRewardResult(): Result<Int> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_daily_bonus_requires_server))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required_first))
        return try {
            val res = api.claimDailyBonus(bearer, getInstallDeviceIdHash())
            if (res.isSuccessful && res.body() != null) {
                val credited = res.body()!!.creditedCoins
                refreshWalletFromBackend()
                Result.success(credited)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_daily_bonus_already_claimed) }))
            }
        } catch (t: Throwable) {
            Result.failure(IllegalStateException(t.localizedMessage ?: "تعذر الاتصال بالخادم"))
        }
    }

    /**
     * What a gift send did: refused, sent now, or already sent under the same idempotency key.
     *
     * `duplicate` is the server saying the first attempt's answer was lost on the way back: the
     * gift and its charge happened once, and this call added nothing. The app used to drop the flag
     * and treat the replay as an ordinary send, which is the right outcome but an unspoken one.
     */
    data class GiftSendResult(
        val sent: Boolean,
        val duplicate: Boolean = false,
        /**
         * Whether the gift's chat line was published. The server writes that line in the request
         * that charged the coins, so this is the server's answer and not a second send from here.
         */
        val linePosted: Boolean = true
    )

    suspend fun sendGift(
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
     * The name the buyer's own profile document carries. It is the only name a stream line may be
     * posted under, and null means the gift must not be charged: the line it pays for could never
     * appear.
     */
    suspend fun ownDisplayNameForPublish(): String? = firestoreChatService.fetchOwnDisplayName()

    suspend fun adjustPoints(delta: Int) {
        if (delta >= 0) return // Zero unverified local point minting allowed
        val user = userDao.getUserProfileSync() ?: return
        if (user.pointsBalance + delta >= 0) {
            // H71: spend against the row that was just read, not the one the DAO used to assume.
            userDao.adjustPoints(delta, user.id)
        }
    }

    suspend fun addTransaction(title: String, type: String, amount: Int) {
        transactionDao.insertTransaction(
            PointTransaction(
                type = type,
                amount = amount,
                description = title
            )
        )
    }

    /**
     * Apply to be a host under an agency name and, optionally, a recruiting agent's code.
     *
     * Returns true when the server rejected the code: the application was recorded, but no
     * sub-agent was attributed to it. The screen tells the applicant that specifically.
     */
    suspend fun applyForHost(agencyName: String, agentCode: String = ""): Result<String?> {
        if (!_featureFlags.value.agenciesEnabled) {
            return Result.failure(AyerError(R.string.err_agencies_paused))
        }
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_host_apply_requires_server))
        val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("مطلوب تسجيل الدخول أولاً."))
        return try {
            val res = api.applyForHost(
                bearer,
                ApplyHostRequestDto(agencyName = agencyName.trim(), agentCode = agentCode.trim())
            )
            if (res.isSuccessful && res.body() != null) {
                // The server owns host status: an approved host who re-applies stays approved, and
                // writing PENDING here would tell them their standing had been reset.
                val applied = res.body()!!
                if (applied.user.hostStatus.isNotBlank()) {
                    userDao.updateHostStatus(applied.user.hostStatus, isHost = applied.user.isHost)
                }
                refreshWalletFromBackend()
                Result.success(res.body()!!.agentCodeOutcome)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_host_apply_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * Paid media unlock. The server reads the price from the protected document,
     * charges this user, credits the sender, and only then copies the image onto
     * the message. The client never sends a price and never marks a message unlocked.
     */
    /** The buyer's paid-media reveal progress for one message, 0..1, or null if none. */
    suspend fun paidMediaUnlockProgress(friendId: String, messageId: String): Float? =
        firestoreChatService.paidMediaUnlockProgress(friendId, messageId)

    /**
     * H33. The numbers the server actually charged, taken from the unlock response instead of being
     * recomputed here. All three are nullable because the server omits them on purpose: a message
     * with no staged tiers publishes no schedule, the 409 that refuses an unseen price carries
     * none, and `nextStagePriceCoins` is null once all four stages are paid.
     */
    /**
     * A paid-media unlock that moved coins and then failed to deliver the copy. The numbers are the
     * ledger's, taken from the refusal body the server sends after a delivery failure.
     */
    class PaidMediaChargeWithoutDelivery(
        message: String,
        val chargedStages: Int,
        val chargedTotal: Int
    ) : IllegalStateException(message)

    /**
     * The seller deleted the content behind a paid message.
     *
     * The server refuses the unlock with a 410 and writes nothing on the message, so nothing on the
     * device ever changes: without this the bubble keeps offering the unlock for ever and every tap
     * repeats the same refusal. [chargedStages] and [chargedTotal] carry the stages already paid
     * for before the deletion, so a buyer of a staged image keeps the refund path.
     */
    class PaidMediaGone(
        message: String,
        val chargedStages: Int = 0,
        val chargedTotal: Int = 0
    ) : IllegalStateException(message)

    /**
     * The seller moved the price after the buyer's screen drew it. The refusal carries the price the
     * server will charge, and the buyer decides again on that number instead of retrying forever
     * against a price that no longer exists.
     */
    class PaidMediaPriceChanged(
        message: String,
        val newPriceCoins: Int
    ) : IllegalStateException(message)

    /**
     * The server refused a stage because the client asked out of order (409 STAGE_SEQUENCE).
     *
     * Nothing was charged on this tap. The body's `chargedStages` is the count already paid for the
     * earlier stages, not a new charge, which is why this must be read before the charged branch:
     * treating it as a charge without delivery told the buyer their coins had moved and offered a
     * refund for a tap that charged nothing.
     */
    class PaidMediaStageOutOfSequence(
        message: String,
        val deliveredStage: Int,
        val priceCoins: Int,
        val stagePrices: List<Int>? = null,
        val nextStagePriceCoins: Int? = null
    ) : IllegalStateException(message)

    data class PaidMediaStageContract(
        val stagePrices: List<Int>? = null,
        val nextStagePriceCoins: Int? = null,
        val deliveredStage: Int? = null,
        /** The server replayed a stage already paid for: nothing was charged on this tap. */
        val duplicate: Boolean = false,
        /** Stages the server holds as paid for this message. */
        val chargedStages: Int = 0
    )

    suspend fun unlockPaidMedia(friendId: String, messageId: String, stage: Int? = null, expectedPriceCoins: Int? = null): Result<PaidMediaStageContract> {
        if (!_featureFlags.value.paidMediaEnabled) {
            return Result.failure(AyerError(R.string.err_paid_content_paused))
        }
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_paid_content_requires_server))
        val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("مطلوب تسجيل الدخول أولاً."))
        val myUid = FirebaseAuth.getInstance().currentUser?.uid ?: userDao.getUserProfileSync()?.uid.orEmpty()
        if (myUid.isBlank() || friendId.isBlank()) {
            return Result.failure(AyerError(R.string.err_conversation_id_missing))
        }
        val chatId = firestoreChatService.privateChatId(myUid, friendId)
        return try {
            val res = api.unlockPaidMedia(
                bearer,
                UnlockPaidMediaRequestDto(chatId = chatId, messageId = messageId, stage = stage, expectedPriceCoins = expectedPriceCoins)
            )
            val body = res.body()
            if (res.isSuccessful && body != null) {
                _featureFlags.value = body.featureFlags
                applyAuthoritativeSummary(body.user, body.wallet, body.transactions)
                Result.success(
                    PaidMediaStageContract(
                        stagePrices = body.stagePrices,
                        nextStagePriceCoins = body.nextStagePriceCoins,
                        deliveredStage = body.deliveredStage,
                        duplicate = body.duplicate,
                        chargedStages = body.chargedStages
                    )
                )
            } else {
                // The server charges before it delivers, so a refused unlock can still have moved
                // coins. The body is read once here: `extractErrorInfo` would consume it, and the
                // numbers it may carry are the difference between "nothing was charged" and
                // "you paid and the picture did not arrive".
                val raw = runCatching { res.errorBody()?.string().orEmpty() }.getOrDefault("")
                val body = runCatching { JSONObject(raw) }.getOrNull()
                val code = body?.optString("error").orEmpty()
                val message = body?.optString("message").orEmpty()
                    .ifBlank { context.getString(R.string.err_paid_content_payment_failed) }
                val chargedStages = body?.optInt("chargedStages", 0) ?: 0
                val chargedTotal = body?.optInt("chargedTotal", 0) ?: 0
                // The seller can raise the price after this bubble drew the old one. The refusal
                // carries the price the server will charge; without it the buyer retries a number
                // that no longer exists and is refused for ever.
                val newPriceCoins = body?.optInt("priceCoins", 0) ?: 0
                // The refusal publishes the same schedule a success does; without it the price on
                // screen stays stale after a refusal.
                val stagePrices = body?.optJSONArray("stagePrices")?.let { arr ->
                    (0 until arr.length()).map { arr.optInt(it, 0) }
                }
                val nextStagePriceCoins = body?.optInt("nextStagePriceCoins", 0)?.takeIf { it > 0 }
                Result.failure(
                    paidMediaUnlockFailure(
                        code = code,
                        message = message,
                        chargedStages = chargedStages,
                        chargedTotal = chargedTotal,
                        priceCoins = newPriceCoins,
                        stagePrices = stagePrices,
                        nextStagePriceCoins = nextStagePriceCoins,
                        fallback = { context.getString(R.string.err_paid_content_payment_failed) }
                    )
                )
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * Asks the server for the buyer's coins back on a paid message. The sentence that comes back
     * is the server's own (refunded, queued for review, or refused with a reason), because the
     * decision is the server's and the client must not reword it.
     */
    /**
     * The server's answer to a refund request, not just its sentence.
     *
     * The ledger decides (REFUNDED, PENDING with a request id, or REFUSED with a reason) and, on a
     * payout, reports whether the copies the buyer was handed could be withdrawn. Flattening all of
     * that into one string lost the request id a buyer needs to quote and hid a refund that paid
     * out while the file stayed reachable.
     */
    data class PaidMediaRefundOutcome(
        val status: String,
        val message: String,
        val requestId: String? = null,
        /** Null when the server reported nothing about the copies. */
        val revocationComplete: Boolean? = null,
        /** What the server set on `revoked`, kept beside `complete` so neither stands in for the other. */
        val revocationRevoked: Boolean? = null,
        val revocationError: String? = null,
        /** What went back, when the refund had already happened. */
        val refundedCoins: Int? = null
    )

    suspend fun requestPaidMediaRefund(friendId: String, messageId: String): Result<PaidMediaRefundOutcome> {
        if (!_featureFlags.value.paidMediaEnabled) {
            return Result.failure(AyerError(R.string.err_paid_content_paused))
        }
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_paid_content_requires_server))
        val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("مطلوب تسجيل الدخول أولاً."))
        val myUid = FirebaseAuth.getInstance().currentUser?.uid ?: userDao.getUserProfileSync()?.uid.orEmpty()
        if (myUid.isBlank() || friendId.isBlank()) {
            return Result.failure(AyerError(R.string.err_conversation_id_missing))
        }
        val chatId = firestoreChatService.privateChatId(myUid, friendId)
        return try {
            val res = api.requestPaidMediaRefund(
                bearer,
                PaidMediaRefundRequestDto(chatId = chatId, messageId = messageId)
            )
            val body = res.body()
            val sentence = body?.message?.takeIf { it.isNotBlank() }
            // Success is the server's status, not the presence of a sentence: a 200 with a blank
            // message used to become "refund request failed" for a buyer whose refund had paid out.
            val status = body?.status?.takeIf { it.isNotBlank() }
            if (res.isSuccessful && body != null && status != null) {
                Result.success(
                    PaidMediaRefundOutcome(
                        status = status,
                        message = sentence ?: when (status.uppercase()) {
                            "REFUNDED" -> context.getString(R.string.vm_refund_done_fallback)
                            "PENDING" -> context.getString(R.string.vm_refund_review_fallback)
                            else -> context.getString(R.string.vm_refund_received_fallback)
                        },
                        requestId = body.requestId?.takeIf { it.isNotBlank() },
                        revocationComplete = body.revocation?.complete,
                        revocationRevoked = body.revocation?.revoked,
                        revocationError = body.revocation?.error?.takeIf { it.isNotBlank() },
                        refundedCoins = body.refundedCoins
                    )
                )
            } else {
                // A 409 refusal carries the sentence in the error body, not the response body.
                Result.failure(
                    IllegalStateException(
                        sentence ?: BackendPlatformApi.extractErrorMessage(res) {
                            context.getString(R.string.vm_refund_request_failed)
                        }
                    )
                )
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * One paid-media purchase the server holds a charge for, and whether it still owes the buyer.
     *
     * `undeliveredCoins` is zero when the content arrived or the money already went back; those are
     * settlements and the app stops offering the refund on them.
     */
    data class PaidMediaChargedPurchase(
        val chatId: String,
        val messageId: String,
        val undeliveredCoins: Int,
        val refunded: Boolean
    )

    /**
     * The buyer's own paid-media purchases, so the refund action on a message can be rebuilt after
     * the app restarts.
     *
     * The affordance used to be remembered only in the session that watched the delivery fail, so
     * closing the app took away the visible way to ask for coins the server had already taken. The
     * server keeps the charge rows and knows which stages never arrived; this asks it. It reads
     * nothing and decides nothing: the refund is still `requestPaidMediaRefund`, and the server
     * still owns whether it pays.
     */
    suspend fun paidMediaChargedPurchases(): Result<List<PaidMediaChargedPurchase>> {
        if (!_featureFlags.value.paidMediaEnabled) {
            return Result.failure(AyerError(R.string.err_paid_content_paused))
        }
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_paid_content_requires_server))
        val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("مطلوب تسجيل الدخول أولاً."))
        return try {
            val res = api.getPaidMediaRecovery(bearer)
            val body = res.body()
            if (res.isSuccessful && body != null) {
                Result.success(
                    body.purchases.orEmpty().mapNotNull { row ->
                        val chatId = row.chatId?.trim().orEmpty()
                        val messageId = row.messageId?.trim().orEmpty()
                        // A row that names nothing is not a purchase: it cannot be shown, and
                        // guessing what it meant would put an action on the wrong message.
                        if (chatId.isBlank() || messageId.isBlank()) {
                            null
                        } else {
                            PaidMediaChargedPurchase(
                                chatId = chatId,
                                messageId = messageId,
                                undeliveredCoins = row.undeliveredCoins ?: 0,
                                refunded = row.refunded == true
                            )
                        }
                    }
                )
            } else {
                Result.failure(
                    IllegalStateException(
                        BackendPlatformApi.extractErrorMessage(res) {
                            context.getString(R.string.vm_refund_request_failed)
                        }
                    )
                )
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun refreshAgencyDashboard(): Result<Unit> {
        if (!_featureFlags.value.agenciesEnabled) {
            return Result.failure(AyerError(R.string.err_agency_panel_paused))
        }
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_agency_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.getAgencyDashboard(bearer)
            if (res.isSuccessful && res.body() != null) {
                val dash = res.body()!!
                applyAuthoritativeSummary(dash.user, dash.wallet)
                _subAgents.value = dash.subAgents.map {
                    SubAgentItem(
                        id = it.id,
                        name = it.name,
                        country = it.country,
                        hostsCount = it.hostsCount,
                        monthlyRevenueCoins = it.monthlyRevenueCoins,
                        agentCommissionEarned = it.agentCommissionEarned,
                        commissionPercent = it.commissionPercent,
                        // Blank when the server sent no state. The item's own default is the word
                        // "active", which is a claim the server never made.
                        status = it.status.orEmpty()
                    )
                }
                _myPayouts.value = dash.payouts
                Result.success(Unit)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_agency_data_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * Set the commission rate on one of this agency's sub-agents.
     *
     * The server decides whether the caller may: the agency owner, or a platform admin. The figures
     * on the dashboard are computed at read time from this rate, so the refresh after the call is
     * what shows the re-priced month.
     */
    suspend fun setSubAgentCommission(subAgentUid: String, commissionPercent: Int): Result<Unit> {
        if (!_featureFlags.value.agenciesEnabled) {
            return Result.failure(AyerError(R.string.err_agency_panel_paused))
        }
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_agency_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.setSubAgentCommission(bearer, subAgentUid, SetSubAgentCommissionRequestDto(commissionPercent))
            if (res.isSuccessful && res.body() != null) {
                refreshAgencyDashboard()
                Result.success(Unit)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_agency_data_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * The gate every agency-invite call passes before it reaches the server: the feature flag, a
     * configured backend and a signed-in account.
     *
     * One place rather than six, because six copies of a guard is six chances for one of them to
     * report the wrong reason. The `when` is deliberate: detekt's ReturnCount limit is two, and a
     * chain of early returns here would be the rule's exception rather than its point.
     */
    private suspend fun <T> agencyInviteCall(block: suspend (BackendPlatformApi, String) -> Result<T>): Result<T> {
        val api = platformApi
        val bearer = getBearerHeader()
        return when {
            !_featureFlags.value.agenciesEnabled -> Result.failure(AyerError(R.string.err_subagents_paused))
            api == null -> Result.failure(AyerError(R.string.err_agency_server_unavailable))
            bearer == null -> Result.failure(AyerError(R.string.err_login_required))
            else -> try {
                block(api, bearer)
            } catch (t: Throwable) {
                Result.failure(t)
            }
        }
    }

    /**
     * Offer a real account a place under this agency.
     *
     * There is no uid here on purpose: the server creates no account and invents none. The invitee
     * signs up, proves the contact this offer was addressed to, and accepts in their own account -
     * which is what makes the commission land somewhere a person can actually withdraw it from.
     *
     * The whole answer is returned, not only the invite: it carries what the server did about
     * delivery, and the notice the inviter sees is one of two sentences depending on it.
     */
    suspend fun inviteSubAgent(
        phone: String,
        email: String = "",
        commissionPercent: Int? = null
    ): Result<CreateAgencyInviteResponseDto> = agencyInviteCall { api, bearer ->
        val res = api.createAgencyInvite(
            bearer,
            CreateAgencyInviteRequestDto(
                inviteePhone = phone.trim(),
                inviteeEmail = email.trim(),
                commissionPercent = commissionPercent
            )
        )
        if (res.isSuccessful && res.body() != null) {
            refreshAgencyDashboard()
            loadAgencyInvites()
            Result.success(res.body()!!)
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_subagent_add_failed) }
                )
            )
        }
    }

    suspend fun loadAgencyInvites(): Result<Unit> = agencyInviteCall { api, bearer ->
        val res = api.getAgencyInvites(bearer)
        if (res.isSuccessful && res.body() != null) {
            _agencyInvites.value = res.body()!!.invites
            Result.success(Unit)
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_agency_data_failed) }
                )
            )
        }
    }

    /**
     * The agency offers the sign-in answer carried, put where the person will see them.
     *
     * The list is the screen's own state, so the accept card is there the first time the screen is
     * opened, and a notification row says it out loud. The row is written once per offer: an unread
     * row for the same sentence means this offer has already been announced on this device, and a
     * second sign-in does not stack a second copy of it. Nothing here decides anything about the
     * offer - the server does that, and the card is what answers it.
     */
    private suspend fun surfaceSignInInvites(invites: List<AgencyInviteDto>) {
        val pending = invites.filter { it.state == "PENDING" }
        _myAgencyInvites.value = pending
        val offer = pending.firstOrNull() ?: return
        val title = context.getString(R.string.notif_agency_invite_title)
        val message = context.getString(R.string.notif_agency_invite_body, offer.commissionPercent ?: 0)
        val alreadyAnnounced = runCatching {
            notifications.firstOrNull()?.any { !it.isRead && it.message == message } == true
        }.getOrDefault(false)
        if (alreadyAnnounced) return
        runCatching {
            notificationDao.insertNotification(
                AppNotification(
                    title = title,
                    message = message,
                    type = NotificationType.SYSTEM_ALERT
                )
            )
        }
    }

    suspend fun loadMyAgencyInvites(): Result<Unit> = agencyInviteCall { api, bearer ->
        val res = api.getMyAgencyInvites(bearer)
        if (res.isSuccessful && res.body() != null) {
            _myAgencyInvites.value = res.body()!!.invites
            Result.success(Unit)
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_agency_data_failed) }
                )
            )
        }
    }

    /**
     * Accept an offer addressed to this account.
     *
     * The server checks the contact, the age gate and this agency's rate ceiling, and writes the
     * membership against this account. The refresh after the call is what puts the new sub-agent on
     * the primary's list, because the row did not exist before this moment.
     */
    suspend fun acceptAgencyInvite(inviteId: String): Result<AgencyInviteDto> = agencyInviteCall { api, bearer ->
        val res = api.acceptAgencyInvite(bearer, inviteId)
        if (res.isSuccessful && res.body() != null) {
            loadMyAgencyInvites()
            refreshAgencyDashboard()
            refreshWalletFromBackend()
            Result.success(res.body()!!.invite)
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_invite_accept_failed) }
                )
            )
        }
    }

    suspend fun declineAgencyInvite(inviteId: String): Result<Unit> = agencyInviteCall { api, bearer ->
        val res = api.declineAgencyInvite(bearer, inviteId)
        if (res.isSuccessful) {
            loadMyAgencyInvites()
            Result.success(Unit)
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_invite_decline_failed) }
                )
            )
        }
    }

    suspend fun cancelAgencyInvite(inviteId: String): Result<Unit> = agencyInviteCall { api, bearer ->
        val res = api.cancelAgencyInvite(bearer, inviteId)
        if (res.isSuccessful) {
            loadAgencyInvites()
            refreshAgencyDashboard()
            Result.success(Unit)
        } else {
            Result.failure(
                IllegalStateException(
                    BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_invite_cancel_failed) }
                )
            )
        }
    }

    // The request carries the amount and the route, and nothing about where the money goes: the app
    // does not collect a bank detail and the server does not store one (migration 054).
    suspend fun requestBankPayout(
        amountCoins: Int,
        payoutMethod: String
    ): Result<PayoutRequestDto> {
        if (!_featureFlags.value.payoutsEnabled) {
            return Result.failure(AyerError(R.string.err_withdrawals_paused))
        }
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_withdraw_requires_server))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.createPayoutRequest(
                bearer,
                CreatePayoutRequestDto(
                    amountCoins = amountCoins,
                    payoutMethod = payoutMethod,
                    // One key per tap, not per session: a new attempt is a new key, and a resend of
                    // this tap reuses this one. OkHttp resends the same body, so the key survives it.
                    idempotencyKey = java.util.UUID.randomUUID().toString()
                )
            )
            if (res.isSuccessful && res.body() != null) {
                val created = res.body()!!
                applyAuthoritativeSummary(wallet = created.wallet)
                refreshAgencyDashboard()
                Result.success(created.request.copy(duplicate = created.duplicate))
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_withdraw_request_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * Cancels the caller's own payout request while it is still PENDING_REVIEW or APPROVED.
     *
     * The ledger puts the reservation back in the buckets it came from, so the amount returns to
     * withdrawable earnings - it is not a points-balance credit, and the sentences that use this
     * answer say earnings for that reason. A request that is already decided answers 409
     * PAYOUT_ALREADY_FINALIZED and one that is not the caller's answers 404 PAYOUT_NOT_FOUND; both
     * are turned into their own sentence here rather than shown as the server's raw text.
     */
    suspend fun cancelPayoutRequest(requestId: String): Result<PayoutRequestDto> {
        if (!_featureFlags.value.payoutsEnabled) {
            return Result.failure(AyerError(R.string.err_withdrawals_paused))
        }
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_withdraw_requires_server))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.cancelPayoutRequest(bearer, CancelPayoutRequestDto(requestId = requestId))
            val body = res.body()
            if (res.isSuccessful && body != null) {
                applyAuthoritativeSummary(wallet = body.wallet)
                // The dashboard carries the wallet and the payout list but not the withdrawable
                // figure the screen shows, which only the wallet read sets. Without this the notice
                // says the coins are back while the number above it keeps the old value, and the
                // Cash Out field, seeded from that number, offers the pre-cancel amount.
                refreshWalletFromBackend()
                refreshAgencyDashboard()
                Result.success(body.request)
            } else {
                val (code, _) = BackendPlatformApi.extractErrorInfo(res) {
                    context.getString(R.string.vm_payout_cancel_failed)
                }
                when (code) {
                    // Paid or already rejected: the request is finished, and the screen says so
                    // instead of repeating the server's 409 text.
                    "PAYOUT_ALREADY_FINALIZED" -> Result.failure(AyerError(R.string.vm_payout_cancel_finalized))
                    // The list was stale. The row is about to disappear on its own, so refresh and
                    // tell the truth about what happened rather than showing a 404.
                    "PAYOUT_NOT_FOUND" -> {
                        refreshAgencyDashboard()
                        Result.failure(AyerError(R.string.vm_payout_cancel_stale))
                    }
                    // Everything else - the 10/hour limiter, a missing request id, a 5xx - is a
                    // refusal the person cannot act on, and the server's own sentence may be in a
                    // language their phone is not set to. One app sentence, in their locale.
                    else -> Result.failure(AyerError(R.string.vm_payout_cancel_failed))
                }
            }
        } catch (t: Throwable) {
            if (t is kotlinx.coroutines.CancellationException) throw t
            Result.failure(AyerError(R.string.vm_payout_cancel_failed))
        }
    }

    // Admin Endpoints
    suspend fun fetchAdminAgeVerifications(status: String = "PENDING_REVIEW"): Result<List<AdminAgeVerificationItemDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.listAdminAgeVerifications(bearer, status)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.submissions)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب طلبات +18" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun reviewAdminAgeVerification(targetUid: String, decision: String, reason: String? = null): Result<Unit> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.reviewAdminAgeVerification(bearer, targetUid, ReviewAgeRequestDto(decision, reason))
            if (res.isSuccessful) Result.success(Unit)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر مراجعة طلب +18" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /** The hosts who are live now, in the order the server sent them (most watched first). */
    suspend fun fetchAdminLiveHosts(limit: Int = 50): Result<List<AdminLiveHostDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.listAdminLiveHosts(bearer, limit)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.hosts)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب المذيعين المباشرين" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchAdminPayouts(status: String? = null): Result<List<PayoutRequestDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.listAdminPayouts(bearer, status)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.payouts)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب طلبات السحب" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun reviewAdminPayout(requestId: String, decision: String, note: String? = null, paymentReference: String? = null): Result<Unit> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.reviewAdminPayout(bearer, requestId, ReviewPayoutRequestDto(decision, note, paymentReference))
            if (res.isSuccessful) {
                refreshWalletFromBackend()
                Result.success(Unit)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تحديث حالة طلب السحب" }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchAdminPermissionCatalog(): Result<com.example.data.remote.AdminPermissionCatalogDto> {
        val api = platformApi ?: return Result.failure(IllegalStateException("backend not configured"))
        val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("not signed in"))
        return runCatching {
            val res = api.getAdminPermissionCatalog(bearer)
            if (!res.isSuccessful) throw IllegalStateException(adminPermissionsErrorMessage(res.errorBody()?.string(), res.code()))
            res.body() ?: throw IllegalStateException("empty catalogue")
        }
    }

    suspend fun fetchAdminUserPermissions(targetUid: String): Result<com.example.data.remote.AdminUserPermissionsDto> {
        val api = platformApi ?: return Result.failure(IllegalStateException("backend not configured"))
        val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("not signed in"))
        return runCatching {
            val res = api.getAdminUserPermissions(bearer, targetUid.trim())
            if (!res.isSuccessful) throw IllegalStateException(adminPermissionsErrorMessage(res.errorBody()?.string(), res.code()))
            res.body() ?: throw IllegalStateException("empty permissions")
        }
    }

    /**
     * The server owns every refusal - escalation, self-lockout, the last holder, the two-person
     * payout rule - so a failure carries the server's own sentence and the code, never a status line.
     */
    suspend fun setAdminUserPermissions(
        targetUid: String,
        permissions: List<String>,
        approvedBy: String? = null
    ): Result<com.example.data.remote.AdminUserPermissionsDto> {
        val api = platformApi ?: return Result.failure(IllegalStateException("backend not configured"))
        val bearer = getBearerHeader() ?: return Result.failure(IllegalStateException("not signed in"))
        return runCatching {
            val res = api.setAdminUserPermissions(
                bearer,
                targetUid.trim(),
                com.example.data.remote.AdminPermissionsUpdateDto(permissions = permissions, approvedBy = approvedBy)
            )
            if (!res.isSuccessful) throw IllegalStateException(adminPermissionsErrorMessage(res.errorBody()?.string(), res.code()))
            res.body() ?: throw IllegalStateException("empty permissions")
        }
    }

    /** `{"error":"FORBIDDEN_PERMISSION_ESCALATION","message":"..."}` -> the message, with the code kept. */
    private fun adminPermissionsErrorMessage(body: String?, status: Int): String {
        val text = body?.takeIf { it.isNotBlank() } ?: return "HTTP $status"
        return runCatching {
            val json = org.json.JSONObject(text)
            val code = json.optString("error")
            val message = json.optString("message")
            when {
                message.isNotBlank() && code.isNotBlank() -> "$message ($code)"
                message.isNotBlank() -> message
                else -> "HTTP $status"
            }
        }.getOrDefault("HTTP $status")
    }

    suspend fun updateUserRolesAdmin(
        targetUid: String,
        isAgent: Boolean? = null,
        isHost: Boolean? = null,
        isAdmin: Boolean? = null,
        adminRole: String? = null,
        agentCommissionPercent: Int? = null,
        hostCommissionPercent: Int? = null,
        agencyName: String? = null
    ): Result<BackendUserDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.updateUserRolesAdmin(
                bearer,
                targetUid,
                AdminUpdateRolesRequestDto(
                    isAgent = isAgent,
                    isHost = isHost,
                    isAdmin = isAdmin,
                    adminRole = adminRole,
                    agentCommissionPercent = agentCommissionPercent,
                    hostCommissionPercent = hostCommissionPercent,
                    agencyName = agencyName
                )
            )
            if (res.isSuccessful && res.body() != null) {
                refreshWalletFromBackend()
                Result.success(res.body()!!.user)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تحديث صلاحيات المستخدم" }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun updateUserStatusAdmin(
        targetUid: String,
        status: String,
        reason: String
    ): Result<UpdateUserStatusResponseDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.updateUserStatusAdmin(bearer, targetUid, UpdateUserStatusRequestDto(status, reason))
            if (res.isSuccessful && res.body() != null) {
                Result.success(res.body()!!)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تحديث حالة الحساب" }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * H48: the account an operator is about to suspend or ban. A 404 is a real answer - there is
     * no such account - so it comes back as a successful null rather than as a failure, and the
     * screen can say so before the operator confirms.
     */
    suspend fun getAdminUser(targetUid: String): Result<AdminUserSummaryDto?> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.getAdminUser(bearer, targetUid.trim())
            when {
                res.isSuccessful -> Result.success(res.body())
                res.code() == 404 -> Result.success(null)
                else -> Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر قراءة بيانات الحساب" }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchAdminHostApplications(status: String = "PENDING"): Result<List<BackendUserDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.listAdminHostApplications(bearer, status)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.applications)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب طلبات المضيفين" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun reviewAdminHostApplication(
        targetUid: String,
        decision: String,
        hostCommissionPercent: Int? = null,
        reason: String? = null
    ): Result<BackendUserDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.reviewAdminHostApplication(
                bearer,
                targetUid,
                ReviewHostApplicationRequestDto(decision, hostCommissionPercent, reason)
            )
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.user)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر مراجعة طلب المضيف" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchAdminAuditLogs(limit: Int = 100): Result<List<AuditLogItemDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.listAdminAuditLogs(bearer, limit)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.logs)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب سجل التدقيق" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun submitModerationSample(
        streamId: String? = null,
        sampleType: String = "STREAM_FRAME",
        imageBase64: String? = null,
        imageUrl: String? = null,
        textContent: String = "",
        clientSignalHint: String? = null
    ): Result<SubmitModerationSampleResponseDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_moderation_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.submitModerationSample(
                bearer,
                SubmitModerationSampleRequestDto(
                    streamId = streamId,
                    sampleType = sampleType,
                    imageBase64 = imageBase64,
                    imageUrl = imageUrl,
                    textContent = textContent,
                    clientSignalHint = clientSignalHint
                )
            )
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
            else Result.failure(IllegalStateException(handleSecurityErrorResponse(res) { "تعذر إرسال عينة الفحص" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchAdminModerationSamples(status: String = "QUEUE"): Result<List<ModerationSampleDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.listAdminModerationSamples(bearer, status)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.samples)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب عينات الإشراف الآلي" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun reviewAdminModerationSample(
        sampleId: String,
        decision: String,
        note: String? = null
    ): Result<ModerationSampleDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.reviewAdminModerationSample(
                bearer,
                sampleId,
                ReviewModerationSampleRequestDto(decision, note)
            )
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.sample)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر حسم عينة الإشراف" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun emergencyStopLiveStream(streamId: String, reason: String = ""): Result<EmergencyStopStreamResponseDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_stream_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.emergencyStopStream(bearer, streamId, EmergencyStopStreamRequestDto(reason))
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
            else Result.failure(IllegalStateException(handleSecurityErrorResponse(res) { "تعذر تنفيذ الإيقاف الطارئ للبث" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchEconomyConfigAdmin(): Result<EconomyConfigDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.getEconomyConfigAdmin(bearer)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب إعدادات الاقتصاد" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun updateEconomyConfigAdmin(
        hostCommissionPercent: Int? = null,
        agentCommissionPercent: Int? = null
    ): Result<EconomyConfigDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.updateEconomyConfigAdmin(
                bearer,
                UpdateEconomyConfigRequestDto(
                    hostCommissionPercent = hostCommissionPercent,
                    agentCommissionPercent = agentCommissionPercent
                )
            )
            if (res.isSuccessful && res.body() != null) {
                refreshWalletFromBackend()
                Result.success(res.body()!!)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تحديث إعدادات العمولة العامة" }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchBadgeConfig(): Result<List<BadgeLevelDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.getBadgeConfig(bearer)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.levels)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب إعدادات الشارات" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchMyBadgeStatus(): Result<MyBadgeStatusDto> {
        val api = platformApi ?: return Result.success(MyBadgeStatusDto())
        val bearer = getBearerHeader() ?: return Result.success(MyBadgeStatusDto())
        return try {
            val res = api.getMyBadgeStatus(bearer)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_badge_status_failed) }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchBadgeLevelsAdmin(): Result<List<BadgeLevelDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.getBadgeLevelsAdmin(bearer)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.levels)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب مستويات الشارات" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun updateBadgeLevelsAdmin(levels: List<BadgeLevelDto>): Result<List<BadgeLevelDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.updateBadgeLevelsAdmin(bearer, UpdateBadgeLevelsRequestDto(levels = levels))
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.levels)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر حفظ مستويات الشارات" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchGiftCatalogAdmin(): Result<List<com.example.data.remote.AdminGiftDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.getGiftCatalogAdmin(bearer)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.gifts)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر حفظ الهدايا" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /** Sends the whole catalog: the server validates it, audits it and replaces the old one. */
    suspend fun updateGiftCatalogAdmin(gifts: List<com.example.data.remote.AdminGiftDto>): Result<List<com.example.data.remote.AdminGiftDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.updateGiftCatalogAdmin(bearer, com.example.data.remote.AdminGiftCatalogDto(gifts = gifts))
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.gifts)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر حفظ الهدايا" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchAdminBadgeUsers(phoneOnly: Boolean = true): Result<List<BadgeUserDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.listAdminBadgeUsers(bearer, phoneOnly)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.users)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب قائمة شارات المستخدمين" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun fetchAdminReports(status: String = "PENDING_REVIEW"): Result<List<ModerationReportDto>> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.listAdminReports(bearer, status)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!.reports)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر جلب البلاغات" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun resolveAdminReport(reportId: String, status: String, actionTaken: String): Result<Unit> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.resolveAdminReport(bearer, reportId, ResolveReportRequestDto(status, actionTaken))
            if (res.isSuccessful) Result.success(Unit)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر البت في البلاغ" }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun blockUser(blockedUid: String): Result<Set<String>> {
        // The client no longer writes the friend document: the rules refuse it. /api/friends/block
        // marks both copies BLOCKED on the server, and the call below still writes the block itself.
        val friends = friendsApi
        val friendsBearer = getBearerHeader()
        if (friends != null && friendsBearer != null) {
            runCatching { friends.block(friendsBearer, FriendTargetRequestDto(blockedUid)) }
        }
        val api = platformApi
        val bearer = getBearerHeader()
        if (api == null || bearer == null) {
            return Result.failure(AyerError(R.string.err_login_required))
        }
        val res = try {
            api.blockUser(bearer, BlockUserRequestDto(blockedUid))
        } catch (t: kotlinx.coroutines.CancellationException) {
            throw t
        } catch (t: Throwable) {
            // Offline, or the request never got an answer. The block did not land, so neither does
            // the claim that it did.
            return Result.failure(AyerError(R.string.vm_block_failed))
        }
        if (res.isSuccessful && res.body() != null) {
            val updated = res.body()!!.blockedUsers.toSet()
            _blockedUserIds.value = updated
            return Result.success(updated)
        }
        // P6-04: this used to answer success with the uid only in memory, so a block made offline
        // was announced as done and then disappeared from the next snapshot. A safety control that
        // cannot reach the server has not been applied, and says so.
        return Result.failure(
            IllegalStateException(
                BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_block_failed) }
            )
        )
    }

    suspend fun unblockUser(blockedUid: String): Result<Set<String>> {
        // The server deletes the block document (DELETE api/blocks below); nothing is written here.
        val api = platformApi
        val bearer = getBearerHeader()
        if (api == null || bearer == null) {
            return Result.failure(AyerError(R.string.err_login_required))
        }
        val res = try {
            api.unblockUser(bearer, blockedUid)
        } catch (t: kotlinx.coroutines.CancellationException) {
            throw t
        } catch (t: Throwable) {
            return Result.failure(AyerError(R.string.vm_unblock_failed))
        }
        if (res.isSuccessful && res.body() != null) {
            val updated = res.body()!!.blockedUsers.toSet()
            _blockedUserIds.value = updated
            return Result.success(updated)
        }
        return Result.failure(
            IllegalStateException(
                BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.vm_unblock_failed) }
            )
        )
    }

    /**
     * Deletes the account in one fixed order, and never reports success while a step was
     * silently skipped.
     *
     *  1. pre-flight: the backend must be configured and the session must hold a bearer,
     *  2. the server delete, which soft-deletes the account and disables sign-in,
     *  3. the Firestore profile,
     *  4. the Auth record, treating "no such user" as already done,
     *  5. the local wipe, only after every step above succeeded.
     *
     * Steps 2 and 3 are safe to run twice, so a retry after a failure resumes instead of
     * duplicating. Step 4 is the only one that can refuse because the session is stale, and
     * it is the last one for a reason: the caller re-authenticates first (see
     * [com.example.ui.AyerViewModel.deleteAccountPermanently]), so a refusal here cannot
     * leave the account deleted in two places and alive in the third.
     */
    suspend fun deleteAccountPermanently(): Result<Unit> {
        val api = platformApi
            ?: return Result.failure(AyerError(R.string.err_account_delete_unavailable))
        val bearer = getBearerHeader()
        if (bearer.isNullOrBlank()) {
            return Result.failure(AyerError(R.string.err_account_delete_reauth))
        }
        val res = runCatching { api.deleteAccount(bearer) }.getOrNull()
        if (res?.isSuccessful != true) {
            val detail = res?.let {
                BackendPlatformApi.extractErrorMessage(it) { context.getString(R.string.err_account_delete_failed) }
            }
            return Result.failure(
                IllegalStateException(detail ?: context.getString(R.string.err_account_delete_failed))
            )
        }
        val currentUser = runCatching { FirebaseAuth.getInstance().currentUser }.getOrNull()
        // P6-14: the server deletes the Firebase Auth record itself and says so in this answer, so
        // the client delete is only a second attempt at something the server may already have done.
        // It used to decide the whole outcome: a network failure there reported "deletion failed"
        // for an account that was already gone, and the user was left with a failure, a live session
        // and no way to retry.
        val deleteBody = res?.body()
        val serverReportsAuthRecordGone = deleteBody?.authRecordGone == true ||
            deleteBody?.signInStillPossible == false
        var authDeleteFailure: Throwable? = null
        if (currentUser != null && !serverReportsAuthRecordGone) {
            try {
                currentUser.delete().await()
            } catch (t: kotlinx.coroutines.CancellationException) {
                throw t
            } catch (t: Throwable) {
                authDeleteFailure = t
            }
        }
        when (
            AccountDeletionAuth.classify(
                serverReportsAuthRecordGone,
                AccountDeletionAuth.refusalOf(authDeleteFailure)
            )
        ) {
            AccountDeletionAuth.Step.REAUTH_REQUIRED ->
                return Result.failure(AyerError(R.string.err_account_delete_reauth))
            AccountDeletionAuth.Step.LEFT_BEHIND ->
                // The account and its data are gone; only the credential record is left, and the
                // server already refuses sign-in for a deleted account. Recorded, not reported as
                // a failed deletion.
                authDeleteFailure?.let {
                    Log.w(
                        "AyerRepository",
                        "Account deleted; the auth record could not be removed on this device",
                        it
                    )
                }
            AccountDeletionAuth.Step.ALREADY_GONE, AccountDeletionAuth.Step.DELETED -> Unit
        }
        clearLocalSessionData()
        return Result.success(Unit)
    }

    // ---- Live stream chat & host moderation (shared Firestore channel) ----
    fun observeStreamMessages(streamId: String) = firestoreChatService.observeStreamMessages(streamId)

    fun observeStreamBlockedViewers(streamId: String) = firestoreChatService.observeStreamBlockedViewers(streamId)

    suspend fun sendStreamMessage(
        streamId: String,
        senderName: String,
        text: String,
        isGift: Boolean = false,
        giftEmoji: String? = null
    ) = firestoreChatService.sendStreamMessage(streamId, senderName, text, isGift, giftEmoji)

    suspend fun clearStreamMessages(streamId: String) = firestoreChatService.clearStreamMessages(streamId)

    suspend fun setStreamViewerBlocked(streamId: String, viewerUid: String, blocked: Boolean): Result<Unit> {
        val api = platformApi ?: return Result.failure(IllegalStateException("Backend unavailable"))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_auth_required))
        if (viewerUid.isBlank()) return Result.failure(AyerError(R.string.err_invalid_viewer_id))
        return try {
            val res = api.setStreamViewerBlocked(
                bearer,
                streamId,
                StreamViewerBlockRequestDto(viewerUid = viewerUid, blocked = blocked)
            )
            if (res.isSuccessful) {
                Result.success(Unit)
            } else {
                Result.failure(
                    IllegalStateException(
                        BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_invalid_viewer_id) }
                    )
                )
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun markNotificationAsRead(id: Long) = notificationDao.markAsRead(id)
    suspend fun markAllNotificationsAsRead() = notificationDao.markAllAsRead()
    suspend fun clearAllNotifications() = notificationDao.clearAll()
    suspend fun insertNotification(notification: AppNotification) = notificationDao.insertNotification(notification)

    fun getSubAgents(): List<SubAgentItem> = _subAgents.value

    fun getAvailableCoinPackages(): List<CoinPackage> {
        return listOf(
            CoinPackage("pkg_100", coins = 100, bonusCoins = 10, priceUsd = 0.99, productId = "ayer_coins_100"),
            CoinPackage("pkg_550", coins = 550, bonusCoins = 65, priceUsd = 4.99, isPopular = true, tag = "الأكثر طلباً", tagRes = R.string.pkg_tag_popular, productId = "ayer_coins_550"),
            CoinPackage("pkg_1200", coins = 1200, bonusCoins = 200, priceUsd = 9.99, tag = "توفير 20%", tagRes = R.string.pkg_tag_save20, productId = "ayer_coins_1200"),
            CoinPackage("pkg_3000", coins = 3000, bonusCoins = 600, priceUsd = 24.99, tag = "باقة التميز", tagRes = R.string.pkg_tag_premium, productId = "ayer_coins_3000"),
            CoinPackage("pkg_7500", coins = 7500, bonusCoins = 1800, priceUsd = 59.99, tag = "باقة كبار الشخصيات VIP", tagRes = R.string.pkg_tag_vip, productId = "ayer_coins_7500")
        )
    }

    /**
     * The live gift catalog: prices and availability are the admin panel's, so the app asks
     * the server and only falls back to this bundled list when it cannot.
     */
    suspend fun fetchGiftCatalog(): List<GiftItem> {
        val bundled = getAvailableGifts()
        val api = platformApi ?: return bundled
        val res = runCatching { api.getGiftCatalog() }.getOrNull() ?: return bundled
        if (!res.isSuccessful) return bundled
        return GiftCatalogMapper.resolveCatalog(res.body()?.gifts, bundled)
    }

    /**
     * The server's price list. The app shows these numbers instead of its own constants;
     * a null answer means the server is unreachable and the bundled constants are used.
     */
    suspend fun fetchPricing(): com.example.data.remote.ServerPricing? {
        val api = platformApi ?: return null
        val res = runCatching { api.getPricing() }.getOrNull() ?: return null
        if (!res.isSuccessful) return null
        return res.body()?.toServerPricing()
    }

    /** The public gift feed: newest public gifts across the app. */
    /**
     * The public gift feed. Null means the feed could not be read, which the caller has to tell
     * apart from a feed with nothing in it: an empty list is a quiet feed, not a failed request.
     */
    suspend fun fetchGiftFeed(limit: Int = 20, catalog: List<GiftItem> = emptyList()): List<GiftFeedRow>? {
        val api = platformApi ?: return null
        val res = runCatching { api.getGiftFeed(limit) }.getOrNull() ?: return null
        if (!res.isSuccessful) return null
        return GiftCatalogMapper.feedRows(res.body()?.gifts, catalog.ifEmpty { getAvailableGifts() })
    }

    /** A public profile's received gifts; the rank on it is the server's own computation. */
    suspend fun fetchPublicProfile(uid: String): com.example.data.remote.PublicProfileResponseDto? {
        if (uid.isBlank()) return null
        val api = platformApi ?: return null
        val bearer = getBearerHeader() ?: return null
        val res = runCatching { api.getPublicProfile(bearer, uid) }.getOrNull() ?: return null
        if (!res.isSuccessful) return null
        return res.body()
    }

    suspend fun fetchMyRank(): com.example.data.remote.RankDto? {
        val api = platformApi ?: return null
        val bearer = getBearerHeader() ?: return null
        val res = runCatching { api.getMyRank(bearer) }.getOrNull() ?: return null
        if (!res.isSuccessful) return null
        return res.body()?.rank
    }

    fun getAvailableGifts(): List<GiftItem> {
        return listOf(
            GiftItem("gift_rose", "وردة حمراء", 5, "🌹", "تأثير الورود المتطايرة", nameRes = R.string.gift_rose_name, effectRes = R.string.gift_rose_effect),
            GiftItem("gift_heart", "قلب نيون", 15, "💖", "نبضات قلب مضيئة", nameRes = R.string.gift_heart_name, effectRes = R.string.gift_heart_effect),
            GiftItem("gift_crown", "تاج الملوك", 50, "👑", "تتويج المضيف بالتاج الذهبي", nameRes = R.string.gift_crown_name, effectRes = R.string.gift_crown_effect),
            GiftItem("gift_diamond", "ماسة زرقاء", 100, "💎", "بريق الألماس الملكي", nameRes = R.string.gift_diamond_name, effectRes = R.string.gift_diamond_effect),
            GiftItem("gift_car", "سيارة رياضية", 300, "🏎️", "مرور سيارة نفاثة بالشاشة", nameRes = R.string.gift_car_name, effectRes = R.string.gift_car_effect),
            GiftItem("gift_rocket", "صاروخ الفضاء", 600, "🚀", "انطلاق صاروخ مع ألعاب نارية", nameRes = R.string.gift_rocket_name, effectRes = R.string.gift_rocket_effect)
        )
    }

    suspend fun submitUserProfileReport(report: UserProfileReport): ReportSubmissionOutcome {
        val api = platformApi
        val bearer = getBearerHeader()
        return deliverModerationReport(
            escalate = {
                if (api == null || bearer == null) {
                    false
                } else {
                    runCatching {
                        api.createReport(
                            bearer,
                            CreateReportRequestDto(
                                reportType = "USER_PROFILE",
                                targetUserId = report.targetUserId,
                                chatId = report.chatId,
                                messageId = report.messageId,
                                reason = report.reason,
                                details = report.details
                            )
                        ).isSuccessful
                    }.getOrDefault(false)
                }
            },
            persist = { firestoreChatService.submitUserProfileReport(report).isSuccess },
            // A profile report has no replay path of its own; the caller shows the failure.
            queueForReplay = { },
            recordGap = { why ->
                Log.w("AyerRepository", "profile report ${report.id} stored but not escalated: $why")
                firestoreChatService.markReportEscalationFailed(
                    reportId = report.id,
                    atMs = System.currentTimeMillis(),
                    code = ESCALATION_FAILED_CODE
                )
            }
        )
    }

    // ==========================================================
    // Phase D: LiveKit Broadcast Rooms & Matchmaking Queue
    // ==========================================================

    fun LiveStreamDto.toRoomModel(): LiveStreamRoom {
        return LiveStreamRoom(
            id = id,
            title = title,
            hostName = hostName,
            // The globe is the app's own "no country known" mark, not a country. A blank code used
            // to become "SA" here, which put a Saudi flag on a host from anywhere.
            hostCountry = hostCountry?.trim().orEmpty().ifBlank { "العالم 🌐" },
            hostCountryCode = hostCountryCode?.trim().orEmpty().ifBlank { "🌍" },
            viewersCount = viewersCount,
            category = category.ifBlank { "تعارف وسوالف" },
            isVip = isVip,
            diamondsReceived = diamondsReceived,
            agencyName = agencyName,
            isAgencyStream = isAgencyStream,
            startedAt = trustedStreamStartMillis(startedAtMs, startedAtEstimated),
            // A blank link is no link: an empty share target would render a share action that
            // sends nothing.
            shareUrl = shareUrl?.trim()?.takeIf { it.isNotBlank() },
            hostUid = hostUid,
            roomName = roomName,
            // H95: the server's own liveness travels with the room; the card draws the pill only
            // on "LIVE" and nothing at all when this is absent.
            status = status
        )
    }

    suspend fun fetchLiveStreams(category: String? = null): Result<List<LiveStreamRoom>> {
        val api = platformApi ?: return Result.success(emptyList())
        val bearer = getBearerHeader() ?: return Result.success(emptyList())
        return try {
            val res = api.listLiveStreams(bearer, category)
            if (res.isSuccessful && res.body() != null) {
                Result.success(res.body()!!.streams.map { it.toRoomModel() })
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_live_streams_fetch_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun startLiveBroadcast(
        title: String,
        category: String,
        hostName: String,
        /** Null when the host's profile carries no country; the request then carries none. */
        hostCountry: String?,
        /** Null when the host's profile carries no country code. */
        hostCountryCode: String?
    ): Result<StreamSessionResponseDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_stream_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.startLiveStream(
                bearer,
                StartStreamRequestDto(
                    title = title,
                    category = category,
                    hostName = hostName,
                    hostCountry = hostCountry,
                    hostCountryCode = hostCountryCode
                )
            )
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_live_stream_start_failed) }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun joinLiveBroadcast(streamId: String): Result<StreamSessionResponseDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_stream_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.joinLiveStream(bearer, streamId)
            if (res.isSuccessful && res.body() != null) Result.success(res.body()!!)
            else Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_live_stream_join_failed) }))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    /**
     * A fresh token for someone already watching or hosting a broadcast.
     *
     * The dedicated refresh route, `POST /api/streams/:id/token`, sits behind `streamTokenRefresh`
     * and answers 404 while that flag is off, so it is not a path the app can depend on. The join
     * route mints the same participant token - a publisher token for the host, a subscriber token
     * for a viewer, both under the same per-user budget - and it is the path that works with the
     * flags as they ship.
     *
     * The server's code comes back with a refusal. It is what tells the engine whether the
     * broadcast is over or the network broke, and a rejoin that reported the first as the second
     * would leave a viewer pressing a button that can never work.
     */
    suspend fun rejoinLiveBroadcast(streamId: String): StreamRejoinResult {
        if (streamId.isBlank()) return StreamRejoinResult.Refused(null)
        val api = platformApi ?: return StreamRejoinResult.Refused(null)
        val bearer = getBearerHeader() ?: return StreamRejoinResult.Refused(null)
        return try {
            val res = api.joinLiveStream(bearer, streamId)
            val body = res.body()
            if (res.isSuccessful && body != null) {
                val url = body.livekitUrl.orEmpty().trim()
                val token = body.token.orEmpty().trim()
                if (url.isBlank() || token.isBlank()) {
                    StreamRejoinResult.Refused(null)
                } else {
                    StreamRejoinResult.Token(url, token, body.role)
                }
            } else {
                val code = BackendPlatformApi.extractErrorInfo(res) { "" }.first
                    .trim().uppercase().ifBlank { null }
                StreamRejoinResult.Refused(code)
            }
        } catch (t: Throwable) {
            StreamRejoinResult.Refused(null)
        }
    }

    suspend fun leaveLiveBroadcast(streamId: String) {
        val api = platformApi ?: return
        val bearer = getBearerHeader() ?: return
        runCatching { api.leaveLiveStream(bearer, streamId) }
    }

    suspend fun endLiveBroadcast(streamId: String) {
        val api = platformApi ?: return
        val bearer = getBearerHeader() ?: return
        runCatching { api.endLiveStream(bearer, streamId) }
    }

    suspend fun joinMatchQueue(
        displayName: String,
        country: String,
        /** Null when the user has no country code of their own: the request then carries none. */
        countryCode: String?,
        userGender: String,
        bio: String,
        chatType: String,
        genderFilter: String,
        countryFilter: String
    ): Result<MatchJoinPollResponseDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_match_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.joinMatchQueue(
                bearer,
                JoinMatchRequestDto(
                    displayName = displayName,
                    country = country,
                    countryCode = countryCode,
                    userGender = userGender,
                    bio = bio,
                    chatType = chatType,
                    genderFilter = genderFilter,
                    countryFilter = countryFilter
                )
            )
            if (res.isSuccessful && res.body() != null) {
                val body = res.body()!!
                if (body.wallet != null) {
                    applyAuthoritativeSummary(wallet = body.wallet)
                    refreshWalletFromBackend()
                }
                Result.success(body)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_match_queue_join_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun pollMatchQueue(): Result<MatchJoinPollResponseDto> {
        val api = platformApi ?: return Result.failure(AyerError(R.string.err_match_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = api.pollMatchQueue(bearer)
            if (res.isSuccessful && res.body() != null) {
                val body = res.body()!!
                if (body.wallet != null) {
                    applyAuthoritativeSummary(wallet = body.wallet)
                    refreshWalletFromBackend()
                }
                Result.success(body)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { context.getString(R.string.err_match_queue_continue_failed) }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    suspend fun leaveMatchQueue(matchId: String? = null) {
        val api = platformApi ?: return
        val bearer = getBearerHeader() ?: return
        runCatching { api.leaveMatchQueue(bearer, LeaveMatchRequestDto(matchId)) }
    }

    // ==========================================================
    // Phase E: Firestore Friends, Privacy & Private Chat
    // ==========================================================

    fun observeFirestoreBlockedUsers(uid: String): Flow<Set<String>> =
        firestoreChatService.observeBlockedUsers(uid)

    fun observeFriends(
        uid: String,
        onSnapshot: () -> Unit = {},
        onError: (Throwable) -> Unit = {}
    ): Flow<List<com.example.data.model.FriendItem>> =
        firestoreChatService.observeFriends(uid, onSnapshot = onSnapshot, onError = onError)

    fun observePrivacySettings(uid: String): Flow<FirestoreChatService.PrivacySettingsSnapshot?> =
        firestoreChatService.observePrivacySettings(uid)

    suspend fun updatePrivacySettings(
        uid: String,
        profileVisibility: String,
        directMessagePermission: String,
        showOnlineStatus: Boolean,
        hideLocationInMatch: Boolean
    ): Result<Unit> = firestoreChatService.updatePrivacySettings(
        uid = uid,
        profileVisibility = profileVisibility,
        directMessagePermission = directMessagePermission,
        showOnlineStatus = showOnlineStatus,
        hideLocationInMatch = hideLocationInMatch
    )

    /**
     * Sends the request through the server, which writes both friend documents from the profiles.
     *
     * The rules stopped accepting a client write to either copy, so the old Firestore path would have
     * failed silently for every request. The names the caller used to pass are gone from the wire: the
     * server reads them from the profile documents, and a name a client could type was the hole.
     */
    suspend fun sendFriendRequest(targetUid: String): Result<Unit> =
        friendAction { api, bearer -> api.request(bearer, FriendTargetRequestDto(targetUid)) }

    /**
     * The server writes both copies of the friend document now, reading the accepting side's name and
     * country from the profile, so no name travels from here.
     */
    suspend fun acceptFriendRequest(targetUid: String): Result<Unit> =
        friendAction { api, bearer -> api.accept(bearer, FriendTargetRequestDto(targetUid)) }

    /** Declining a pending request and unfriending are the same two deletions, so one route covers both. */
    suspend fun rejectOrUnfriend(targetUid: String): Result<Unit> =
        friendAction { api, bearer -> api.remove(bearer, FriendTargetRequestDto(targetUid)) }

    private suspend fun <T : com.example.data.remote.FriendActionResult> friendAction(
        call: suspend (FriendsApi, String) -> retrofit2.Response<T>
    ): Result<Unit> {
        val api = friendsApi ?: return Result.failure(AyerError(R.string.err_admin_server_unavailable))
        val bearer = getBearerHeader() ?: return Result.failure(AyerError(R.string.err_login_required))
        return try {
            val res = call(api, bearer)
            if (res.isSuccessful && res.body()?.ok == true) {
                Result.success(Unit)
            } else {
                Result.failure(IllegalStateException(BackendPlatformApi.extractErrorMessage(res) { "تعذر تنفيذ طلب الصداقة" }))
            }
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    fun observePrivateChatMessages(
        myUid: String,
        friendUid: String,
        onSnapshot: () -> Unit = {},
        onError: (Throwable) -> Unit = {}
    ): Flow<List<com.example.data.model.PrivateChatMessage>> =
        firestoreChatService.observePrivateChatMessages(
            myUid,
            friendUid,
            onSnapshot = onSnapshot,
            onError = onError
        )

    suspend fun canSendDirectMessage(
        targetUid: String,
        isAcceptedFriend: Boolean,
        isSenderVerified: Boolean
    ): Result<Unit> = firestoreChatService.canSendDirectMessage(
        targetUid = targetUid,
        isAcceptedFriend = isAcceptedFriend,
        isSenderVerified = isSenderVerified
    )

    /** Chat document id shared by both participants (the sorted uid pair). */
    fun privateChatId(uid1: String, uid2: String): String = firestoreChatService.privateChatId(uid1, uid2)

    suspend fun sendPrivateMessage(
        friendUid: String,
        message: com.example.data.model.PrivateChatMessage
    ): Result<com.example.data.model.PrivateChatMessage> {
        val result = firestoreChatService.sendPrivateMessage(friendUid, message)
        if (result.isSuccess) {
            notifyPartnerOfNewMessage(friendUid, message)
        }
        return result
    }

    /**
     * Best-effort fan-out: asks the backend to send an FCM push to the chat partner
     * so a message reaches them even when their app is closed. Never fails the send itself.
     */
    private suspend fun notifyPartnerOfNewMessage(
        friendUid: String,
        message: com.example.data.model.PrivateChatMessage
    ) {
        val api = platformApi ?: return
        val senderUid = FirebaseAuth.getInstance().currentUser?.uid ?: return
        val bearer = getBearerHeader() ?: return
        runCatching {
            api.notifyChatMessage(
                bearer,
                chatPushNotifyBody(
                    senderUid = senderUid,
                    friendUid = friendUid,
                    messageId = message.id,
                    text = message.text
                )
            )
        }
    }

    suspend fun updatePrivateMessageTranslation(friendUid: String, messageId: String, translatedText: String) =
        firestoreChatService.updatePrivateMessageTranslation(friendUid, messageId, translatedText)

    suspend fun clearOwnPrivateChatMessages(friendUid: String) =
        firestoreChatService.clearOwnPrivateChatMessages(friendUid)

    /**
     * Asks the server to score a paid image this seller just uploaded.
     *
     * Called after the message and its protected document are written, because the server reads the
     * object's path from that document rather than from the request. With the moderation flag off -
     * how it ships - the decision helper answers NotAsked before the request is built, so no call
     * leaves the device and this changes nothing. The answer is a verdict, not an error: a refusal,
     * a `503` from a server whose flag is off, and a failed call all leave the message where it is.
     *
     * At the end of the class on purpose: docs cite this file by line number, and a method inserted
     * above them would move every address below it.
     */
    internal open suspend fun verifyPaidChatUpload(
        chatId: String,
        messageId: String,
        paidStoragePath: String?,
        flagEnabled: Boolean
    ): com.example.data.ChatMediaVerification.Outcome =
        com.example.data.ChatMediaVerification.verifyPaidUpload(flagEnabled, paidStoragePath) {
            val api = platformApi
                ?: return@verifyPaidUpload com.example.data.ChatMediaVerification.Answer.Failed("no backend api")
        val bearer = getBearerHeader()
                ?: return@verifyPaidUpload com.example.data.ChatMediaVerification.Answer.Failed("no bearer token")
            try {
                val res = api.postChatMediaVerify(
                    bearer,
                    com.example.data.remote.ChatMediaVerifyRequestDto(chatId = chatId, messageId = messageId)
                )
                val body = res.body()
                com.example.data.ChatMediaVerification.answerFor(res.code(), body?.error, body?.message)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                com.example.data.ChatMediaVerification.Answer.Failed(t.message ?: t::class.java.simpleName)
            }
        }
}

/**
 * The part of the earnings that cannot be withdrawn: each bucket minus the part of it the server
 * says is withdrawable, added together.
 *
 * Each difference is clamped at zero on its own, so a response that says more is withdrawable than
 * was earned in one bucket cannot cancel out a real non-withdrawable amount in the other, and the
 * result is never negative. Pure and separate from the response mapping so the arithmetic can be
 * tested without a database.
 */
internal fun nonWithdrawableEarningsTotal(
    hostEarningsCoins: Int,
    hostEarningsWithdrawableCoins: Int,
    subAgentsEarningsCoins: Int,
    subAgentsEarningsWithdrawableCoins: Int
): Int = (hostEarningsCoins - hostEarningsWithdrawableCoins).coerceAtLeast(0) +
    (subAgentsEarningsCoins - subAgentsEarningsWithdrawableCoins).coerceAtLeast(0)

/**
 * What a refused paid-media unlock means, from the body the server sent.
 *
 * The order matters. A price change is its own decision for the buyer. A stage-sequence refusal is
 * a client-side ordering mistake: it carries `chargedStages` as the count already paid, and reading
 * it as a fresh charge turns a refusal that charged nothing into "coins moved and the picture did
 * not arrive", refund affordance included. Only after those two does a non-zero charge mean the
 * server really did take coins and fail to deliver.
 */
internal fun paidMediaUnlockFailure(
    code: String,
    message: String,
    chargedStages: Int,
    chargedTotal: Int,
    priceCoins: Int,
    stagePrices: List<Int>? = null,
    nextStagePriceCoins: Int? = null,
    fallback: () -> String
): Throwable = when {
    code.equals("PRICE_CHANGED", ignoreCase = true) && priceCoins > 0 ->
        AyerRepository.PaidMediaPriceChanged(message, priceCoins)
    code.equals("STAGE_SEQUENCE", ignoreCase = true) ->
        AyerRepository.PaidMediaStageOutOfSequence(
            message, chargedStages, priceCoins, stagePrices, nextStagePriceCoins
        )
    // The seller deleted the content. Classified before the charge branches because it is a
    // different thing to tell the buyer than "you paid and nothing arrived", and because the same
    // message must never be offered for unlock again.
    code.equals("MEDIA_GONE", ignoreCase = true) ->
        AyerRepository.PaidMediaGone(message, chargedStages, chargedTotal)
    // Two shapes on the wire: a staged image reports the stage it charged, and a single-charge
    // image reports the whole price with chargedStages 0. Both mean the coins left, so both must
    // reach the buyer as a charge that landed.
    chargedStages > 0 || chargedTotal > 0 ->
        AyerRepository.PaidMediaChargeWithoutDelivery(message, chargedStages, chargedTotal)
    else -> spendFailure(code, message, fallback)

}
