package com.example.ui

import android.app.Activity
import android.app.Application
import android.media.AudioManager
import android.os.Build
import android.util.Log
import androidx.annotation.StringRes
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.R
import com.example.analytics.AnalyticsEvent
import com.example.analytics.CallDirection
import com.example.analytics.ProductAnalytics
import com.example.billing.PlayBillingManager
import com.example.calls.CallAdminAlertEntity
import com.example.calls.CallAudioFocusChange
import com.example.calls.CallAudioRouter
import com.example.calls.CallForegroundService
import com.example.calls.StreamBeatResult
import com.example.calls.StreamForegroundPolicy
import com.example.calls.StreamForegroundService
import com.example.calls.StreamHeartbeatPolicy
import com.example.calls.StreamHeartbeatSender
import com.example.calls.StreamRejoinResult
import com.example.calls.CallGovernanceConfigEntity
import com.example.calls.CallRejoinOutcome
import com.example.calls.CallGovernanceManager
import com.example.calls.CallInitiationOutcome
import com.example.calls.CallInterruptionRouting
import com.example.calls.CallLifecycleState
import com.example.calls.CallLiveKitEngine
import com.example.calls.CallMonitoringSnapshot
import com.example.calls.LiveConnectionState
import com.example.calls.CallReliabilityRuntime
import com.example.calls.CallType
import com.example.calls.FirestoreCallSignalingService
import com.example.calls.IncomingCallBus
import com.example.calls.IncomingCallInvite
import com.example.calls.InterruptionAction
import com.example.data.notifySignOutWithin
import com.example.data.local.AyerDatabase
import com.example.data.model.ActiveCallSession
import com.example.data.model.StreamViewer
import com.example.data.model.AgeVerificationSubmissionDoc
import com.example.data.model.AppNotification
import com.example.data.model.CallQualityMode
import com.example.data.model.CoinPackage
import com.example.data.model.CreatorLeaderboardItem
import com.example.data.model.DailyMissionItem
import com.example.data.model.FirestoreRandomChatMessage
import com.example.data.model.FriendItem
import com.example.data.model.FriendshipStatus
import com.example.data.model.GiftItem
import com.example.data.model.GiftSendId
import com.example.data.model.LeaderboardScope
import com.example.data.model.LeaderboardTimeframe
import com.example.data.model.LiveStreamReport
import com.example.data.model.LiveStreamRoom
import com.example.data.model.MatchCandidate
import com.example.data.model.MatchChatType
import com.example.data.model.NotificationType
import com.example.data.model.PointTransaction
import com.example.data.model.PrivateChatMessage
import com.example.data.model.ReportReasons
import com.example.data.model.StreamMessage
import com.example.data.model.UserEngagementState
import com.example.data.model.UserProfile
import com.example.data.model.effectiveAdminRole
import com.example.data.remote.SubscriptionStatusDto
import com.example.data.repository.ReportSubmissionOutcome
import com.example.data.repository.AyerRepository
import com.example.ui.locale.AppLanguage
import com.example.util.AppPreferencesStore
import com.example.util.AyerNotificationManager
import com.example.util.MediaImageHelper
import com.example.util.PAID_MEDIA_STAGES
import com.example.util.MediaRenditionHelper
import com.example.util.StorageMediaHelper
import com.example.util.FirestoreClients
import com.example.util.ModerationDisclosure
import com.example.util.PushRegistrationCleanup
import com.example.util.StreamModerationSampler
import com.example.util.authStateFlow
import com.example.calls.CallTorchController
import com.google.firebase.auth.FirebaseAuth
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import com.example.ui.screens.toLiveHostItem


/**
 * Sign-out has to outlive the screen that started it: the sequence used to be launched on
 * viewModelScope, so a ViewModel cleared before the coroutine was dispatched meant the account was
 * never actually signed out.
 */
private val signOutScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

/** One sign-out sequence at a time, however many times the button is tapped. */
private val signOutLatch = com.example.data.SignOutLatch()

/** How long the push-registration removal may take before sign-out stops waiting for it. */
private const val PUSH_CLEAR_TIMEOUT_MS = 2_000L

/** How long the server may take to confirm the sign-out before the device finishes without it. */
private const val SIGN_OUT_REVOCATION_TIMEOUT_MS = 2_000L

/** The Firestore cache delete, bounded: it scales with whatever the account cached. */
private const val FIRESTORE_RESET_TIMEOUT_MS = 5_000L

class AyerViewModel(application: Application) : AndroidViewModel(application) {
    // User-facing notices come from resources so every locale gets the same message.
    internal fun msg(@StringRes id: Int, vararg args: Any): String =
        getApplication<Application>().getString(id, *args)

    /**
     * The user-facing text for a failure: a typed [com.example.data.AyerError] becomes its
     * resource, anything else keeps the message it already carried, and a null throwable or a
     * blank message falls back to the caller's generic string.
     */
    internal fun noticeFor(error: Throwable?, @StringRes fallback: Int): String = when {
        error is com.example.data.AyerError -> msg(error.resId, *error.args.toTypedArray())
        error?.message != null -> error.message!!
        else -> msg(fallback)
    }

    /**
     * The notice for a translation that did not happen.
     *
     * Every [com.example.ai.TranslationFailure] is a different thing to tell the user, and the one
     * thing none of them may do is pass the original text off as a translation: a failed
     * translation is shown as a failure, with the reason it failed.
     */
    internal fun translationNotice(error: Throwable?, @StringRes fallback: Int): String {
        val reason = (error as? com.example.ai.TranslationException)?.reason
        val resId = when (reason) {
            com.example.ai.TranslationFailure.EMPTY_INPUT -> R.string.vm_translate_skipped_empty
            com.example.ai.TranslationFailure.CALL_FAILED -> R.string.vm_translate_failed_offline
            com.example.ai.TranslationFailure.TIMED_OUT -> R.string.vm_translate_failed_timeout
            com.example.ai.TranslationFailure.EMPTY_RESULT -> R.string.vm_translate_failed_empty_result
            com.example.ai.TranslationFailure.UNCHANGED -> R.string.vm_translate_unchanged
            null -> fallback
        }
        return msg(resId)
    }
    internal var repository: AyerRepository
    private val preferencesStore = AppPreferencesStore(application)

    val userProfile: StateFlow<UserProfile?>
    /** Reserved for payout, from the same wallet response that sets the balance. */
    val reservedPayoutCoins: StateFlow<Int>
    /** The withdrawable part of the balance, from the same wallet response. Nothing reads it yet. */
    val freeCoinsRemaining: StateFlow<Int>
    val hostEarningsWithdrawableCoins: StateFlow<Int>
    val subAgentsEarningsWithdrawableCoins: StateFlow<Int>
    /** The part of the earnings that cannot be withdrawn, from the same wallet response. */
    val nonWithdrawableEarningsCoins: StateFlow<Int>
    val transactions: StateFlow<List<PointTransaction>>
    val transactionCount: StateFlow<Int>
    val totalEarned: StateFlow<Long>
    val totalSpent: StateFlow<Long>

    /**
     * True when the ledger rows on this device are a page of the account's history rather than all
     * of it (P6-01). The screen says so instead of presenting the page's sums as lifetime figures.
     */
    val historyWindowTruncated: StateFlow<Boolean>

    /**
     * The wallet history as the screen shows it: the newest page followed by every older page the
     * user has asked for. [transactions] stays the newest page on its own, because the profile and
     * the wallet store only ever render the newest few rows.
     */
    val historyTransactions: StateFlow<List<PointTransaction>>
    val historyLoading: StateFlow<Boolean>

    /** True only when a page came back with nothing left behind it - never when a page failed. */
    val historyEndReached: StateFlow<Boolean>
    val historyLoadFailed: StateFlow<Boolean>

    private val olderHistory = MutableStateFlow<List<PointTransaction>>(emptyList())
    private val _historyLoading = MutableStateFlow(false)
    private val _historyEndReached = MutableStateFlow(false)
    private val _historyLoadFailed = MutableStateFlow(false)
    val notifications: StateFlow<List<AppNotification>>
    val unreadNotificationCount: StateFlow<Int>
    val featureFlags: StateFlow<com.example.data.remote.FeatureFlagsDto>
    /** The admin live-hosts picker. Hidden until the flag is on and a load has run. */
    private val _liveHostsState = MutableStateFlow<com.example.ui.screens.LiveHostsUiState>(
        com.example.ui.screens.LiveHostsUiState.Hidden
    )
    val liveHostsState: StateFlow<com.example.ui.screens.LiveHostsUiState> = _liveHostsState.asStateFlow()
    val engagementState: StateFlow<UserEngagementState>
    val dailyMissions: StateFlow<List<DailyMissionItem>>
    val flaggedStreamIds: StateFlow<Set<String>>
    private val _firestoreBlockedUsers = MutableStateFlow<Set<String>>(emptySet())
    val blockedUserIds: StateFlow<Set<String>>
    private val _rawFriendsList = MutableStateFlow<List<FriendItem>>(emptyList())
    val friendsList: StateFlow<List<FriendItem>>
    // Sender-side copy of paid media URIs for this session only: the image lives in the
    // protected Firestore document, so the sender's own bubble would otherwise be blank.
    private val sentPaidMediaCache = mutableMapOf<String, String>()

    private val _privateChatMessages = MutableStateFlow<Map<String, List<PrivateChatMessage>>>(emptyMap())
    val privateChatMessages = _privateChatMessages.asStateFlow()

    /** Whether the open private chat thread has loaded, is still loading, or failed to load. */
    enum class ThreadLoadState { LOADING, READY, FAILED }

    private val _privateChatLoadState = MutableStateFlow(ThreadLoadState.LOADING)
    val privateChatLoadState: StateFlow<ThreadLoadState> = _privateChatLoadState.asStateFlow()
    val subAgentsList: StateFlow<List<com.example.data.model.SubAgentItem>>
    val myPayouts: StateFlow<List<com.example.data.remote.PayoutRequestDto>>

    /** What the server says is withdrawable now, hold included. Null until it says anything. */
    val earningsAvailability: StateFlow<com.example.data.remote.EarningsAvailabilityDto?>

    private val aiTranslationService by lazy { com.example.ai.AiTranslationService() }

    internal val _adminAgeVerifications = MutableStateFlow<List<com.example.data.remote.AdminAgeVerificationItemDto>>(emptyList())
    val adminAgeVerifications: StateFlow<List<com.example.data.remote.AdminAgeVerificationItemDto>> = _adminAgeVerifications.asStateFlow()

    internal val _adminPayouts = MutableStateFlow<List<com.example.data.remote.PayoutRequestDto>>(emptyList())
    val adminPayouts: StateFlow<List<com.example.data.remote.PayoutRequestDto>> = _adminPayouts.asStateFlow()

    internal val _adminReports = MutableStateFlow<List<com.example.data.remote.ModerationReportDto>>(emptyList())
    val adminReports: StateFlow<List<com.example.data.remote.ModerationReportDto>> = _adminReports.asStateFlow()

    internal val _adminEconomyConfig = MutableStateFlow(com.example.data.remote.EconomyConfigDto())
    val adminEconomyConfig: StateFlow<com.example.data.remote.EconomyConfigDto> = _adminEconomyConfig.asStateFlow()

    internal val _myBadgeStatus = MutableStateFlow<com.example.data.remote.MyBadgeStatusDto?>(null)
    val myBadgeStatus: StateFlow<com.example.data.remote.MyBadgeStatusDto?> = _myBadgeStatus.asStateFlow()

    internal val _adminBadgeUsers = MutableStateFlow<List<com.example.data.remote.BadgeUserDto>>(emptyList())
    val adminBadgeUsers: StateFlow<List<com.example.data.remote.BadgeUserDto>> = _adminBadgeUsers.asStateFlow()

    internal val _adminBadgeLevels = MutableStateFlow<List<com.example.data.remote.BadgeLevelDto>>(emptyList())
    val adminBadgeLevels: StateFlow<List<com.example.data.remote.BadgeLevelDto>> = _adminBadgeLevels.asStateFlow()
    internal val _adminGifts = MutableStateFlow<List<com.example.data.remote.AdminGiftDto>>(emptyList())
    val adminGifts: StateFlow<List<com.example.data.remote.AdminGiftDto>> = _adminGifts.asStateFlow()

    internal val _adminHostApplications = MutableStateFlow<List<com.example.data.remote.BackendUserDto>>(emptyList())
    val adminHostApplications: StateFlow<List<com.example.data.remote.BackendUserDto>> = _adminHostApplications.asStateFlow()

    internal val _adminModerationSamples = MutableStateFlow<List<com.example.data.remote.ModerationSampleDto>>(emptyList())
    val adminModerationSamples: StateFlow<List<com.example.data.remote.ModerationSampleDto>> = _adminModerationSamples.asStateFlow()

    internal val _adminAuditLogs = MutableStateFlow<List<com.example.data.remote.AuditLogItemDto>>(emptyList())
    val adminAuditLogs: StateFlow<List<com.example.data.remote.AuditLogItemDto>> = _adminAuditLogs.asStateFlow()

    val playBillingManager: PlayBillingManager
    val playProductPrices: StateFlow<Map<String, String>>
    val isPlayBillingReady: StateFlow<Boolean>
    /** The account's VIP membership as the server reports it; null before the first refresh. */
    val subscriptionStatus: StateFlow<SubscriptionStatusDto?>
    /**
     * This account's public profile link, as the server built it. Null when the server has no public
     * address configured, and then the profile offers no QR code and no link (H57).
     */
    val profileShareUrl: StateFlow<String?>
    val subscriptionPrices: StateFlow<Map<String, String>>

    private val _currentMatchId = MutableStateFlow<String?>(null)
    val currentMatchId: StateFlow<String?> = _currentMatchId.asStateFlow()

    // The agent badge, as the server publishes it. Null until a read answers, and null for every
    // account while the agent program is off: the client never derives this from a name or a role.
    private val _myAgentBadge = MutableStateFlow<String?>(null)
    val myAgentBadge: StateFlow<String?> = _myAgentBadge.asStateFlow()

    // One entry per account whose badge has been read, keyed by uid. A missing key means "not read
    // yet", which is not the same answer as "no badge" and must not be rendered as one.
    private val _peerAgentBadges = MutableStateFlow<Map<String, String?>>(emptyMap())
    val peerAgentBadges: StateFlow<Map<String, String?>> = _peerAgentBadges.asStateFlow()

    /** What the wallet says about the agent program: whether this account may pass things on, and what it holds. */
    val agentRewards: StateFlow<com.example.data.remote.AgentRewardsDto?> get() = repository.agentRewards

    private val _firestoreMatchMessages = MutableStateFlow<List<FirestoreRandomChatMessage>>(emptyList())
    val firestoreMatchMessages: StateFlow<List<FirestoreRandomChatMessage>> = _firestoreMatchMessages.asStateFlow()
    private var firestoreChatJob: Job? = null
    private var privateChatJob: Job? = null
    private var streamChatJob: Job? = null
    private var streamBlockJob: Job? = null
    private var lastGiftMessageId: String? = null
    private var activePrivateChatFriendId: String? = null
    private var authSessionSyncJob: Job? = null
    private var friendsSyncJob: Job? = null

    /**
     * Where a call end is dispatched, and deliberately not [viewModelScope].
     *
     * The notification's hang-up button can fire after this view model is cleared, and a job
     * launched on a cancelled scope never runs: the end never reached the server and the call kept
     * billing until a server rule caught it (P6-03). A scope of its own outlives the clear, and each
     * job in it is one bounded request, so nothing is retained once it finishes. It is not cancelled
     * in [onCleared] for the same reason: a clear and a hang-up can arrive in either order.
     */
    private val callEndScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** Whether the friend list (the chat list) has loaded, is still loading, or failed to load. */
    enum class FriendsLoadState { LOADING, READY, FAILED }

    private val _friendsLoadState = MutableStateFlow(FriendsLoadState.LOADING)
    val friendsLoadState: StateFlow<FriendsLoadState> = _friendsLoadState.asStateFlow()

    /** Whether the wallet summary and the transaction history behind it have loaded. */
    enum class WalletLoadState { LOADING, READY, FAILED }

    private val _walletLoadState = MutableStateFlow(WalletLoadState.LOADING)
    val walletLoadState: StateFlow<WalletLoadState> = _walletLoadState.asStateFlow()

    /**
     * Asks the server for the wallet summary, which also refreshes the transaction history.
     * The screen needs the failure: an empty history after a failed refresh is not the same
     * thing as a user who has never moved a coin.
     */
    /**
     * Loads the next older page of the wallet history.
     *
     * Keyset paging: the boundary is the oldest loaded row's (timestamp, id), so a transaction
     * arriving mid-scroll cannot duplicate a row or skip one. A page that comes back empty is the
     * end of the history; a page that *fails* is not, because "no more history" and "that page did
     * not load" are different things to the person reading the list.
     */
    fun loadOlderTransactions() {
        if (_historyLoading.value || _historyEndReached.value) return
        if (olderHistory.value.size + transactions.value.size > transactionCount.value) {
            // The table shrank under the loaded pages (cleared history, or a different account):
            // start again from the newest page instead of paging past a row that is gone.
            olderHistory.value = emptyList()
            _historyEndReached.value = false
        }
        val oldestLoaded = olderHistory.value.lastOrNull() ?: transactions.value.lastOrNull() ?: return
        viewModelScope.launch {
            _historyLoading.value = true
            _historyLoadFailed.value = false
            repository.transactionsBefore(oldestLoaded.timestamp, oldestLoaded.id)
                .onSuccess { page ->
                    if (page.isEmpty()) {
                        _historyEndReached.value = true
                    } else {
                        olderHistory.value = olderHistory.value + page
                        val loaded = transactions.value.size + olderHistory.value.size
                        if (loaded >= transactionCount.value) _historyEndReached.value = true
                    }
                }
                .onFailure { _historyLoadFailed.value = true }
            _historyLoading.value = false
        }
    }

    fun refreshWallet() {
        viewModelScope.launch {
            val result = repository.refreshWalletFromBackend()
            _walletLoadState.value = if (result.isSuccess) WalletLoadState.READY else WalletLoadState.FAILED
        }
    }

    private val _ageVerificationSubmission = MutableStateFlow<AgeVerificationSubmissionDoc?>(null)
    val ageVerificationSubmission: StateFlow<AgeVerificationSubmissionDoc?> = _ageVerificationSubmission.asStateFlow()

    internal val _isSubmittingAgeVerification = MutableStateFlow(false)
    val isSubmittingAgeVerification: StateFlow<Boolean> = _isSubmittingAgeVerification.asStateFlow()

    internal val _ageVerificationError = MutableStateFlow<String?>(null)
    val ageVerificationError: StateFlow<String?> = _ageVerificationError.asStateFlow()

    // Account Security & Transparency State
    // The two-factor flag that used to live here was a local boolean with nothing behind it: it
    // defaulted to true, was set to true on every sign-in, and drove a switch and a green badge
    // that claimed the account was protected with a second factor. No second factor exists, so
    // the flag and the claim are gone together (H53).
    private val _lastLoginTimestamp = MutableStateFlow(msg(R.string.vm_last_login_never))
    val lastLoginTimestamp: StateFlow<String> = _lastLoginTimestamp.asStateFlow()

    private val _lastLoginIpAndDevice = MutableStateFlow(
        "${Build.MANUFACTURER.orEmpty()} ${Build.MODEL.orEmpty()} • Android ${Build.VERSION.RELEASE.orEmpty()}".trim()
    )
    val lastLoginIpAndDevice: StateFlow<String> = _lastLoginIpAndDevice.asStateFlow()

    // App Theme State (null = Follow System, true = Dark Mode, false = Light Mode)
    private val _isDarkTheme = MutableStateFlow<Boolean?>(null)
    val isDarkTheme: StateFlow<Boolean?> = _isDarkTheme.asStateFlow()

    // App Interface Language State
    private val _appLanguage = MutableStateFlow(AppLanguage.ARABIC)
    val appLanguage: StateFlow<AppLanguage> = _appLanguage.asStateFlow()

    fun setAppLanguage(language: AppLanguage) {
        _appLanguage.value = language
        viewModelScope.launch { preferencesStore.setAppLanguage(language) }
    }

    /**
     * Copy the backend may override (announcements, onboarding, legal links), with the bundled
     * string as the fallback. Screens call this instead of hardcoding the value.
     */
    fun appCopyText(key: String, fallback: String): String = repository.appCopy.text(key, fallback)

    /** The override table itself, provided to the composition so screens can read it directly. */
    val appCopy: com.example.util.AppCopyOverrides
        get() = repository.appCopy

    fun setDarkMode(enabled: Boolean?) {
        _isDarkTheme.value = enabled
        viewModelScope.launch { preferencesStore.setDarkTheme(enabled) }
    }

    fun toggleTheme(systemIsDark: Boolean = false) {
        val currentEffective = _isDarkTheme.value ?: systemIsDark
        setDarkMode(!currentEffective)
    }

    // 1-on-1 Call Session State, Governance, LiveKit SFU & Audio Routing
    private val _activeCallSession = MutableStateFlow<ActiveCallSession?>(null)
    val activeCallSession = _activeCallSession.asStateFlow()
    private var callTimerJob: Job? = null
    /** Set once per connected call, so the low-balance warning is shown a single time. */
    private var callLowBalanceWarned = false
    private var callSignalingObserverJob: Job? = null
    private var outgoingRingJob: Job? = null
    // Grace window for transient peer/room loss. Only armed when flags.graceHangup is on.
    private val peerGraceController by lazy {
        com.example.calls.CallGraceController(
            scope = viewModelScope,
            onExpire = { callId: String, reason: String ->
                if (_activeCallSession.value?.callId == callId) {
                    _uiNotice.value = msg(R.string.vm_call_ended_timeout)
                    endCallSession(targetStatus = CallLifecycleState.ENDED, reason = reason)
                }
            }
        )
    }
    private var activeFriendCallId: String? = null
    private var activeCallMaxDurationSeconds: Int = 30 * 60

    val callGovernanceManager: CallGovernanceManager
    val callMonitoringSnapshot: StateFlow<CallMonitoringSnapshot>
    val callGovernanceConfig: StateFlow<CallGovernanceConfigEntity>
    val incomingCallInvite: StateFlow<IncomingCallInvite?>

    val callLiveKitEngine: CallLiveKitEngine by lazy { CallLiveKitEngine(getApplication()) }

    /**
     * What the stream screen renders: the engine's own connection state, not a boolean the screen
     * derives from `isStreaming`. The screen used to show "connecting" whenever a stream was live
     * and no video track had arrived, which is also what a dead connection looks like, so a viewer
     * whose token expired sat there for ever with no reason and no way back.
     */
    val streamConnectionState: StateFlow<LiveConnectionState>
        get() = callLiveKitEngine.connectionState

    /**
     * The way back into a broadcast after the SDK's own reconnect gave up: a fresh participant
     * token from the join route, then a rejoin of the same room.
     *
     * The engine keeps this only while `recoveryLadder` is on, and it is the same rule that decides
     * whether a screen may offer a retry, so the card and the engine cannot disagree about whether
     * there is a way back.
     */
    private val streamRejoin: suspend (String) -> CallRejoinOutcome = { id ->
        when (val creds = repository.rejoinLiveBroadcast(id)) {
            is StreamRejoinResult.Refused -> CallRejoinOutcome.Refused(creds.code)
            is StreamRejoinResult.Token -> {
                val joined = callLiveKitEngine.reconnectRoom(
                    livekitUrl = creds.livekitUrl,
                    token = creds.token,
                    enableVideo = creds.role == "PUBLISHER"
                )
                if (joined) CallRejoinOutcome.Joined else CallRejoinOutcome.Refused(null)
            }
        }
    }

    /**
     * The screen's retry: it asks the engine, so a retry with no way back reports the reason rather
     * than failing silently, and the state the card reads is the one the attempt changed. A
     * cancellation is rethrown, not caught, so the engine's rethrow reaches the cancelled scope.
     */
    fun retryStreamConnection() {
        viewModelScope.launch { runCatching { callLiveKitEngine.retry() }.rethrowCancellation() }
    }
    // Samples the broadcaster's own video for the moderation provider. Idle unless a
    // live stream is being hosted.
    internal val streamModerationSampler by lazy { StreamModerationSampler(viewModelScope) }
    internal var streamModerationJob: Job? = null
    private val callAudioRouter: CallAudioRouter by lazy {
        CallAudioRouter(getApplication()).also { router ->
            router.onAudioFocusChange = { change -> handleCallAudioFocusChange(change) }
        }
    }

    /**
     * The mute and camera state the user had before Android took the audio path, so the call is
     * put back exactly as it was. Null means no interruption is in progress.
     */
    private var interruptedCallState: Pair<Boolean, Boolean>? = null
    private val callSignalingService: FirestoreCallSignalingService by lazy { FirestoreCallSignalingService(getApplication()) }

    val livekitLocalVideoTrack: StateFlow<io.livekit.android.room.track.VideoTrack?>
        get() = callLiveKitEngine.localVideoTrack

    val livekitRemoteVideoTrack: StateFlow<io.livekit.android.room.track.VideoTrack?>
        get() = callLiveKitEngine.remoteVideoTrack

    // Layer 1 Concurrency Guard (ViewModel level): Prevents duplicate/concurrent UI button clicks
    private val isSwitchingCamera = AtomicBoolean(false)

    // UI State for observing camera switch in progress across Compose UI
    private val _isCameraSwitchInProgress = MutableStateFlow(false)
    val isCameraSwitchInProgress: StateFlow<Boolean> = _isCameraSwitchInProgress.asStateFlow()

    fun isCameraSwitching(): Boolean = isSwitchingCamera.get()

    /** The call torch, on Android's camera service; independent of any WebRTC implementation. */
    private val callTorchController by lazy { CallTorchController(getApplication()) }

    // Active in-app heads-up notification alert for influencers
    internal val _activeInAppNotification = MutableStateFlow<AppNotification?>(null)
    val activeInAppNotification = _activeInAppNotification.asStateFlow()

    // Matching Engine State
    private val _selectedChatType = MutableStateFlow(MatchChatType.VIDEO)

    /** Once the user picks a match type themselves, the new-account default stops applying. */
    private var chatTypeChosenByUser = false
    val selectedChatType = _selectedChatType.asStateFlow()

    private val _selectedGenderFilter = MutableStateFlow("ANY") // ANY, FEMALE, MALE
    val selectedGenderFilter = _selectedGenderFilter.asStateFlow()

    private val _selectedCountryFilter = MutableStateFlow("ANY") // ANY, SA, EG, AE, GLOBAL
    val selectedCountryFilter = _selectedCountryFilter.asStateFlow()

    private val _matchingStatus = MutableStateFlow<MatchingStatus>(MatchingStatus.Idle)
    val matchingStatus = _matchingStatus.asStateFlow()

    // The charge and any refund the server reported for the match in progress. Null before a match
    // is found, and null when the server did not say - the screen then shows no money figure (H146).
    private val _matchCharge = MutableStateFlow<MatchCharge?>(null)
    val matchCharge = _matchCharge.asStateFlow()

    private val _matchChatMessages = MutableStateFlow<List<StreamMessage>>(emptyList())
    val matchChatMessages = _matchChatMessages.asStateFlow()

    // On out of the box, and remembered: the notice tells people they can turn it off, so the switch
    // must not forget on the next launch.
    private val _isTranslationEnabled = MutableStateFlow(
        com.example.ui.screens.TranslationPrefs.isEnabled(getApplication())
    )
    val isTranslationEnabled = _isTranslationEnabled.asStateFlow()

    private val _isVideoCallActive = MutableStateFlow(false)
    val isVideoCallActive = _isVideoCallActive.asStateFlow()

    private val _matchQueueSize = MutableStateFlow(0)
    val matchQueueSize = _matchQueueSize.asStateFlow()

    private val _matchWaitSeconds = MutableStateFlow(0)
    val matchWaitSeconds = _matchWaitSeconds.asStateFlow()

    private var matchPollingJob: Job? = null

    // Live Stream State
    internal val _rawLiveStreams = MutableStateFlow<List<LiveStreamRoom>>(emptyList())
    val liveStreams: StateFlow<List<LiveStreamRoom>>

    private val _activeBroadcastIsHost = MutableStateFlow(false)
    val activeBroadcastIsHost = _activeBroadcastIsHost.asStateFlow()

    private val _isBroadcastLoading = MutableStateFlow(false)
    private val _liveStreamsLoadFailed = MutableStateFlow(false)
    /** True when the last attempt to load the live list failed, so the screen can say so instead of "nothing live". */
    val liveStreamsLoadFailed: StateFlow<Boolean> = _liveStreamsLoadFailed.asStateFlow()
    val isBroadcastLoading = _isBroadcastLoading.asStateFlow()

    private val _selectedLiveStream = MutableStateFlow<LiveStreamRoom?>(null)
    val selectedLiveStream = _selectedLiveStream.asStateFlow()

    internal val _streamMessages = MutableStateFlow<List<StreamMessage>>(emptyList())
    val streamMessages = _streamMessages.asStateFlow()

    // Live Stream Creator Moderation Dashboard State
    // Keyed on uid, not on the display name: a name is not an identity, and two viewers can share
    // one (H81). The name is carried only so the host's list stays readable.
    private val _streamBlockedViewers = MutableStateFlow<List<StreamViewer>>(emptyList())
    val streamBlockedViewers = _streamBlockedViewers.asStateFlow()

    internal val _streamRestrictedKeywords = MutableStateFlow<Set<String>>(emptySet())
    val streamRestrictedKeywords = _streamRestrictedKeywords.asStateFlow()

    private val _activeStreamViewers = MutableStateFlow<List<StreamViewer>>(emptyList())
    val activeStreamViewers = _activeStreamViewers.asStateFlow()

    private val _activeGiftEffect = MutableStateFlow<GiftItem?>(null)
    val activeGiftEffect = _activeGiftEffect.asStateFlow()

    /**
     * Plays one gift, and clears it only if it is still the gift on screen (H98).
     *
     * Each send gets its own [GiftItem.sendId], because the overlay keys the sound and the confetti
     * on identity: with a constant id a second gift inside three seconds was silent and got no
     * burst, and the first send's timer cleared the second one early.
     */
    private fun playGiftEffect(gift: GiftItem) {
        val sendId = GiftSendId.next()
        _activeGiftEffect.value = gift.copy(sendId = sendId)
        viewModelScope.launch {
            delay(3000)
            if (_activeGiftEffect.value?.sendId == sendId) {
                _activeGiftEffect.value = null
            }
        }
    }

    // The gift catalog is the server's (admin-priced); the bundled list is the offline fallback.
    // It starts empty because `repository` is only built in `init`; `getGifts()` falls back to
    // the bundled list until the first server answer lands.
    private val _giftCatalog = MutableStateFlow<List<GiftItem>>(emptyList())
    val giftCatalog = _giftCatalog.asStateFlow()

    // The account's rank, computed by the server from purchases, spending and activity.
    // Profile boost: the one product that sells attention. The expiry is the server's, and the
    // match queue reads the same number, so the app never promises a boost it did not buy.
    private val _boostedUntilMs = MutableStateFlow(0L)
    val boostedUntilMs = _boostedUntilMs.asStateFlow()

    private val _boostPriceCoins = MutableStateFlow(100)
    val boostPriceCoins = _boostPriceCoins.asStateFlow()

    fun refreshBoostStatus() {
        viewModelScope.launch {
            val status = repository.fetchBoostStatus() ?: return@launch
            _boostedUntilMs.value = status.boostedUntilMs
            if (status.coinsCost > 0) _boostPriceCoins.value = status.coinsCost
        }
    }

    // A second tap while a request is pending would carry a fresh idempotency key, so the
    // server would see a second real purchase. Each action admits one request at a time. The
    // gate is entered inside the coroutine so a launch that is cancelled before it starts
    // cannot leave it held.
    private val boostInFlight = com.example.util.InFlightGate()
    private val giftInFlight = com.example.util.InFlightGate()
    // One recovery read at a time: opening a second chat while the first answer is in flight must
    // not stack requests that write the same record.
    private val paidMediaRecoveryInFlight = com.example.util.InFlightGate()

    /** Test seam for the boost request. The app always goes through the repository. */
    @androidx.annotation.VisibleForTesting
    internal var boostPurchaseCall: (suspend (Int) -> Result<Long>)? = null

    /** Test seam for the gift request. The app always goes through the repository. */
    @androidx.annotation.VisibleForTesting
    internal var giftSendCall: (suspend (GiftItem) -> com.example.data.repository.AyerRepository.GiftSendResult)? = null

    /**
     * Test seam: the name the gift line will post under, read from the buyer's own profile document.
     * Null means the document carries no name, and then the gift is refused before any coins move.
     */
    internal var giftSenderNameCall: (suspend () -> String?)? = null

    /** Test seam for the paid-media unlock call. Null uses the repository. */
    @androidx.annotation.VisibleForTesting
    internal var unlockCall: (suspend (String, String, Int?, Int) -> Result<AyerRepository.PaidMediaStageContract>)? = null

    /** Test seam for the server read that rebuilds the paid-media debt record. Null uses the repository. */
    @androidx.annotation.VisibleForTesting
    internal var paidMediaRecoveryCall: (suspend () -> Result<List<AyerRepository.PaidMediaChargedPurchase>>)? = null

    /** Test seam for the authoritative wallet refresh. Null uses the repository. */
    @androidx.annotation.VisibleForTesting
    internal var walletRefreshCall: (suspend () -> Unit)? = null

    /**
     * Test seam for the paid-media flag. The server publishes it, so a unit test has no way to turn
     * it on; null keeps the published value.
     */
    @androidx.annotation.VisibleForTesting
    internal var paidMediaEnabledForTesting: Boolean? = null

    fun buyProfileBoost() {
        val price = _boostPriceCoins.value
        viewModelScope.launch {
            if (!boostInFlight.tryEnter()) return@launch
            val res = try {
                boostPurchaseCall?.invoke(price) ?: repository.purchaseProfileBoost(price)
            } finally {
                boostInFlight.exit()
            }
            res.fold(
                onSuccess = { until ->
                    _boostedUntilMs.value = until
                    _uiNotice.value = msg(R.string.vm_boost_activated)
                },
                onFailure = { err ->
                    showSpendFailure(err, R.string.vm_boost_failed, price)
                }
            )
        }
    }

    private val _myRank = MutableStateFlow<com.example.data.remote.RankDto?>(null)
    val myRank = _myRank.asStateFlow()

    // The public gift feed and the gifts this account received. Both are public data on the
    // server; nothing here is private to the two people in a gift.
    private val _pricingLoadFailed = MutableStateFlow(false)
    /** True when the server price list could not be read, so the store is showing bundled prices. */
    val pricingLoadFailed: StateFlow<Boolean> = _pricingLoadFailed.asStateFlow()

    private val _giftFeed = MutableStateFlow<List<com.example.data.repository.GiftFeedRow>>(emptyList())
    private val _giftFeedLoadFailed = MutableStateFlow(false)
    /** True when the public gift feed could not be read, so the strip can say so instead of vanishing. */
    val giftFeedLoadFailed: StateFlow<Boolean> = _giftFeedLoadFailed.asStateFlow()
    val giftFeed = _giftFeed.asStateFlow()

    private val _myReceivedGifts = MutableStateFlow<List<com.example.data.repository.GiftReceivedRow>>(emptyList())
    val myReceivedGifts = _myReceivedGifts.asStateFlow()

    private val _myReceivedGiftCount = MutableStateFlow(0)
    val myReceivedGiftCount = _myReceivedGiftCount.asStateFlow()

    // The server's price list. The UI shows these numbers; the constants above are the
    // offline fallback only, so a display price cannot drift from a charged one.
    private val _serverPricing = MutableStateFlow<com.example.data.remote.ServerPricing?>(null)
    val serverPricing = _serverPricing.asStateFlow()

    // Alert & Snackbar state
    internal val _uiNotice = MutableStateFlow<String?>(null)
    val uiNotice = _uiNotice.asStateFlow()

    /**
     * A moment where the balance is short. The message used to end the flow: the user saw a
     * notice and had no way to buy the coins the action needed. The prompt carries the same
     * words plus a store button.
     */
    data class InsufficientCoinsPrompt(val message: String, val needed: Int, val balance: Int)

    private val _insufficientCoinsPrompt = MutableStateFlow<InsufficientCoinsPrompt?>(null)
    val insufficientCoinsPrompt = _insufficientCoinsPrompt.asStateFlow()

    fun dismissInsufficientCoinsPrompt() {
        _insufficientCoinsPrompt.value = null
    }

    /**
     * A refused spend, shown the way the balance allows: a short balance opens the "add coins" prompt
     * that leads to the store, anything else is a notice with the server's own sentence.
     */
    private fun showSpendFailure(error: Throwable?, fallbackRes: Int, needed: Int) {
        if (error is com.example.data.InsufficientCoinsException) {
            promptInsufficientCoins(noticeFor(error, fallbackRes), needed)
        } else {
            _uiNotice.value = noticeFor(error, fallbackRes)
        }
    }

    private fun promptInsufficientCoins(message: String, needed: Int) {
        _insufficientCoinsPrompt.value = InsufficientCoinsPrompt(
            message = message,
            needed = needed,
            balance = userProfile.value?.pointsBalance ?: 0
        )
    }

    // Google Play In-App Review / Rate Us State
    private val _showRateUsDialog = MutableStateFlow(false)
    val showRateUsDialog = _showRateUsDialog.asStateFlow()

    private val _completedMissionsClaimCount = MutableStateFlow(0)
    val completedMissionsClaimCount = _completedMissionsClaimCount.asStateFlow()

    // Firebase Auth State
    internal val auth: FirebaseAuth? = try {
        FirebaseAuth.getInstance()
    } catch (e: Exception) {
        null
    }
    private val _isUserLoggedIn = MutableStateFlow(auth?.currentUser != null)
    val isUserLoggedIn = _isUserLoggedIn.asStateFlow()

    private var candidateIndex = 0

    /**
     * When this device started the broadcast it is hosting, in epoch millis, or 0 when it is not
     * hosting one. Used only to report how long the stream lasted; nothing about the stream itself
     * reads it.
     */
    private var hostedStreamStartedAtMs = 0L

    /**
     * The person's own analytics switch, as the privacy settings show it.
     *
     * It reflects the choice, not whether anything is actually being collected: collection also
     * needs the server's flag, and a switch that went dark because the owner had not turned the
     * feature on would read as "you cannot choose". Off here means the app sends nothing whatever
     * the server says, which is the promise the row makes (docs/PRODUCT_ANALYTICS.md).
     */
    private val _analyticsSharingEnabled = MutableStateFlow(!ProductAnalytics.isOptedOut())
    val analyticsSharingEnabled = _analyticsSharingEnabled.asStateFlow()

    /**
     * Records the person's choice and applies it at once. [ProductAnalytics.setOptOut] switches
     * collection off in the same call, so an opt-out does not wait for a restart.
     */
    fun setAnalyticsSharing(enabled: Boolean) {
        ProductAnalytics.setOptOut(!enabled)
        _analyticsSharingEnabled.value = !ProductAnalytics.isOptedOut()
    }

    init {
        val db = AyerDatabase.getDatabase(application)
        repository = AyerRepository(
            application,
            db.userDao(),
            db.transactionDao(),
            db.notificationDao(),
            db.pendingWriteDao(),
            db.callDao()
        )
        featureFlags = repository.featureFlags
        // A session the server no longer accepts ends here, through the same sign-out sequence the
        // person would run, so the stored session, the cached profile and the credentials all go.
        // The login screen then signs in again on its own, unless the guard has seen this twice in
        // a row - which is why the guard lives in SessionRevocationState and not in this ViewModel.
        viewModelScope.launch {
            // Only a refusal that happens while this screen is up. A StateFlow replays its current
            // value to a new collector, and this ViewModel is built again right after every
            // sign-out, so reacting to the value alone would sign the person out for ever.
            val alreadyHandled = com.example.data.SessionRevocationState.revocations.value
            com.example.data.SessionRevocationState.revocations.collect { seen ->
                if (seen > alreadyHandled) logoutUser(null)
            }
        }
        // The catalog is admin-priced and the rank is server-computed, so both are fetched
        // once the app has a session; until then the bundled catalog is what renders.

        lateinit var billingRef: PlayBillingManager
        billingRef = PlayBillingManager(
            context = application,
            onVerifiedPurchaseReady = { productId, purchaseToken, orderId ->
                viewModelScope.launch {
                    val res = repository.verifyAndCreditPlayPurchase(productId, purchaseToken, orderId)
                    if (res.isSuccess) {
                        billingRef.consumeVerifiedPurchase(purchaseToken)
                        val credit = res.getOrNull()
                        val credited = credit?.creditedCoins ?: 0
                        val bonus = credit?.firstPurchaseBonusCoins ?: 0
                        val debtSettled = credit?.debtSettled ?: 0
                        // The server verified the receipt and credited the coins, which is the only
                        // honest moment a sale exists. `alreadyCredited` marks the replay of a token
                        // that was credited before, which is not a second sale.
                        ProductAnalytics.track(
                            AnalyticsEvent.CoinPackPurchaseCompleted(
                                packId = productId,
                                coins = credited,
                                alreadyCredited = credit?.alreadyCredited == true
                            )
                        )
                        _uiNotice.value = when (
                            com.example.ui.screens.playCreditNotice(
                                creditedCoins = credited,
                                firstPurchaseBonusCoins = bonus,
                                alreadyCredited = credit?.alreadyCredited == true,
                                duplicate = credit?.duplicate == true,
                                debtSettled = debtSettled
                            )
                        ) {
                            com.example.ui.screens.PlayCreditNotice.ALREADY_CREDITED ->
                                msg(R.string.vm_play_verify_already_credited)
                            com.example.ui.screens.PlayCreditNotice.DEBT_SETTLED ->
                                msg(R.string.vm_play_verify_debt_settled, credited, debtSettled)
                            com.example.ui.screens.PlayCreditNotice.BONUS ->
                                msg(R.string.vm_play_verify_bonus, credited, bonus)
                            com.example.ui.screens.PlayCreditNotice.ADDED ->
                                msg(R.string.vm_play_verify_added, credited)
                            com.example.ui.screens.PlayCreditNotice.NOTHING_ADDED ->
                                msg(R.string.vm_play_verify_nothing_added)
                        }
                    } else {
                        _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_purchase_confirm_failed)
                    }
                }
            },
            onBillingError = { message ->
                _uiNotice.value = message
            },
            onVerifiedSubscriptionReady = { productId, purchaseToken, orderId ->
                viewModelScope.launch {
                    val res = repository.verifyPlaySubscription(productId, purchaseToken, orderId)
                    val grant = res.getOrNull()
                    _uiNotice.value = when {
                        res.isFailure || grant == null ->
                            noticeFor(res.exceptionOrNull(), R.string.vm_subscription_confirm_failed)
                        grant.active ->
                            msg(R.string.vm_vip_granted, grant.creditedCoins)
                        else ->
                            msg(R.string.vm_subscription_play_pending)
                    }
                    // The server puts vipActive and broadcastLevel on the account's claims at this
                    // moment. A cached ID token keeps the claims it was minted with until it
                    // expires, so without this the VIP chip stays dark for up to an hour after a
                    // successful purchase. A failed refresh costs the badge, not the membership,
                    // so it is not surfaced as a purchase failure.
                    if (res.isSuccess && grant != null) {
                        runCatching { auth?.currentUser?.getIdToken(true)?.await() }
                    }
                }
            }
        )
        playBillingManager = billingRef
        playProductPrices = playBillingManager.formattedPrices
        isPlayBillingReady = playBillingManager.isBillingReady
        subscriptionStatus = repository.subscriptionStatus
        profileShareUrl = repository.profileShareUrl
        subscriptionPrices = playBillingManager.subscriptionPrices
        blockedUserIds = combine(repository.blockedUserIds, _firestoreBlockedUsers) { a, b -> a + b }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())
        subAgentsList = repository.subAgents
        myPayouts = repository.myPayouts
        earningsAvailability = repository.earningsAvailability

        callGovernanceManager = CallGovernanceManager(
            callDao = db.callDao(),
            notificationDao = db.notificationDao(),
            authTokenProvider = {
                try {
                    auth?.currentUser?.getIdToken(false)?.await()?.token
                } catch (_: Throwable) {
                    null
                }
            },
            onCriticalAdminAlert = { alert ->
                AyerNotificationManager.sendCallAdminAlertNotification(
                    context = application,
                    title = alert.title,
                    message = alert.message
                )
            }
        )

        callMonitoringSnapshot = callGovernanceManager.observeMonitoringSnapshot().stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            CallMonitoringSnapshot()
        )

        callGovernanceConfig = callGovernanceManager.observeGovernanceConfig().stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            CallGovernanceConfigEntity()
        )

        val firestoreIncomingFlow = callSignalingService.observeIncomingCallsForUser(
            auth?.currentUser?.uid ?: ""
        )
        incomingCallInvite = combine(
            IncomingCallBus.pendingInvite,
            firestoreIncomingFlow
        ) { pushInvite, fsInvite ->
            pushInvite ?: fsInvite
        }.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            null
        )

        // A call the server ends on its own says why. The caller who ran out of coins gets the
        // reason and the store, instead of a silent end.
        viewModelScope.launch {
            IncomingCallBus.callEnded.collect { event ->
                if (event == null) return@collect
                IncomingCallBus.consumeCallEnded()
                val session = _activeCallSession.value
                // Ignore the push for a call this screen is not in. A null session is fine: the
                // room may already have dropped, and the caller still needs the reason.
                if (session != null && session.callId != event.callId) return@collect
                val outOfCoins = event.reason.equals("OUT_OF_COINS", ignoreCase = true)
                if (outOfCoins) {
                    // 0 means "no figure": the prompt then shows the balance without inventing a
                    // price per minute (H158).
                    promptInsufficientCoins(
                        msg(R.string.vm_call_ended_low_balance),
                        callCoinsPerMinute() ?: 0
                    )
                }
                if (session != null) {
                    endCallSession(
                        targetStatus = CallLifecycleState.ENDED,
                        reason = if (outOfCoins) "OUT_OF_COINS" else event.reason.ifBlank { "SERVER_ENDED" }
                    )
                }
            }
        }

        // Initialize OS notification channel
        AyerNotificationManager.initNotificationChannels(application)
        AyerNotificationManager.observeAuthState(application)

        userProfile = repository.userProfile.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            UserProfile()
        )
        reservedPayoutCoins = repository.reservedPayoutCoins.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0
        )
        freeCoinsRemaining = repository.freeCoinsRemaining.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0
        )
        hostEarningsWithdrawableCoins = repository.hostEarningsWithdrawableCoins.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0
        )
        subAgentsEarningsWithdrawableCoins = repository.subAgentsEarningsWithdrawableCoins.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0
        )
        nonWithdrawableEarningsCoins = repository.nonWithdrawableEarningsCoins.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0
        )

        // Runs after `userProfile` exists: the gift refresh reads the account's uid.
        viewModelScope.launch { refreshGiftCatalogAndRank() }

        // A brand-new account opens on the cheapest match type. VIDEO was the default, so the
        // cheapest way to try the product (a 1-coin TEXT match) was never the one shown first.
        viewModelScope.launch {
            val profile = userProfile.first() ?: return@launch
            if (!chatTypeChosenByUser && profile.uid.isNotBlank() && profile.totalPointsSpent <= 0) {
                _selectedChatType.value = MatchChatType.TEXT
            }
        }

        transactions = repository.transactions.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            emptyList()
        )

        transactionCount = repository.transactionCount.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0
        )

        totalEarned = repository.totalEarned.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0L
        )

        totalSpent = repository.totalSpent.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0L
        )

        historyWindowTruncated = repository.historyWindowTruncated

        historyTransactions = combine(transactions, olderHistory, transactionCount) { newest, older, total ->
            // If the table now holds fewer rows than were loaded, the loaded pages describe a
            // dataset that no longer exists - the history was cleared, or another account signed
            // in. Showing them would put someone else's transactions under this user's list.
            val loaded = if (newest.size + older.size > total) emptyList() else older
            // The id set guards the boundary: a transaction that lands while a page is in flight
            // can be in the newest page and in the page that was asked for at the same time.
            val seen = HashSet<Long>(newest.size + loaded.size)
            (newest + loaded).filter { seen.add(it.id) }
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

        historyLoading = _historyLoading
        historyEndReached = _historyEndReached
        historyLoadFailed = _historyLoadFailed

        notifications = repository.notifications.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            emptyList()
        )

        unreadNotificationCount = repository.unreadNotificationCount.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            0
        )

        engagementState = repository.engagementState.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            UserEngagementState()
        )

        dailyMissions = repository.dailyMissions.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            emptyList()
        )

        flaggedStreamIds = repository.flaggedStreamIds.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            emptySet()
        )

        liveStreams = combine(_rawLiveStreams, blockedUserIds, flaggedStreamIds) { list, blocked, flagged ->
            list.filter { it.hostUid !in blocked && it.id !in flagged }
        }.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            emptyList()
        )

        friendsList = combine(_rawFriendsList, blockedUserIds) { list, blocked ->
            list.filter { it.id !in blocked && it.status != FriendshipStatus.BLOCKED }
        }.stateIn(
            viewModelScope,
            SharingStarted.WhileSubscribed(5000),
            emptyList()
        )

        viewModelScope.launch {
            preferencesStore.darkThemeFlow.collect { stored ->
                _isDarkTheme.value = stored
            }
        }
        viewModelScope.launch {
            var copyLang: String? = null
            preferencesStore.appLanguageFlow.collect { lang ->
                _appLanguage.value = lang
                // The copy table is per language, so a language change needs its own fetch.
                // One fetch per distinct language keeps the flow's re-emissions off the network.
                if (copyLang != lang.code) {
                    copyLang = lang.code
                    repository.refreshAppCopy(lang.code)
                }
            }
        }

        viewModelScope.launch {
            callGovernanceManager.ensureDefaultConfig()
            repository.refreshFeatureFlags()
            // Replays anything a previous session could not send, if the queue flag is on.
            repository.drainOfflineQueue()
            com.example.calls.CallReliabilityRuntime.userId = currentUserUid().ifBlank { null }
            repository.refreshCallReliability()
        }

        val firebaseAuth = auth
        if (firebaseAuth != null) {
            viewModelScope.launch {
                firebaseAuth.authStateFlow().collect { firebaseUser ->
                    _isUserLoggedIn.value = firebaseUser != null
                    authSessionSyncJob?.cancel()
                    friendsSyncJob?.cancel()
                    if (firebaseUser != null) {
                        val lastSignInMs = firebaseUser.metadata?.lastSignInTimestamp
                        _lastLoginTimestamp.value = if (lastSignInMs != null && lastSignInMs > 0L) {
                            SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault()).format(Date(lastSignInMs))
                        } else {
                            msg(R.string.vm_auth_session_active)
                        }
                        authSessionSyncJob = launch {
                            repository.syncAuthenticatedUser(firebaseUser)
                            // The ONLY reader of repository.syncNotice. A first-sync failure whose code the
                            // account mapping has no state for is reported through it; a second call
                            // site of syncAuthenticatedUser that does not read it goes silent again.
                            repository.syncNotice.value?.let { notice ->
                                _uiNotice.value = notice
                                repository.clearSyncNotice()
                            }
                            // An offer addressed to this account is said out loud once, at sign-in,
                            // through the banner the app already shows for its own notices. The card
                            // on the agency screen is where it is answered; this is how the person
                            // finds out there is one.
                            repository.myAgencyInvites.value.firstOrNull()?.let { offer ->
                                _activeInAppNotification.value = AppNotification(
                                    title = msg(R.string.notif_agency_invite_title),
                                    message = msg(R.string.notif_agency_invite_body, offer.commissionPercent ?: 0),
                                    type = NotificationType.SYSTEM_ALERT
                                )
                            }
                            launch {
                                repository.observeRemoteUserDoc(firebaseUser.uid).collect { remoteDoc ->
                                    if (remoteDoc != null) {
                                        repository.applyRemoteUserSnapshot(remoteDoc)
                                    }
                                }
                            }
                            launch {
                                repository.observeAgeVerification(firebaseUser.uid).collect { sub ->
                                    _ageVerificationSubmission.value = sub
                                }
                            }
                            launch {
                                repository.observeFirestoreBlockedUsers(firebaseUser.uid).collect { blocked ->
                                    _firestoreBlockedUsers.value = blocked
                                }
                            }
                            startFriendsSync(firebaseUser.uid)
                            launch {
                                repository.observePrivacySettings(firebaseUser.uid).collect { snap ->
                                    if (snap != null) {
                                        runCatching {
                                            _profileVisibility.value = com.example.data.model.ProfileVisibilityOption.valueOf(snap.profileVisibility)
                                        }
                                        // parseOrNull, not valueOf: valueOf throws on a stored value
                                        // that is not one of the four, and the runCatching here
                                        // swallowed the throw, so the toggle kept whatever it already
                                        // showed. storedDirectMessagePermission decides what it shows.
                                        _directMessagePermission.value =
                                            com.example.data.model.storedDirectMessagePermission(snap.directMessagePermission)
                                        _showOnlineStatus.value = snap.showOnlineStatus
                                        _hideLocationInMatch.value = snap.hideLocationInMatch
                                    }
                                }
                            }
                        }
                    } else {
                        _ageVerificationSubmission.value = null
                        _rawFriendsList.value = emptyList()
                        _friendsLoadState.value = FriendsLoadState.LOADING
                        _firestoreBlockedUsers.value = emptySet()
                        _lastLoginTimestamp.value = msg(R.string.vm_last_login_never)
                    }
                }
            }
        }
    }

    /**
     * Opens (or reopens) the friends listener, which is the chat list. A failed read leaves the
     * list empty, so the failure is recorded and the screen offers a retry instead of saying the
     * user has no friends.
     */
    private fun startFriendsSync(uid: String) {
        friendsSyncJob?.cancel()
        _friendsLoadState.value = FriendsLoadState.LOADING
        friendsSyncJob = viewModelScope.launch {
            repository.observeFriends(
                uid,
                onSnapshot = { _friendsLoadState.value = FriendsLoadState.READY },
                onError = { _friendsLoadState.value = FriendsLoadState.FAILED }
            ).collect { friends ->
                _rawFriendsList.value = friends
                if (_friendsLoadState.value != FriendsLoadState.READY) {
                    _friendsLoadState.value = FriendsLoadState.READY
                }
            }
        }
    }

    /** Retry for the chat list after a failed read. */
    fun retryFriendsSync() {
        val uid = auth?.currentUser?.uid?.takeIf { it.isNotBlank() }
            ?: userProfile.value?.uid.orEmpty()
        if (uid.isNotBlank()) startFriendsSync(uid)
    }

    fun startObservingFirestoreMatchMessages(matchId: String) {
        firestoreChatJob?.cancel()
        _currentMatchId.value = matchId
        firestoreChatJob = viewModelScope.launch {
            val myUid = currentCallActorId()
            repository.observeFirestoreMatchMessages(matchId).collect { messages ->
                val enriched = if (_isTranslationEnabled.value) {
                    val targetLang = if (_appLanguage.value == AppLanguage.ARABIC) "Arabic" else "English"
                    // One failure notice per batch, not per message: a model outage would otherwise
                    // replace the chat with a wall of identical toasts.
                    var failedOnce: Throwable? = null
                    val mapped = messages.map { msg ->
                        if (msg.senderId != myUid && msg.translatedText.isNullOrBlank()) {
                            val result = aiTranslationService.translateText(msg.text, targetLang)
                            val translated = result.getOrNull()
                            if (!translated.isNullOrBlank()) {
                                msg.copy(translatedText = translated)
                            } else {
                                if (failedOnce == null) failedOnce = result.exceptionOrNull()
                                msg
                            }
                        } else {
                            msg
                        }
                    }
                    failedOnce?.let { _uiNotice.value = translationNotice(it, R.string.vm_message_translate_failed) }
                    mapped
                } else {
                    messages
                }
                _firestoreMatchMessages.value = enriched
            }
        }
    }

    fun claimEngagementReward() {
        if (!featureFlags.value.missionRewardsEnabled) {
            _uiNotice.value = msg(R.string.vm_missions_paused)
            return
        }
        viewModelScope.launch {
            val success = repository.claimDailyMilestoneReward()
            _uiNotice.value = if (success) {
                msg(R.string.vm_daily_missions_reward)
            } else {
                // claimDailyMilestoneReward answers false for one reason and one only: server-side
                // milestone minting is off (WP-1 A1), so nothing was counted and nothing was
                // credited. The "you need 100 points" notice this used to show told the user they
                // were short of a threshold the app never checked, while the card above the button
                // said the rewards are paused. Unavailable is the honest answer.
                msg(R.string.vm_missions_paused)
            }
        }
    }

    fun recordStreamWatchEngagement(minutes: Int = 5) {
        viewModelScope.launch {
            repository.recordStreamWatchEngagement(minutes)
        }
    }

    fun updateAccountSettings(
        name: String,
        bio: String,
        country: String,
        phoneNumber: String,
        avatarResId: Int = com.example.R.drawable.img_user_avatar,
        avatarCustomUri: String? = null, gender: String?
    ) {
        viewModelScope.launch {
            _uiNotice.value = repository.updateAccountSettings(name, bio, country, phoneNumber, avatarResId, avatarCustomUri, gender)
                .fold({ msg(R.string.vm_profile_updated) }, { noticeFor(it, R.string.vm_profile_save_failed) })
        }
    }

    /**
     * The price of one match. The server prices and charges it; this only displays it, so it
     * asks the server's table first and falls back to the bundled constants when offline.
     */
    fun calculateMatchCost(): Int? = matchCostFor(_selectedChatType.value)

    /**
     * The price of one match of [chatType] with the filters that are on right now. The deck prices
     * three different buttons and two of them do not use the selected type, so the price has to be
     * askable per type - a card that shows a hardcoded number is a price the server never charges.
     */
    fun matchCostFor(chatType: MatchChatType): Int? {
        val hasGender = _selectedGenderFilter.value != "ANY"
        val hasCountry = _selectedCountryFilter.value != "ANY"
        // Only the server's table. There is no bundled fallback and no literal surcharge: a number
        // this app worked out is a price the server will not charge (H158).
        return _serverPricing.value?.matchCost(chatType.code, hasGender, hasCountry)
    }

    /**
     * What one filter adds, as the server publishes it, or null when it publishes none. The screen
     * shows the surcharge beside a filter only when there is a published figure (H158).
     */
    fun matchFilterSurcharge(): Int? = _serverPricing.value?.matchFilterSurcharge?.takeIf { it > 0 }

    /** Coins per started call minute as the server bills it, or null when it has published none. */
    fun callCoinsPerMinute(): Int? = _serverPricing.value?.callCoinsPerMinute

    /**
     * Coins per US dollar, as the server prices payouts (`coinsPerUsd` in `GET /api/pricing`).
     *
     * Null until the server has answered, and null when it answers without a usable rate: a screen
     * that cannot know the rate shows no dollar figure rather than an invented one.
     */
    fun coinsPerUsd(): Int? = _serverPricing.value?.coinsPerUsd

    fun setChatTypeFilter(chatType: MatchChatType) {
        chatTypeChosenByUser = true
        _selectedChatType.value = chatType
    }

    fun setGenderFilter(gender: String) {
        _selectedGenderFilter.value = gender
    }

    fun setCountryFilter(country: String) {
        _selectedCountryFilter.value = country
    }

    fun toggleTranslation() {
        val next = !_isTranslationEnabled.value
        _isTranslationEnabled.value = next
        com.example.ui.screens.TranslationPrefs.setEnabled(getApplication(), next)
    }

    fun startRandomMatch() {
        val cost = calculateMatchCost()
        val currentBalance = userProfile.value?.pointsBalance ?: 0
        // The pre-check runs only against a price the server published. With no published price
        // there is nothing honest to compare the balance to, and the server refuses a short one.
        if (cost != null && currentBalance < cost) {
            promptInsufficientCoins(msg(R.string.vm_match_insufficient_coins, cost), cost)
            return
        }
        matchPollingJob?.cancel()
        _matchingStatus.value = MatchingStatus.Searching
        _matchCharge.value = null
        _isVideoCallActive.value = false
        _matchChatMessages.value = emptyList()
        _matchWaitSeconds.value = 0

        val profile = userProfile.value
        val displayName = profile?.name?.ifBlank { msg(R.string.vm_default_user_name) } ?: msg(R.string.vm_default_user_name)
        val country = if (_hideLocationInMatch.value) "" else profile?.country.orEmpty()
        // "SA" while the user has chosen to hide their location: that is the deliberate decoy this
        // switch exists for. Otherwise the user's own code, and null when there is none - the
        // default used to be "SA", which put a Saudi flag on users who never set a country.
        val countryCode = if (_hideLocationInMatch.value) "SA" else profile?.countryCode?.takeIf { it.isNotBlank() }
        val userGender = profile?.gender?.ifBlank { "ANY" } ?: "ANY"
        val chatType = _selectedChatType.value
        val genderFilter = _selectedGenderFilter.value
        val countryFilter = _selectedCountryFilter.value

        matchPollingJob = viewModelScope.launch {
            val joinRes = repository.joinMatchQueue(
                displayName = displayName,
                country = country,
                countryCode = countryCode,
                userGender = userGender,
                bio = profile?.bio.orEmpty(),
                chatType = chatType.code,
                genderFilter = genderFilter,
                countryFilter = countryFilter
            )
            joinRes.fold(
                onSuccess = { initial ->
                    if (initial.status == "MATCHED") {
                        onMatchFoundFromServer(initial)
                    } else {
                        _matchQueueSize.value = initial.queueSize
                        _matchWaitSeconds.value = initial.waitSeconds
                        var consecutiveFailures = 0
                        while (_matchingStatus.value is MatchingStatus.Searching) {
                            delay(MatchPollSchedule.intervalMs(_matchWaitSeconds.value, featureFlags.value.matchPollBackoffEnabled))
                            val poll = repository.pollMatchQueue().getOrNull()
                            if (poll == null) {
                                // A failing poll used to retry every two seconds forever,
                                // hammering the server while the user waited. Back off,
                                // then stop with an explanation.
                                consecutiveFailures += 1
                                if (consecutiveFailures >= MAX_MATCH_POLL_FAILURES) {
                                    _matchingStatus.value = MatchingStatus.Idle
                                    _uiNotice.value = msg(R.string.vm_match_connect_failed)
                                    break
                                }
                                delay(minOf(2000L * consecutiveFailures, 10_000L))
                                continue
                            }
                            consecutiveFailures = 0
                            _matchQueueSize.value = poll.queueSize
                            _matchWaitSeconds.value = poll.waitSeconds
                            if (poll.status == "MATCHED") {
                                onMatchFoundFromServer(poll)
                                break
                            }
                        }
                    }
                },
                onFailure = { err ->
                    _matchingStatus.value = MatchingStatus.Idle
                    _uiNotice.value = noticeFor(err, R.string.vm_match_server_failed)
                }
            )
        }
    }

    private suspend fun onMatchFoundFromServer(res: com.example.data.remote.MatchJoinPollResponseDto) {
        val partnerDto = res.partner ?: return
        val matchId = res.matchId ?: return
        val resolvedType = MatchChatType.fromCode(res.chatType ?: _selectedChatType.value.code)
        val candidate = MatchCandidate(
            id = partnerDto.uid,
            name = partnerDto.name.ifBlank { msg(R.string.vm_default_user_name) },
            // The server's age, or none. coerceAtLeast(18) used to turn an absent age into 21 by
            // way of the DTO default and then into 18 here, both invented.
            age = partnerDto.age?.takeIf { it > 0 },
            country = partnerDto.country.ifBlank { msg(R.string.vm_default_country_globe) },
            countryCode = partnerDto.countryCode?.trim().orEmpty(),
            gender = partnerDto.gender,
            language = "العربية",
            bio = partnerDto.bio,
            interests = listOf("تعارف", "دردشة")
        )
        _matchingStatus.value = MatchingStatus.Found(candidate)
        // H146: the charge and the refund come from this response, not from the price table, and a
        // refund the user did not ask for gets a sentence with it - otherwise the balance moves and
        // the screen keeps showing the price as if it had been kept.
        val charge = MatchCharge(
            chargedCoins = res.costCoins,
            genderFilterApplied = res.genderFilterApplied,
            refundedCoins = res.filterRefundCoins
        )
        _matchCharge.value = charge
        // A partner was found and the match was charged, so this is a match a person actually got.
        // Reported before the media connection is attempted: the connection can fail and the match
        // still happened (docs/PRODUCT_ANALYTICS.md, `match_started`).
        ProductAnalytics.track(AnalyticsEvent.MatchStarted(resolvedType.code))
        charge.refundedLineCoins?.let { refunded ->
            _uiNotice.value = msg(R.string.vm_match_filter_refund, refunded)
        }
        if (resolvedType != MatchChatType.TEXT && !res.livekitUrl.isNullOrBlank() && !res.token.isNullOrBlank() && !res.token.startsWith("pending_lk_")) {
            callLiveKitEngine.connect(
                livekitUrl = res.livekitUrl,
                token = res.token,
                enableVideo = (resolvedType == MatchChatType.VIDEO),
                publishMedia = true,
                endOnRemoteLeave = true,
                onReconnecting = { _uiNotice.value = msg(R.string.vm_reconnecting) },
                onReconnected = {},
                onRemoteParticipantLeft = { endCurrentMatch() },
                onConnectionQualityWeak = {},
                onDisconnected = {}
            )
            _isVideoCallActive.value = (resolvedType == MatchChatType.VIDEO)
        }
        delay(900)
        _matchingStatus.value = MatchingStatus.Connected(candidate, resolvedType)
        startObservingFirestoreMatchMessages(matchId)
    }

    fun skipCurrentMatch() {
        val prevMatchId = _currentMatchId.value
        matchPollingJob?.cancel()
        matchPollingJob = null
        _matchingStatus.value = MatchingStatus.Idle
        _isVideoCallActive.value = false
        repository.stopFirestoreChat()
        runCatching { callLiveKitEngine.disconnect() }
        viewModelScope.launch {
            repository.leaveMatchQueue(prevMatchId)
            startRandomMatch()
        }
    }

    fun startVoiceMatch() {
        _selectedChatType.value = MatchChatType.VOICE
        startRandomMatch()
    }

    fun startVipMatch() {
        startRandomMatch()
    }

    fun endCurrentMatch() {
        val prevMatchId = _currentMatchId.value
        matchPollingJob?.cancel()
        matchPollingJob = null
        _matchingStatus.value = MatchingStatus.Idle
        _matchCharge.value = null
        _isVideoCallActive.value = false
        _currentMatchId.value = null
        repository.stopFirestoreChat()
        runCatching { callLiveKitEngine.disconnect() }
        viewModelScope.launch {
            repository.leaveMatchQueue(prevMatchId)
        }
    }

    fun sendMatchChatMessage(text: String) {
        if (text.isBlank()) return
        val sender = userProfile.value?.name?.ifBlank { msg(R.string.vm_default_self_name) } ?: msg(R.string.vm_default_self_name)
        val matchId = _currentMatchId.value ?: return
        val senderUid = currentCallActorId()
        val msgId = System.currentTimeMillis().toString()

        val current = _matchChatMessages.value.toMutableList()
        current.add(
            StreamMessage(
                id = msgId,
                senderName = sender,
                originalText = text,
                translatedText = null
            )
        )
        _matchChatMessages.value = current

        viewModelScope.launch {
            val translationResult = if (_isTranslationEnabled.value) {
                val targetLang = if (_appLanguage.value == AppLanguage.ARABIC) "English" else "Arabic"
                aiTranslationService.translateText(text, targetLang)
            } else {
                null
            }
            val translated = translationResult?.getOrNull()
            // The message still goes out untranslated - refusing to send it would lose what the
            // user wrote - but the sender is told the translation did not happen, and why.
            if (translationResult != null && translated.isNullOrBlank()) {
                _uiNotice.value = translationNotice(
                    translationResult.exceptionOrNull(),
                    R.string.vm_message_translate_failed
                )
            }
            if (!translated.isNullOrBlank()) {
                _matchChatMessages.value = _matchChatMessages.value.map {
                    if (it.id == msgId) it.copy(translatedText = translated) else it
                }
            }
            repository.sendFirestoreMatchMessage(
                matchId = matchId,
                senderId = senderUid,
                senderName = sender,
                text = text,
                translatedText = translated
            )
            repository.recordMatchEngagement()
        }
    }

    // Live Stream Actions
    fun refreshLiveStreams() {
        viewModelScope.launch {
            _isBroadcastLoading.value = true
            repository.fetchLiveStreams()
                .onSuccess { list ->
                    _rawLiveStreams.value = list
                    _liveStreamsLoadFailed.value = false
                }
                .onFailure {
                    // A failed load used to look exactly like an empty server, which is the
                    // wrong thing to tell someone on their first run with no connection.
                    _liveStreamsLoadFailed.value = true
                }
            _isBroadcastLoading.value = false
        }
    }

    fun startUserLiveStream(title: String = "بثي المباشر", category: String = "تعارف وسوالف") {
        // Nothing is created or published until the host has answered the camera disclosure: a
        // stream that starts and then finds the sampler refusing is an unmoderated broadcast.
        if (!ModerationDisclosure.hasAccepted(getApplication(), currentUserUid())) {
            _uiNotice.value = msg(R.string.vm_stream_disclosure_required)
            return
        }
        val profile = userProfile.value
        val myName = profile?.name?.ifBlank { msg(R.string.vm_default_host_name) } ?: msg(R.string.vm_default_host_name)
        // The host's own country, or nothing. These two used to fall back to Saudi Arabia, so a
        // host who never set a country was broadcast to viewers under a Saudi flag and a Saudi name.
        val myCountry = profile?.country?.takeIf { it.isNotBlank() }
        val myCountryCode = profile?.countryCode?.takeIf { it.isNotBlank() }
        viewModelScope.launch {
            _isBroadcastLoading.value = true
            val res = repository.startLiveBroadcast(
                title = title,
                category = category,
                hostName = myName,
                hostCountry = myCountry,
                hostCountryCode = myCountryCode
            )
            _isBroadcastLoading.value = false
            res.fold(
                onSuccess = { session ->
                    val room = with(repository) { session.stream.toRoomModel() }
                    _activeBroadcastIsHost.value = true
                    _selectedLiveStream.value = room
                    hostedStreamStartedAtMs = System.currentTimeMillis()
                    ProductAnalytics.track(AnalyticsEvent.StreamStarted)
                    startObservingStreamChat(room.id)
                    _streamMessages.value = listOf(
                        StreamMessage("sys1", msg(R.string.vm_stream_system_sender), msg(R.string.vm_stream_welcome_host), isSystem = true),
                        StreamMessage("sys2", "HUH Live", msg(R.string.vm_stream_live_now), isSystem = true)
                    )
                    if (session.livekitUrl.isNotBlank() && session.token.isNotBlank() && !session.token.startsWith("pending_lk_")) {
                        callLiveKitEngine.connect(
                            livekitUrl = session.livekitUrl,
                            token = session.token,
                            enableVideo = true,
                            publishMedia = true,
                            endOnRemoteLeave = false,
                            onReconnecting = { _uiNotice.value = msg(R.string.vm_stream_reconnecting) },
                            onReconnected = { _uiNotice.value = msg(R.string.vm_stream_reconnected) },
                            onRemoteParticipantLeft = {},
                            onConnectionQualityWeak = {},
                            onDisconnected = { recoverStreamConnection(room.id, isHost = true) },
                        callId = room.id,
                        rejoin = streamRejoin
                        )
                        startStreamModerationSampling(room.id)
                        // `streamForeground` off, which is how it ships: no service is started and
                        // the host path is byte for byte what it was before this change.
                        startStreamHeartbeat(room.id)
                        if (StreamForegroundPolicy.shouldRun(callReliabilityConfig())) {
                            StreamForegroundService.onStopFromNotification = { closeLiveStream() }
                            StreamForegroundService.start(getApplication(), room.id)
                        }
                    }
                    refreshLiveStreams()
                    _uiNotice.value = msg(R.string.vm_stream_started)
                },
                onFailure = { err ->
                    _uiNotice.value = noticeFor(err, R.string.vm_stream_start_failed)
                }
            )
        }
    }

    /**
     * Opens a broadcast from the admin picker by its stream id.
     *
     * The row carries an id; the room object comes from the live list the app already holds, so a
     * stream that has ended since the list was drawn is not opened as an empty room.
     */
    fun openLiveStreamById(streamId: String) {
        val room = liveStreams.value.firstOrNull { it.id == streamId }
        if (room == null) {
            _uiNotice.value = msg(R.string.admin_live_hosts_not_live)
            return
        }
        openLiveStream(room)
    }

    fun openLiveStream(stream: LiveStreamRoom) {
        _activeBroadcastIsHost.value = (stream.hostUid.isNotBlank() && stream.hostUid == userProfile.value?.uid)
        _selectedLiveStream.value = stream
        _streamMessages.value = listOf(
            StreamMessage("m1", msg(R.string.vm_stream_system_sender), msg(R.string.vm_stream_welcome_viewer, stream.hostName), isSystem = true)
        )
        viewModelScope.launch {
            val res = repository.joinLiveBroadcast(stream.id)
            res.onSuccess { session ->
                val updatedRoom = with(repository) { session.stream.toRoomModel() }
                val isPub = session.role == "PUBLISHER"
                _activeBroadcastIsHost.value = isPub
                _selectedLiveStream.value = updatedRoom
                if (isPub && !ModerationDisclosure.hasAccepted(getApplication(), currentUserUid())) {
                    // A resumed broadcast is as live as a new one: without the answer the host
                    // does not publish, instead of resuming into an unmoderated stream.
                    _uiNotice.value = msg(R.string.vm_stream_disclosure_required)
                    return@onSuccess
                }
                startObservingStreamChat(updatedRoom.id)
                if (session.livekitUrl.isNotBlank() && session.token.isNotBlank() && !session.token.startsWith("pending_lk_")) {
                    callLiveKitEngine.connect(
                        livekitUrl = session.livekitUrl,
                        token = session.token,
                        enableVideo = isPub,
                        publishMedia = isPub,
                        endOnRemoteLeave = false,
                        onReconnecting = {
                            if (streamClientRecoveryEnabled()) _uiNotice.value = msg(R.string.vm_stream_reconnecting)
                        },
                        onReconnected = {
                            if (streamClientRecoveryEnabled()) _uiNotice.value = msg(R.string.vm_stream_reconnected)
                        },
                        onRemoteParticipantLeft = {},
                        onConnectionQualityWeak = {},
                        onDisconnected = { recoverStreamConnection(updatedRoom.id, isHost = isPub) },
                        callId = updatedRoom.id,
                        rejoin = streamRejoin
                    )
                    // Reopening your own live stream used to publish with no sampler attached.
                    if (isPub) startStreamModerationSampling(updatedRoom.id)
                }
            }.onFailure { err ->
                _uiNotice.value = noticeFor(err, R.string.vm_stream_room_connect_failed)
            }
        }
    }

    // How many times a dropped live room is rejoined before the app stops trying. Two covers the
    // common case (one blip, one rejoin) without a loop the user cannot see.
    private val maxStreamRecoveryAttempts = 2
    private var streamRecoveryAttempts = 0
    private var streamRecoveryJob: Job? = null
    private var streamHeartbeatJob: Job? = null

    /**
     * The host's beat, `streamHeartbeat` on.
     *
     * With the flag off this returns immediately, which is exactly what the app did before: nothing
     * is sent, and the server's silence window never applies to a broadcast from this build.
     */
    private fun startStreamHeartbeat(streamId: String) {
        if (!StreamHeartbeatPolicy.shouldBeat(callReliabilityConfig()) || streamId.isBlank()) return
        streamHeartbeatJob?.cancel()
        streamHeartbeatJob = viewModelScope.launch {
            while (true) {
                kotlinx.coroutines.delay(StreamHeartbeatPolicy.INTERVAL_MS)
                val result = StreamHeartbeatSender.beat(streamId)
                if (result is StreamBeatResult.Ended) {
                    // The server ended this broadcast because the beats stopped arriving. The host is
                    // looking at a live room nobody can see, so say that the publish stopped and
                    // close, instead of the connection-failed line that says the wrong thing.
                    _uiNotice.value = msg(R.string.vm_stream_publish_stopped)
                    closeLiveStream()
                    return@launch
                }
            }
        }
    }

    private fun streamClientRecoveryEnabled(): Boolean =
        callReliabilityConfig().flags.streamClientRecovery

    /**
     * A live room this device was in went away.
     *
     * With `streamClientRecovery` off this returns immediately, which is exactly what the app did
     * before: a viewer was left on the "connecting" screen for ever and a host was never told their
     * own publish had stopped. With it on, the room is rejoined on a fresh token from the server,
     * and if that cannot be had the user is told instead of being left on a frozen frame.
     */
    private fun recoverStreamConnection(streamId: String, isHost: Boolean) {
        if (!streamClientRecoveryEnabled() || streamId.isBlank()) {
            // With the flag off this is where the app gives up, exactly as it did before. The host
            // is not told, but the notification must not outlive the broadcast: a host who believes
            // they are still live while the room is gone is worse off than one who is not told.
            stopStreamNotification()
            return
        }
        if (streamRecoveryAttempts >= maxStreamRecoveryAttempts) {
            _uiNotice.value = msg(R.string.vm_stream_room_connect_failed)
            stopStreamNotification()
            return
        }
        streamRecoveryAttempts += 1
        streamRecoveryJob?.cancel()
        streamRecoveryJob = viewModelScope.launch {
            val result = com.example.calls.StreamReconnectSource.fetch(streamId)
            // `streamTokenRefresh` off on the server: the route is not there, so a rejoin cannot
            // work and the app behaves exactly as if `streamClientRecovery` were off. No notice,
            // no error, and no attempt counted.
            if (com.example.calls.StreamRecoveryFallback.staySilent(result)) {
                streamRecoveryAttempts = 0
                return@launch
            }
            val creds = result as? com.example.calls.StreamTokenResult.Token
            if (creds == null) {
                _uiNotice.value = msg(R.string.vm_stream_room_connect_failed)
                stopStreamNotification()
                return@launch
            }
            _uiNotice.value = msg(R.string.vm_stream_reconnecting)
            val rejoined = callLiveKitEngine.connect(
                livekitUrl = creds.livekitUrl,
                token = creds.token,
                enableVideo = isHost,
                publishMedia = isHost,
                endOnRemoteLeave = false,
                onReconnecting = { _uiNotice.value = msg(R.string.vm_stream_reconnecting) },
                onReconnected = { _uiNotice.value = msg(R.string.vm_stream_reconnected) },
                onRemoteParticipantLeft = {},
                onConnectionQualityWeak = {},
                onDisconnected = { recoverStreamConnection(streamId, isHost) },
                callId = streamId,
                rejoin = streamRejoin
            )
            if (rejoined) {
                streamRecoveryAttempts = 0
                _uiNotice.value = msg(R.string.vm_stream_reconnected)
            } else {
                _uiNotice.value = msg(R.string.vm_stream_room_connect_failed)
                stopStreamNotification()
            }
        }
    }

    /**
     * Takes the host's broadcast notification down once the room is gone.
     *
     * Called only where the app has stopped trying, so one failed rejoin cannot tear down a
     * broadcast that is still alive. A no-op when the service was never started.
     */
    private fun stopStreamNotification() {
        com.example.calls.StreamForegroundService.onStopFromNotification = null
        com.example.calls.StreamForegroundService.stop(getApplication())
    }

    fun closeLiveStream() {
        val stream = _selectedLiveStream.value
        stopStreamModerationSampling()
        val wasHost = _activeBroadcastIsHost.value
        streamChatJob?.cancel()
        streamChatJob = null
        streamBlockJob?.cancel()
        streamBlockJob = null
        streamRecoveryJob?.cancel()
        streamRecoveryJob = null
        streamRecoveryAttempts = 0
        streamHeartbeatJob?.cancel()
        streamHeartbeatJob = null
        _activeStreamViewers.value = emptyList()
        _selectedLiveStream.value = null
        _activeGiftEffect.value = null
        _activeBroadcastIsHost.value = false
        runCatching { callLiveKitEngine.disconnect() }
        // No-op unless the service was started, so this costs the flag-off path nothing.
        if (wasHost) StreamForegroundService.stop(getApplication())
        if (wasHost) {
            val startedAtMs = hostedStreamStartedAtMs
            hostedStreamStartedAtMs = 0L
            if (startedAtMs > 0L) {
                val seconds = ((System.currentTimeMillis() - startedAtMs) / 1000L).toInt()
                ProductAnalytics.track(AnalyticsEvent.StreamEnded(seconds))
            }
        }
        if (stream != null) {
            viewModelScope.launch {
                if (wasHost) repository.endLiveBroadcast(stream.id)
                else repository.leaveLiveBroadcast(stream.id)
                refreshLiveStreams()
            }
        }
    }


    fun setBroadcastMuted(muted: Boolean) {
        viewModelScope.launch { callLiveKitEngine.setMicrophoneMuted(muted) }
    }

    fun setBroadcastVideoEnabled(enabled: Boolean) {
        viewModelScope.launch { callLiveKitEngine.setCameraEnabled(enabled) }
    }

    fun switchBroadcastCamera(toFront: Boolean) {
        callLiveKitEngine.switchCamera(toFront)
    }

    fun sendStreamMessage(text: String) {
        if (text.isBlank()) return

        // Check if sender is blocked by creator - by uid, because that is what the block is keyed on
        val myUid = userProfile.value?.uid.orEmpty()
        if (myUid.isNotBlank() && _streamBlockedViewers.value.any { it.uid == myUid }) {
            _uiNotice.value = msg(R.string.vm_chat_blocked_by_host)
            return
        }

        // Check if message contains restricted keywords
        val lowerText = text.lowercase()
        val containsRestricted = _streamRestrictedKeywords.value.any { kw ->
            lowerText.contains(kw.lowercase().trim())
        }
        if (containsRestricted) {
            _uiNotice.value = msg(R.string.vm_comment_filtered)
            return
        }

        val streamId = _selectedLiveStream.value?.id
        if (streamId.isNullOrBlank()) return
        viewModelScope.launch {
            // The rule accepts a comment only under the displayName on the sender's own profile
            // document, so the name is read from there and never from the local profile copy: any
            // drift between the two refused every comment. The gift path already worked this way.
            val sender = repository.ownDisplayNameForPublish()
            if (sender == null) {
                _uiNotice.value = msg(R.string.vm_comment_send_failed)
                return@launch
            }
            val res = repository.sendStreamMessage(streamId, sender, text)
            if (res.isFailure) {
                _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_comment_send_failed)
            }
        }
        recordChatMessageSent()
    }

    /**
     * Stream comments, gifts and host moderation all live in one shared Firestore
     * channel (streams/{id}/messages + streams/{id}.blockedViewerUids), so every
     * viewer and the host see the same conversation.
     */
    private fun startObservingStreamChat(streamId: String) {
        if (streamId.isBlank()) return
        streamChatJob?.cancel()
        lastGiftMessageId = null
        streamChatJob = viewModelScope.launch {
            var firstEmission = true
            repository.observeStreamMessages(streamId).collect { messages ->
                _streamMessages.value = messages
                // Identity is the uid; the name rides along only for display (H81). A message with no
                // uid cannot be blocked safely, so it is not offered as a viewer.
                _activeStreamViewers.value = messages
                    .mapNotNull { m ->
                        m.senderId.trim().takeIf { it.isNotBlank() }
                            ?.let { StreamViewer(uid = it, name = m.senderName.trim()) }
                    }
                    .distinctBy { it.uid }
                    .takeLast(50)
                // Gifts are broadcast as chat lines, so every viewer plays the same
                // animation instead of only the sender seeing it.
                val newestGift = messages.lastOrNull { it.isGift }
                if (newestGift != null && newestGift.id != lastGiftMessageId) {
                    lastGiftMessageId = newestGift.id
                    if (!firstEmission) {
                        playGiftEffect(
                            GiftItem(
                                id = "remote_gift",
                                name = newestGift.senderName,
                                pointsCost = 0,
                                emoji = newestGift.giftEmoji ?: "🎁",
                                soundEffectDesc = ""
                            )
                        )
                    }
                }
                firstEmission = false
            }
        }
        streamBlockJob?.cancel()
        streamBlockJob = viewModelScope.launch {
            repository.observeStreamBlockedViewers(streamId).collect { blocked ->
                val myUid = auth?.currentUser?.uid?.takeIf { it.isNotBlank() }
                ?: userProfile.value?.uid.orEmpty()
                if (myUid.isNotBlank() && blocked.contains(myUid)) {
                    _uiNotice.value = msg(R.string.vm_stream_blocked_by_host)
                    closeLiveStream()
                }
            }
        }
    }

    // ==========================================
    // Live Stream Creator Moderation Operations
    // ==========================================

    /**
     * Blocks the viewer behind this uid (H81).
     *
     * The uid is the whole point: it is the identity the server stores and the one a block can
     * follow. The name is carried for the confirmation line and the host's list only.
     */
    fun blockStreamViewer(viewer: StreamViewer) {
        val uid = viewer.uid.trim()
        if (uid.isBlank()) return
        val display = viewer.name.ifBlank { uid }
        if (_streamBlockedViewers.value.none { it.uid == uid }) {
            _streamBlockedViewers.value = _streamBlockedViewers.value + StreamViewer(uid, display)
        }
        val streamId = _selectedLiveStream.value?.id
        if (!streamId.isNullOrBlank()) {
            viewModelScope.launch {
                repository.setStreamViewerBlocked(streamId, uid, true)
            }
        }
        _uiNotice.value = msg(R.string.vm_comment_blocked_user, display)
    }

    fun unblockStreamViewer(viewer: StreamViewer) {
        val uid = viewer.uid.trim()
        if (uid.isBlank()) return
        val display = viewer.name.ifBlank { uid }
        _streamBlockedViewers.value = _streamBlockedViewers.value.filterNot { it.uid == uid }
        val streamId = _selectedLiveStream.value?.id
        if (!streamId.isNullOrBlank()) {
            viewModelScope.launch {
                repository.setStreamViewerBlocked(streamId, uid, false)
            }
        }
        _uiNotice.value = msg(R.string.vm_comment_unblocked_user, display)
    }

    /**
     * Blocks the viewer the host typed a name for (H81).
     *
     * A typed name is not an identity, so it is resolved only when exactly one viewer carries it.
     * With no match, or with two viewers sharing the name, nothing is blocked and the host is told
     * why: guessing here is how the wrong person got blocked before.
     */
    fun blockStreamViewerByName(name: String) {
        val wanted = name.trim()
        if (wanted.isBlank()) return
        val matches = _activeStreamViewers.value.filter { it.name.equals(wanted, ignoreCase = true) }
        when {
            matches.isEmpty() -> _uiNotice.value = msg(R.string.vm_block_name_not_found, wanted)
            matches.size > 1 -> _uiNotice.value = msg(R.string.vm_block_name_ambiguous, wanted)
            else -> blockStreamViewer(matches.first())
        }
    }


    fun clearLiveStreamChat() {
        val streamId = _selectedLiveStream.value?.id ?: return
        viewModelScope.launch {
            val res = repository.clearStreamMessages(streamId)
            _uiNotice.value = if (res.isSuccess) {
                msg(R.string.vm_stream_chat_cleared_all)
            } else {
                noticeFor(res.exceptionOrNull(), R.string.vm_chat_clear_failed)
            }
        }
    }

    /**
     * What a gift costs this account after its rank discount. The percent comes from the server
     * and the server charges the same arithmetic, so the price shown and the price charged match.
     */
    /**
     * What this user is charged for the gift, as the server published it, or null when it did not
     * say. The app used to apply the rank percent itself; a second formula is a price that can
     * disagree with the charge (H158).
     */
    fun giftPriceFor(gift: GiftItem): Int? = gift.userCoinsCost?.takeIf { it > 0 }

    /** The gift's name in the device language, falling back to the server's own text. */
    internal fun giftDisplayName(gift: GiftItem): String =
        gift.nameRes?.let { getApplication<Application>().getString(it) } ?: gift.name

    fun sendGiftToStream(gift: GiftItem) {
        val stream = _selectedLiveStream.value ?: return
        val balance = userProfile.value?.pointsBalance ?: 0
        val price = giftPriceFor(gift)
        // No published price: nothing honest to compare, and the server refuses a short balance.
        if (price != null && balance < price) {
            promptInsufficientCoins(
                msg(R.string.vm_gift_insufficient_balance, balance, giftDisplayName(gift), price),
                price
            )
            return
        }

        viewModelScope.launch {
            if (!giftInFlight.tryEnter()) {
                // A tap while the previous gift is still in flight used to return here with
                // nothing said: the person tapped again and no gift, no coin and no message
                // happened. The first request is still running, so the honest answer is to say so
                // rather than to start a second one.
                _uiNotice.value = msg(R.string.vm_action_in_progress_wait)
                return@launch
            }
            // The gift line this posts is refused by the rules unless its sender name is the
            // displayName on the buyer's own profile document. Read it before the spend: a gift
            // whose line can never appear must not take the coins.
            val senderName = giftSenderNameCall?.invoke() ?: repository.ownDisplayNameForPublish()
            if (senderName == null) {
                giftInFlight.exit()
                _uiNotice.value = msg(R.string.vm_gift_blocked_no_name)
                return@launch
            }
            val result = try {
                giftSendCall?.invoke(gift) ?: repository.sendGift(
                    gift = gift,
                    streamHost = stream.hostName,
                    recipientUid = stream.hostUid,
                    streamId = stream.id,
                    lineText = msg(R.string.vm_gift_sent_to_host, giftDisplayName(gift), gift.emoji),
                    giftEmoji = gift.emoji
                )
            } finally {
                giftInFlight.exit()
            }
            if (result.sent) {
                _selectedLiveStream.value = stream.copy(diamondsReceived = stream.diamondsReceived + gift.pointsCost)
                playGiftEffect(gift)
                // The price the buyer was shown, which is the one the server charged, and the
                // catalog id rather than the gift's name.
                ProductAnalytics.track(
                    AnalyticsEvent.GiftSent(giftId = gift.id, coins = price ?: gift.pointsCost, duplicate = result.duplicate)
                )
                // The line the whole room plays an animation for is written by the server, in the
                // request that charged the coins: a chat line marked as a gift is a money-backed
                // claim, and the rule now refuses one from a client. The host already has the
                // coins either way, so a line that did not publish is said out loud.
                if (!result.linePosted) {
                    _uiNotice.value = msg(R.string.vm_gift_line_failed)
                } else if (result.duplicate) {
                    // The server already had this gift under the same key: the first answer was lost,
                    // nothing was charged twice, and the gift stands.
                    _uiNotice.value = msg(R.string.vm_gift_already_sent)
                }
            } else {
                _uiNotice.value = msg(R.string.vm_gift_send_failed)
            }
        }
    }

    // Wallet & Google Play Billing Purchases
    fun initPlayBilling() {
        playBillingManager.startConnection()
    }

    fun claimDailyBonus() {
        viewModelScope.launch {
            val res = repository.claimDailyRewardResult()
            _uiNotice.value = if (res.isSuccess) {
                msg(R.string.vm_daily_points_claimed, res.getOrNull() ?: 10)
            } else {
                noticeFor(res.exceptionOrNull(), R.string.vm_daily_points_already_claimed)
            }
        }
    }

    /**
     * Opens the Play sheet for the VIP monthly plan. The price, the allowance and whether the
     * plan exists at all come from the server's price list; nothing is granted here.
     */
    fun purchaseVipSubscription(activity: Activity?) {
        val plan = _serverPricing.value?.subscription
        if (plan == null) {
            _uiNotice.value = msg(R.string.vm_subscription_unavailable)
            return
        }
        val currentUid: String? = auth?.currentUser?.uid ?: userProfile.value?.uid?.takeIf { it.isNotBlank() }
        playBillingManager.setSubscriptionsEnabled(true)
        playBillingManager.launchSubscriptionFlow(activity, plan.productId, currentUid)
    }

    fun purchasePackage(coinPackage: CoinPackage, activity: Activity? = null) {
        if (activity == null) {
            _uiNotice.value = msg(R.string.vm_billing_screen_inactive)
            return
        }
        val currentUid: String? = auth?.currentUser?.uid ?: userProfile.value?.uid?.takeIf { it.isNotBlank() }
        playBillingManager.startConnection()
        // The pack and the price the Play sheet is about to show. Zero and blank when Play has not
        // published a price for this pack, and the mapper leaves those two fields out rather than
        // reporting a free pack.
        ProductAnalytics.track(
            AnalyticsEvent.CoinPackPurchaseStarted(
                packId = coinPackage.productId,
                priceMicros = playBillingManager.priceMicrosOf(coinPackage.productId) ?: 0L,
                currency = playBillingManager.priceCurrencyOf(coinPackage.productId).orEmpty()
            )
        )
        playBillingManager.launchPurchaseFlow(activity, coinPackage.productId, currentUid)
    }

    fun refreshAgencyDashboard() {
        if (!featureFlags.value.agenciesEnabled) return
        viewModelScope.launch {
            repository.refreshAgencyDashboard()
        }
    }


    /**
     * Apply to be a host, under an agency name and, optionally, a recruiting sub-agent's code.
     *
     * The code is what attributes this host to that sub-agent, so it is asked for and passed
     * through rather than filled in here: a hardcoded agency name was the app inventing a fact.
     */
    private val _isApplyingAsHost = MutableStateFlow(false)

    /** True while an application is in flight, so the form cannot be submitted twice. */
    val isApplyingAsHost: StateFlow<Boolean> = _isApplyingAsHost.asStateFlow()

    fun applyAsHost(agencyName: String, agentCode: String = "") {
        if (!featureFlags.value.agenciesEnabled) {
            _uiNotice.value = msg(R.string.vm_host_agency_payouts_paused)
            return
        }
        if (agencyName.isBlank()) {
            _uiNotice.value = msg(R.string.host_apply_agency_required)
            return
        }
        if (_isApplyingAsHost.value) return
        _isApplyingAsHost.value = true
        viewModelScope.launch {
            try {
                val res = repository.applyForHost(agencyName, agentCode)
                _uiNotice.value = when {
                    res.isFailure -> noticeFor(res.exceptionOrNull(), R.string.vm_host_apply_failed)
                    // The server records an application and a reviewer decides. The copy says exactly
                    // that: it never claims an approval the server did not give.
                    res.getOrNull() == "UNKNOWN_CODE" -> msg(R.string.host_apply_code_unknown)
                    res.getOrNull() == "KEPT_EXISTING" -> msg(R.string.host_apply_code_kept)
                    else -> msg(R.string.host_apply_sent)
                }
            } finally {
                _isApplyingAsHost.value = false
            }
        }
    }


    /** Change one sub-agent's commission rate. The server decides who may; the screen only offers it. */
    fun setSubAgentCommission(subAgentUid: String, commissionPercent: Int) {
        if (!featureFlags.value.agenciesEnabled) {
            _uiNotice.value = msg(R.string.vm_host_agency_payouts_paused)
            return
        }
        viewModelScope.launch {
            val res = repository.setSubAgentCommission(subAgentUid, commissionPercent)
            _uiNotice.value = if (res.isSuccess) {
                msg(R.string.agency_rate_saved)
            } else {
                noticeFor(res.exceptionOrNull(), R.string.err_agency_data_failed)
            }
        }
    }

    fun emergencyStopLiveStream(streamId: String, reason: String = "إيقاف طارئ لحماية السلامة (+18)") {
        viewModelScope.launch {
            val res = repository.emergencyStopLiveStream(streamId, reason)
            if (res.isSuccess) {
                if (_selectedLiveStream.value?.id == streamId) {
                    _selectedLiveStream.value = null
                    _activeGiftEffect.value = null
                    _activeBroadcastIsHost.value = false
                    runCatching { callLiveKitEngine.disconnect() }
                }
                refreshLiveStreams()
                _uiNotice.value = msg(R.string.vm_stream_stopped_security)
            } else {
                _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_emergency_stop_failed)
            }
        }
    }


    fun blockUser(targetUid: String) {
        viewModelScope.launch {
            // P6-04: the answer is read. The repository used to answer success with the block only
            // in memory, so a block made offline was announced as done and then disappeared from
            // the next snapshot - the one claim a safety control must never make without the write.
            val result = repository.blockUser(targetUid)
            _uiNotice.value = if (result.isSuccess) {
                msg(R.string.vm_user_blocked_hidden)
            } else {
                noticeFor(result.exceptionOrNull(), R.string.vm_block_failed)
            }
        }
    }

    fun unblockUser(targetUid: String) {
        viewModelScope.launch {
            val result = repository.unblockUser(targetUid)
            _uiNotice.value = if (result.isSuccess) {
                msg(R.string.vm_block_removed)
            } else {
                noticeFor(result.exceptionOrNull(), R.string.vm_unblock_failed)
            }
        }
    }

    /**
     * Deletes the account, asking for a fresh sign-in credential first.
     *
     * [reauthenticate] runs before anything is deleted, because the Auth deletion is the one
     * step that can refuse on a stale session and it runs after the server and Firestore work.
     * A refusal there would leave the account deleted in two places and alive in the third.
     */
    fun deleteAccountPermanently(
        reauthenticate: suspend () -> Result<Unit> = { Result.success(Unit) },
        onResult: (Boolean) -> Unit = {}
    ) {
        viewModelScope.launch {
            val fresh = reauthenticate()
            if (fresh.isFailure) {
                _uiNotice.value = noticeFor(fresh.exceptionOrNull(), R.string.err_account_delete_reauth)
                onResult(false)
                return@launch
            }
            val res = repository.deleteAccountPermanently()
            if (res.isSuccess) {
                logoutUser()
                _uiNotice.value = msg(R.string.vm_account_deleted)
                onResult(true)
            } else {
                _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_account_delete_failed)
                onResult(false)
            }
        }
    }

    fun dismissInAppNotification() {
        _activeInAppNotification.value = null
    }

    fun markNotificationAsRead(id: Long) {
        viewModelScope.launch {
            repository.markNotificationAsRead(id)
        }
    }

    fun markAllNotificationsAsRead() {
        viewModelScope.launch {
            repository.markAllNotificationsAsRead()
            _uiNotice.value = msg(R.string.vm_notifications_marked_read)
        }
    }

    fun clearAllNotifications() {
        viewModelScope.launch {
            repository.clearAllNotifications()
            _uiNotice.value = msg(R.string.vm_notifications_cleared)
        }
    }

    // ==========================================
    // 1-on-1 Call Session, Governance & LiveKit SFU Engine
    // ==========================================
    private fun currentCallActorId(): String =
        auth?.currentUser?.uid ?: "user_${userProfile.value?.id ?: 1L}"

    /**
     * The name a call document carries. It has to be the name on the user's own profile document,
     * because firestore.rules compares the two, so there is deliberately no literal fallback here:
     * an empty name fails that comparison instead of posting a name the document does not hold.
     * The incoming-call overlay stays readable because the callee already falls back to متصل when
     * the call document carries no name (FirestoreCallSignalingService.kt:114).
     */
    private fun currentCallActorName(): String =
        userProfile.value?.name?.trim().orEmpty()

    fun startCallSession(
        candidate: MatchCandidate,
        isVideo: Boolean = true,
        friendIdForChatLog: String? = null
    ) {
        if (blockedUserIds.value.contains(candidate.id)) {
            _uiNotice.value = msg(R.string.vm_call_user_blocked)
            return
        }
        if (_activeCallSession.value != null) {
            _uiNotice.value = msg(R.string.vm_call_already_active)
            return
        }

        callTimerJob?.cancel()
        callSignalingObserverJob?.cancel()
        outgoingRingJob?.cancel()
        activeFriendCallId = friendIdForChatLog

        val provisionalCallId = "pending_${System.currentTimeMillis()}"
        _activeCallSession.value = ActiveCallSession(
            callId = provisionalCallId,
            roomName = "",
            participantId = candidate.id,
            participantName = candidate.name,
            participantAge = candidate.age,
            participantCountry = candidate.country,
            participantCountryCode = candidate.countryCode,
            participantAvatarRes = candidate.imageResId,
            isVideo = isVideo,
            isOutgoing = true,
            callState = CallLifecycleState.DIALING,
            pointsCostPerMinute = callCoinsPerMinute(),
            durationSeconds = 0,
            isMuted = false,
            isCameraEnabled = isVideo,
            isFrontCamera = true,
            isSpeakerOn = isVideo,
            isTranslationEnabled = _isTranslationEnabled.value,
            qualityMode = CallQualityMode.ADAPTIVE_SMART,
            isAudioPriorityWhenWeak = true,
            isNetworkWeak = false,
            statusHint = msg(R.string.vm_call_status_verifying_policy),
            liveSubtitles = null
        )

        val callerId = currentCallActorId()
        val callerName = currentCallActorName()
        val requestedType = if (isVideo) CallType.VIDEO else CallType.AUDIO

        viewModelScope.launch {
            val outcome = callGovernanceManager.initiateCall(
                callerId = callerId,
                callerName = callerName,
                calleeId = candidate.id,
                calleeName = candidate.name,
                requestedType = requestedType
            )

            when (outcome) {
                is CallInitiationOutcome.Blocked -> {
                    disposeWebRTCResources()
                    _activeCallSession.value = null
                    _uiNotice.value = msg(outcome.reasonRes, *outcome.reasonArgs.toTypedArray())
                    if (friendIdForChatLog != null) {
                        appendCallLogToPrivateChat(
                            friendId = friendIdForChatLog,
                            callId = "blocked_${System.currentTimeMillis()}",
                            isVideo = isVideo,
                            status = CallLifecycleState.BLOCKED_BUDGET.name,
                            durationSeconds = 0
                        )
                    }
                    activeFriendCallId = null
                    return@launch
                }

                is CallInitiationOutcome.Ready -> {
                    activeCallMaxDurationSeconds = outcome.maxDurationSeconds
                    val effectiveIsVideo = outcome.effectiveCallType == CallType.VIDEO

                    // If downgraded from video to audio due to admin quota/toggle, stop camera capture cleanly
                    if (outcome.downgradedToAudio) {
                        viewModelScope.launch { callLiveKitEngine.setCameraEnabled(false) }
                        _uiNotice.value = msg(R.string.vm_call_audio_only_due_to_video_limits)
                    }

                    _activeCallSession.value = _activeCallSession.value?.copy(
                        callId = outcome.callId,
                        roomName = outcome.roomName,
                        isVideo = effectiveIsVideo,
                        isCameraEnabled = effectiveIsVideo,
                        isSpeakerOn = effectiveIsVideo,
                        downgradedToAudio = outcome.downgradedToAudio,
                        callState = CallLifecycleState.RINGING_OUTGOING,
                        statusHint = msg(R.string.vm_call_status_ringing, candidate.name)
                    )
                    // The server accepted the call and it is ringing on the other side. A call the
                    // budget refused never reaches here, which is what keeps `call_started` a count
                    // of calls that were placed rather than of taps.
                    ProductAnalytics.track(
                        AnalyticsEvent.CallStarted(video = effectiveIsVideo, direction = CallDirection.OUTGOING)
                    )

                    callAudioRouter.startCallAudio(speakerOn = effectiveIsVideo)
                    CallForegroundService.onHangupFromNotification = { endCallSession() }
                    CallForegroundService.start(getApplication(), candidate.name, effectiveIsVideo, outcome.callId)

                    callSignalingService.publishCallInvitation(
                        callId = outcome.callId,
                        roomName = outcome.roomName,
                        callerId = callerId,
                        calleeId = candidate.id,
                        callType = outcome.effectiveCallType,
                        onUnavailable = {
                            // Nothing reached the callee, so nothing is ringing on their side.
                            // Ending the session here is the difference between a call that failed
                            // and a phone that rings for a minute into a call that never existed.
                            endCallSession(CallLifecycleState.FAILED, "INVITE_NOT_PUBLISHED")
                            _uiNotice.value = msg(R.string.vm_call_invite_unavailable)
                        }
                    )

                    observeRemoteCallSignaling(outcome.callId)

                    if (outcome.livekitUrl.isNotBlank() && outcome.token.isNotBlank()) {
                        connectLiveKitRoom(
                            callId = outcome.callId,
                            livekitUrl = outcome.livekitUrl,
                            token = outcome.token,
                            enableVideo = effectiveIsVideo
                        )
                    } else {
                        // No LiveKit credentials means no media path. Never fake a
                        // connected call (and never bill one): fail closed.
                        _uiNotice.value = msg(R.string.vm_call_media_service_unavailable)
                        endCallSession(
                            targetStatus = CallLifecycleState.FAILED,
                            reason = "LIVEKIT_NOT_CONFIGURED"
                        )
                    }
                }
            }
        }
    }

    /**
     * Accepts an incoming call from the notification's answer action.
     *
     * The process that received the ring may be gone by the time the user taps answer, so the
     * call id travels in the intent and the accept endpoint returns the room and token.
     */
    /**
     * Answering from the notification when the process may have been dead: only the call id comes
     * from the intent. Who is calling, and whether it is a video call, is filled in from the
     * server's accept response; if the server does not confirm the call, nothing is accepted.
     */
    fun acceptIncomingCallById(callId: String) {
        if (callId.isBlank()) return
        acceptIncomingCall(
            IncomingCallInvite(
                callId = callId,
                roomName = "",
                callerId = "",
                callerName = "",
                callType = CallType.AUDIO
            ),
            requireServerConfirmation = true
        )
    }

    fun acceptIncomingCall(invite: IncomingCallInvite, requireServerConfirmation: Boolean = false) {
        if (_activeCallSession.value != null) {
            _uiNotice.value = msg(R.string.vm_call_finish_current_first)
            return
        }
        IncomingCallBus.dismissIncomingCall(invite.callId)
        AyerNotificationManager.cancelIncomingCallNotification(getApplication(), invite.callId)

        val myId = currentCallActorId()
        val myName = currentCallActorName()
        val isVideoInitial = invite.callType == CallType.VIDEO
        activeFriendCallId = friendsList.value.firstOrNull { it.id == invite.callerId }?.id

        viewModelScope.launch {
            val outcome = callGovernanceManager.acceptIncomingInvite(
                invite = invite,
                calleeId = myId,
                calleeName = myName,
                requireServerConfirmation = requireServerConfirmation
            )
            when (outcome) {
                is CallInitiationOutcome.Blocked -> {
                    _uiNotice.value = msg(outcome.reasonRes, *outcome.reasonArgs.toTypedArray())
                }
                is CallInitiationOutcome.Ready -> {
                    activeCallMaxDurationSeconds = outcome.maxDurationSeconds
                    val effectiveIsVideo = outcome.effectiveCallType == CallType.VIDEO
                    _activeCallSession.value = ActiveCallSession(
                        callId = outcome.callId,
                        roomName = outcome.roomName,
                        participantId = invite.callerId,
                        participantName = invite.callerName,
                        participantCountry = invite.callerCountry,
                        participantAvatarRes = invite.callerAvatarRes,
                        isVideo = effectiveIsVideo,
                        isOutgoing = false,
                        callState = CallLifecycleState.ACTIVE,
                        isCameraEnabled = effectiveIsVideo,
                        isSpeakerOn = effectiveIsVideo,
                        downgradedToAudio = outcome.downgradedToAudio,
                        isTranslationEnabled = _isTranslationEnabled.value,
                        statusHint = msg(R.string.vm_call_status_active_encrypted)
                    )
                    ProductAnalytics.track(
                        AnalyticsEvent.CallStarted(video = effectiveIsVideo, direction = CallDirection.INCOMING)
                    )
                    callAudioRouter.startCallAudio(speakerOn = effectiveIsVideo)
                    CallForegroundService.onHangupFromNotification = { endCallSession() }
                    CallForegroundService.start(getApplication(), invite.callerName, effectiveIsVideo, invite.callId)

                    callSignalingService.updateCallSignalState(outcome.callId, CallLifecycleState.ACTIVE, myId)
                    observeRemoteCallSignaling(outcome.callId)

                    if (outcome.livekitUrl.isNotBlank() && outcome.token.isNotBlank()) {
                        connectLiveKitRoom(
                            callId = outcome.callId,
                            livekitUrl = outcome.livekitUrl,
                            token = outcome.token,
                            enableVideo = effectiveIsVideo
                        )
                    } else {
                        _uiNotice.value = msg(R.string.vm_call_media_service_unavailable)
                        endCallSession(
                            targetStatus = CallLifecycleState.FAILED,
                            reason = "LIVEKIT_NOT_CONFIGURED"
                        )
                    }
                }
            }
        }
    }

    fun rejectIncomingCall(invite: IncomingCallInvite) {
        IncomingCallBus.dismissIncomingCall(invite.callId)
        AyerNotificationManager.cancelIncomingCallNotification(getApplication(), invite.callId)

        val myId = currentCallActorId()
        val myName = currentCallActorName()
        viewModelScope.launch {
            callGovernanceManager.rejectIncomingInvite(invite, myId, myName)
            callSignalingService.updateCallSignalState(invite.callId, CallLifecycleState.REJECTED, myId)
            val friendMatch = friendsList.value.firstOrNull { it.id == invite.callerId }
            if (friendMatch != null) {
                appendCallLogToPrivateChat(
                    friendId = friendMatch.id,
                    callId = invite.callId,
                    isVideo = invite.callType == CallType.VIDEO,
                    status = CallLifecycleState.REJECTED.name,
                    durationSeconds = 0
                )
            }
            _uiNotice.value = msg(R.string.vm_call_rejected_incoming_caller, invite.callerName)
        }
    }

    fun markOutgoingCallAccepted(callId: String? = null, actorId: String? = null) {
        val current = _activeCallSession.value ?: return
        val targetCallId = callId ?: current.callId
        if (current.callId != targetCallId) return

        val resolvedActor = actorId ?: current.participantId
        viewModelScope.launch {
            callGovernanceManager.markCallAccepted(targetCallId, resolvedActor)
            _activeCallSession.value = _activeCallSession.value?.copy(
                callState = CallLifecycleState.ACTIVE,
                statusHint = msg(R.string.vm_call_status_active_encrypted)
            )
            startConnectedCallTimer()
        }
    }

    private fun observeRemoteCallSignaling(callId: String) {
        callSignalingObserverJob?.cancel()
        callSignalingObserverJob = viewModelScope.launch {
            callSignalingService.observeCallStatus(callId).collect { remoteState ->
                val current = _activeCallSession.value ?: return@collect
                if (current.callId != callId || remoteState == null) return@collect
                when (remoteState) {
                    CallLifecycleState.ACTIVE -> {
                        if (current.callState == CallLifecycleState.DIALING || current.callState == CallLifecycleState.RINGING_OUTGOING) {
                            markOutgoingCallAccepted(callId, current.participantId)
                        }
                    }
                    CallLifecycleState.REJECTED -> {
                        _uiNotice.value = msg(R.string.vm_call_rejected_participant, current.participantName)
                        endCallSession(targetStatus = CallLifecycleState.REJECTED, reason = "REJECTED_BY_CALLEE")
                    }
                    CallLifecycleState.ENDED, CallLifecycleState.CANCELLED -> {
                        endCallSession(targetStatus = remoteState, reason = "PEER_ENDED")
                    }
                    else -> Unit
                }
            }
        }
    }

    private fun callReliabilityConfig(): com.example.calls.CallReliabilityConfigDto =
        repository.callReliability.snapshot()

    /**
     * Holds the call open for a short window instead of ending it on the first transient
     * disconnect. The window comes from the server config and is clamped in the controller.
     */
    private fun armPeerGrace(callId: String, reason: String, roomLevel: Boolean = false) {
        if (_activeCallSession.value?.callId != callId) return
        val config = callReliabilityConfig()
        val graceMs = if (roomLevel) {
            config.grace.roomDisconnectGraceMs
        } else {
            config.grace.peerLeaveGraceMs
        }
        _activeCallSession.value = _activeCallSession.value?.copy(
            callState = CallLifecycleState.RECONNECTING,
            isNetworkWeak = true,
            statusHint = msg(R.string.vm_call_status_reconnecting)
        )
        peerGraceController.arm(callId, reason, graceMs)
    }

    private suspend fun connectLiveKitRoom(
        callId: String,
        livekitUrl: String,
        token: String,
        enableVideo: Boolean
    ) {
        val actorId = currentCallActorId()
        // A pre-warmed token for this exact call saves the round trip after the user accepts.
        val prewarmedToken = com.example.calls.CallPrewarm.cachedTokenFor(callId)
        if (prewarmedToken != null) com.example.calls.CallPrewarm.consume()
        val connected = callLiveKitEngine.connect(
            livekitUrl = livekitUrl,
            token = prewarmedToken ?: token,
            enableVideo = enableVideo,
            callId = callId,
            onReconnecting = {
                val cur = _activeCallSession.value ?: return@connect
                _activeCallSession.value = cur.copy(
                    callState = CallLifecycleState.RECONNECTING,
                    reconnectAttempt = cur.reconnectAttempt + 1,
                    isNetworkWeak = true,
                    statusHint = msg(R.string.vm_call_status_retrying)
                )
                viewModelScope.launch {
                    callGovernanceManager.markConnectionState(callId, actorId, isReconnecting = true)
                }
            },
            onReconnected = {
                val cur = _activeCallSession.value ?: return@connect
                _activeCallSession.value = cur.copy(
                    callState = CallLifecycleState.ACTIVE,
                    isNetworkWeak = false,
                    statusHint = msg(R.string.vm_call_status_reconnected)
                )
                viewModelScope.launch {
                    callGovernanceManager.markConnectionState(callId, actorId, isReconnecting = false)
                }
            },
            onRemoteParticipantLeft = {
                if (callReliabilityConfig().flags.graceHangup) {
                    armPeerGrace(callId, reason = "PEER_LEFT")
                } else {
                    viewModelScope.launch {
                        _uiNotice.value = msg(R.string.vm_call_peer_left)
                        endCallSession(targetStatus = CallLifecycleState.ENDED, reason = "PEER_LEFT")
                    }
                }
            },
            onRemoteParticipantJoined = {
                if (peerGraceController.isArmedFor(callId)) {
                    peerGraceController.cancel()
                    _activeCallSession.value = _activeCallSession.value?.copy(
                        callState = CallLifecycleState.ACTIVE,
                        isNetworkWeak = false,
                        statusHint = msg(R.string.vm_call_status_back_online)
                    )
                }
            },
            onConnectionQualityWeak = { isWeak ->
                _activeCallSession.value = _activeCallSession.value?.copy(
                    isNetworkWeak = isWeak,
                    // The attribution belongs to one bad stretch; when the link recovers it goes.
                    networkCauseText = if (isWeak) _activeCallSession.value?.networkCauseText else null
                )
            },
            onCauseAttributed = { cause ->
                // Only while the call is actually weak, and only for a cause the user can act on.
                if (_activeCallSession.value?.isNetworkWeak == true) {
                    val text = when (cause) {
                        com.example.calls.CauseAttribution.MY_NETWORK -> msg(R.string.call_cause_my_network)
                        com.example.calls.CauseAttribution.PEER_NETWORK -> msg(R.string.call_cause_peer_network)
                        com.example.calls.CauseAttribution.MY_DEVICE -> msg(R.string.call_cause_my_device)
                        com.example.calls.CauseAttribution.UNKNOWN -> null
                    }
                    if (text != null) {
                        _activeCallSession.value = _activeCallSession.value?.copy(networkCauseText = text)
                    }
                }
            },
            onMediaStalled = {
                // Fast death detection: say it in the UI; ending the call stays with the grace
                // window and the recovery ladder, so a slow moment never hangs up on its own.
                _activeCallSession.value = _activeCallSession.value?.copy(
                    isNetworkWeak = true,
                    statusHint = msg(R.string.vm_call_status_no_audio)
                )
            },
            // The recovery ladder's action, when `recoveryLadder` is on: a fresh token from the
            // server and a rejoin of the same room. With the flag off the engine never calls this.
            rejoin = { id ->
                when (val creds = com.example.calls.CallReconnectSource.fetch(id)) {
                    // The server's code travels with the refusal: it is what tells the engine that
                    // the call is gone rather than that the network broke, so the screen can stop
                    // offering a retry that can never work.
                    is com.example.calls.CallReconnectResult.Refused ->
                        com.example.calls.CallRejoinOutcome.Refused(creds.code)
                    is com.example.calls.CallReconnectResult.Token -> {
                        val joined = callLiveKitEngine.reconnectRoom(
                            livekitUrl = creds.livekitUrl,
                            token = creds.token,
                            enableVideo = enableVideo
                        )
                        if (joined) {
                            com.example.calls.CallRejoinOutcome.Joined
                        } else {
                            com.example.calls.CallRejoinOutcome.Refused(null)
                        }
                    }
                }
            },
            onDisconnected = { reason ->
                if (_activeCallSession.value?.callId == callId) {
                    if (callReliabilityConfig().flags.graceHangup) {
                        armPeerGrace(callId, reason = reason ?: "DISCONNECTED", roomLevel = true)
                    } else {
                        viewModelScope.launch {
                            if (!reason.isNullOrBlank()) {
                                callGovernanceManager.reportProviderError(reason)
                            }
                            endCallSession(targetStatus = CallLifecycleState.ENDED, reason = reason ?: "DISCONNECTED")
                        }
                    }
                }
            }
        )

        if (connected) {
            if (callReliabilityConfig().flags.honestConnected) {
                // Do not call the call "connected" until audio has actually arrived from the peer.
                viewModelScope.launch {
                    val deadline = System.currentTimeMillis() + 6_000
                    while (System.currentTimeMillis() < deadline &&
                        !com.example.calls.CallMediaHealthRuntime.isMediaConfirmed() &&
                        _activeCallSession.value?.callId == callId
                    ) {
                        delay(400)
                    }
                    markOutgoingCallAccepted(callId, actorId)
                }
            } else {
                markOutgoingCallAccepted(callId, actorId)
            }
        } else {
            callGovernanceManager.reportProviderError("فشل الاتصال بغرفة LiveKit")
            endCallSession(targetStatus = CallLifecycleState.FAILED, reason = "LIVEKIT_CONNECT_FAILED")
        }
    }

    private fun startConnectedCallTimer() {
        if (callTimerJob?.isActive == true) return
        callLowBalanceWarned = false
        callTimerJob = viewModelScope.launch {
            while (_activeCallSession.value != null) {
                delay(1000)
                val current = _activeCallSession.value ?: break
                // Strictly pause counter while dialing, ringing, or reconnecting!
                if (current.callState != CallLifecycleState.ACTIVE) {
                    continue
                }
                val newSec = current.durationSeconds + 1

                if (activeCallMaxDurationSeconds > 0 && newSec >= activeCallMaxDurationSeconds) {
                    _activeCallSession.value = current.copy(durationSeconds = newSec)
                    _uiNotice.value = msg(R.string.vm_call_max_duration_ended)
                    endCallSession(targetStatus = CallLifecycleState.ENDED, reason = "MAX_DURATION_REACHED")
                    break
                }

                // Call minutes are billed by the server from the authoritative
                // acceptedAt clock (CALL_MINUTE_CHARGE, caller only). The client only
                // displays elapsed time; when the balance runs out the server ends the
                // call and the signaling observer closes it here.
                //
                // Warn once, while the caller still has a minute or two left, so the end is
                // never the first they hear about the balance.
                if (!callLowBalanceWarned && current.isOutgoing) {
                    val perMinute = callCoinsPerMinute()
                    val liveBalance = userProfile.value?.pointsBalance ?: 0
                    if (perMinute != null && perMinute > 0 && liveBalance < perMinute * 2) {
                        callLowBalanceWarned = true
                        _uiNotice.value =
                            msg(R.string.vm_call_low_balance_warning)
                    }
                }

                _activeCallSession.value = current.copy(
                    durationSeconds = newSec
                )
            }
        }
    }

    fun toggleCallMute() {
        val current = _activeCallSession.value ?: return
        val newMute = !current.isMuted
        _activeCallSession.value = current.copy(isMuted = newMute)
        viewModelScope.launch {
            callLiveKitEngine.setMicrophoneMuted(newMute)
        }
        _uiNotice.value = if (newMute) msg(R.string.vm_call_mic_muted) else msg(R.string.vm_call_mic_on)
    }

    fun toggleCallCamera() {
        val current = _activeCallSession.value ?: return
        val newCamera = !current.isCameraEnabled
        _activeCallSession.value = current.copy(isCameraEnabled = newCamera)
        viewModelScope.launch {
            callLiveKitEngine.setCameraEnabled(newCamera)
        }
        _uiNotice.value = if (newCamera) msg(R.string.vm_call_camera_on) else msg(R.string.vm_call_camera_off_avatar)
    }

    /**
     * Audio focus moved: a phone call, a voice assistant or another app took the audio path.
     * With the `interruptions` flag off this returns immediately, which is what the app did
     * before (the focus listener was empty). With it on, the call pauses what it must and comes
     * back the way the user left it instead of dropping.
     */
    private fun handleCallAudioFocusChange(focusChange: Int) {
        val config = CallReliabilityRuntime.config()
        if (!config.flags.interruptions) return
        val change = when (focusChange) {
            AudioManager.AUDIOFOCUS_GAIN -> CallAudioFocusChange.GAIN
            AudioManager.AUDIOFOCUS_LOSS -> CallAudioFocusChange.LOSS
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> CallAudioFocusChange.LOSS_TRANSIENT
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> CallAudioFocusChange.LOSS_TRANSIENT_CAN_DUCK
            else -> CallAudioFocusChange.UNKNOWN
        }
        applyCallInterruption(CallInterruptionRouting.actionFor(change, config))
    }

    private fun applyCallInterruption(action: InterruptionAction) {
        val current = _activeCallSession.value ?: return
        when (action) {
            InterruptionAction.NONE -> Unit
            InterruptionAction.RESUME -> {
                val saved = interruptedCallState ?: return
                interruptedCallState = null
                setCallMutedInternal(saved.first)
                setCallCameraInternal(saved.second)
            }
            else -> {
                if (interruptedCallState == null) {
                    interruptedCallState = current.isMuted to current.isCameraEnabled
                }
                if (CallInterruptionRouting.takesMicrophone(action)) setCallMutedInternal(true)
                if (CallInterruptionRouting.takesCamera(action)) setCallCameraInternal(false)
            }
        }
    }

    /** Mute or unmute the call without touching the notice text; used by interruptions. */
    private fun setCallMutedInternal(muted: Boolean) {
        val current = _activeCallSession.value ?: return
        if (current.isMuted == muted) return
        _activeCallSession.value = current.copy(isMuted = muted)
        viewModelScope.launch { callLiveKitEngine.setMicrophoneMuted(muted) }
    }

    private fun setCallCameraInternal(enabled: Boolean) {
        val current = _activeCallSession.value ?: return
        if (current.isCameraEnabled == enabled) return
        _activeCallSession.value = current.copy(isCameraEnabled = enabled)
        viewModelScope.launch { callLiveKitEngine.setCameraEnabled(enabled) }
    }

    /**
     * Toggles between front and rear cameras during an active call session.
     * Preserves Layer 1 & Layer 2 concurrency guards.
     */
    fun toggleCameraFlip(onResult: ((Boolean) -> Unit)? = null): Boolean {
        if (!isSwitchingCamera.compareAndSet(false, true)) {
            android.util.Log.w("AyerViewModel", "Camera switch already in progress (ViewModel Layer 1 guard); rejecting concurrent UI click")
            return false
        }

        val current = _activeCallSession.value
        if (current == null) {
            isSwitchingCamera.set(false)
            _isCameraSwitchInProgress.value = false
            return false
        }

        val targetFront = !current.isFrontCamera
        _isCameraSwitchInProgress.value = true
        _activeCallSession.value = current.copy(
            isSwitchingCamera = true,
            isCameraSwitchInProgress = true,
            isTorchOn = if (targetFront) false else current.isTorchOn
        )

        try {
            // LiveKit owns the camera now, so its answer is the answer: the flip happened or it did
            // not, and the session state follows it rather than a second, parallel camera session.
            val switched = try {
                callLiveKitEngine.switchCamera(targetFront)
            } catch (t: Throwable) {
                android.util.Log.e("AyerViewModel", "switchCamera failed: ${t.message}", t)
                false
            }
            val resultingFront = if (switched) targetFront else current.isFrontCamera
            _activeCallSession.value = _activeCallSession.value?.copy(
                isFrontCamera = resultingFront,
                isSwitchingCamera = false,
                isCameraSwitchInProgress = false,
                // The torch only exists on the rear camera: coming back to the front turns it off.
                isTorchOn = if (resultingFront) false else (_activeCallSession.value?.isTorchOn ?: false)
            )
            _uiNotice.value = when {
                !switched -> msg(R.string.vm_call_camera_switch_retry)
                resultingFront -> msg(R.string.vm_call_switched_front)
                else -> msg(R.string.vm_call_switched_back)
            }
            onResult?.invoke(switched)
            isSwitchingCamera.set(false)
            _isCameraSwitchInProgress.value = false
            return switched
        } catch (e: Throwable) {
            android.util.Log.e("AyerViewModel", "Exception during switchCamera invocation: ${e.message}", e)
            _activeCallSession.value = _activeCallSession.value?.copy(
                isSwitchingCamera = false,
                isCameraSwitchInProgress = false
            )
            _uiNotice.value = msg(R.string.vm_call_camera_switch_error)
            isSwitchingCamera.set(false)
            _isCameraSwitchInProgress.value = false
            onResult?.invoke(false)
            return false
        }
    }

    fun switchCamera(onResult: ((Boolean) -> Unit)? = null): Boolean = toggleCameraFlip(onResult)

    fun toggleCallTorch() {
        val current = _activeCallSession.value ?: return
        if (current.isFrontCamera) {
            _uiNotice.value = msg(R.string.vm_call_torch_rear_only)
            return
        }
        val targetTorch = !current.isTorchOn
        // The controller reports what actually happened. A refusal (another client holding the
        // camera, no flash unit, the front camera in use) leaves the button showing off rather than
        // claiming a torch that is not lit.
        val applied = callTorchController.setTorch(targetTorch, frontCameraActive = current.isFrontCamera)
        _activeCallSession.value = current.copy(isTorchOn = applied && targetTorch)
        _uiNotice.value = if (applied && targetTorch) msg(R.string.vm_call_torch_on) else msg(R.string.vm_call_torch_off)
    }

    fun toggleCallSpeaker() {
        val current = _activeCallSession.value ?: return
        val newSpeaker = !current.isSpeakerOn
        _activeCallSession.value = current.copy(isSpeakerOn = newSpeaker)
        callAudioRouter.setSpeakerphone(newSpeaker)
        _uiNotice.value = if (newSpeaker) msg(R.string.vm_call_speaker_on) else msg(R.string.vm_call_earpiece_on)
    }

    fun setCallQualityMode(mode: CallQualityMode) {
        val current = _activeCallSession.value ?: return
        _activeCallSession.value = current.copy(qualityMode = mode)
        val msg = when (mode) {
            CallQualityMode.ADAPTIVE_SMART -> msg(R.string.vm_call_quality_adaptive)
            CallQualityMode.DATA_SAVER -> msg(R.string.vm_call_quality_data_saver)
            CallQualityMode.HIGH_DEFINITION -> msg(R.string.vm_call_quality_hd)
        }
        _uiNotice.value = msg
    }

    fun toggleCallAudioPriority() {
        val current = _activeCallSession.value ?: return
        val newPriority = !current.isAudioPriorityWhenWeak
        _activeCallSession.value = current.copy(isAudioPriorityWhenWeak = newPriority)
        _uiNotice.value = if (newPriority) msg(R.string.vm_call_audio_priority_on) else msg(R.string.vm_call_audio_priority_off)
    }

    @androidx.annotation.VisibleForTesting
    internal fun setActiveCallSessionForTesting(session: ActiveCallSession?) {
        _activeCallSession.value = session
    }

    @androidx.annotation.VisibleForTesting
    internal fun setSelectedLiveStreamForTesting(room: LiveStreamRoom?) {
        _selectedLiveStream.value = room
    }

    fun toggleCallTranslation() {
        val current = _activeCallSession.value ?: return
        val newTrans = !current.isTranslationEnabled
        _activeCallSession.value = current.copy(
            isTranslationEnabled = newTrans,
            liveSubtitles = if (!newTrans) null else current.liveSubtitles
        )
        _uiNotice.value = if (newTrans) msg(R.string.vm_call_translation_on) else msg(R.string.vm_call_translation_off)
    }

    fun translateCallSubtitle(spokenText: String) {
        val current = _activeCallSession.value ?: return
        if (!current.isTranslationEnabled || spokenText.isBlank()) return
        val targetLang = if (_appLanguage.value == AppLanguage.ARABIC) "Arabic" else "English"
        viewModelScope.launch {
            val res = aiTranslationService.translateText(spokenText, targetLang)
            res.onSuccess { translated ->
                _activeCallSession.value = _activeCallSession.value?.copy(liveSubtitles = translated)
            }.onFailure { err ->
                // The subtitle line is cleared, not left as it was: the previous line on screen
                // would read as the translation of what was just said, and nothing was translated.
                _activeCallSession.value = _activeCallSession.value?.copy(liveSubtitles = null)
                _uiNotice.value = translationNotice(err, R.string.vm_live_translate_failed)
            }
        }
    }


    fun disposeWebRTCResources() {
        // A torch left lit after the call is the failure a user actually notices, so it is released
        // with the rest of the call resources.
        try {
            callTorchController.release()
        } catch (e: Throwable) {
            android.util.Log.e("AyerViewModel", "Torch release failed: ${e.message}")
        }
        try {
            callLiveKitEngine.disconnect()
        } catch (_: Throwable) {}
    }

    fun endCallSession(targetStatus: CallLifecycleState? = null, reason: String? = null) {
        callTimerJob?.cancel()
        callTimerJob = null
        peerGraceController.cancel()
        callSignalingObserverJob?.cancel()
        callSignalingObserverJob = null
        outgoingRingJob?.cancel()
        outgoingRingJob = null
        isSwitchingCamera.set(false)
        _isCameraSwitchInProgress.value = false

        val endedSession = _activeCallSession.value
        val friendIdForLog = activeFriendCallId
        activeFriendCallId = null
        _activeCallSession.value = null

        disposeWebRTCResources()
        callAudioRouter.stopCallAudio()
        CallForegroundService.onHangupFromNotification = null
        CallForegroundService.stop(getApplication())

        if (endedSession != null) {
            val resolvedActor = currentCallActorId()
            val resolvedStatus = targetStatus ?: when (endedSession.callState) {
                CallLifecycleState.DIALING, CallLifecycleState.RINGING_OUTGOING -> CallLifecycleState.MISSED
                else -> CallLifecycleState.ENDED
            }
            val duration = endedSession.durationSeconds
            // Money is owned by the server ledger; the local record keeps 0 here.
            val pointsSpent = 0

            callEndScope.launch {
                val finalizedRecord = callGovernanceManager.finalizeCall(
                    callId = endedSession.callId,
                    actorId = resolvedActor,
                    targetStatus = resolvedStatus,
                    reason = reason,
                    pointsDeducted = pointsSpent
                )
                callSignalingService.updateCallSignalState(endedSession.callId, resolvedStatus, resolvedActor)

                val finalSec = finalizedRecord?.connectedDurationSeconds ?: duration
                val finalStatus = finalizedRecord?.status ?: resolvedStatus.name
                // The server's own record of the call: its final status and the connected duration,
                // not the wall clock from the first tap.
                ProductAnalytics.track(
                    AnalyticsEvent.CallEnded(
                        outcome = finalStatus,
                        endReason = reason,
                        durationSeconds = finalSec,
                        video = endedSession.isVideo
                    )
                )
                if (friendIdForLog != null) {
                    appendCallLogToPrivateChat(
                        friendId = friendIdForLog,
                        callId = endedSession.callId,
                        isVideo = endedSession.isVideo,
                        status = finalStatus,
                        durationSeconds = finalSec
                    )
                }
                _uiNotice.value = when (finalStatus) {
                    CallLifecycleState.MISSED.name, CallLifecycleState.CANCELLED.name ->
                        msg(R.string.vm_call_log_missed, endedSession.participantName)
                    CallLifecycleState.REJECTED.name ->
                        msg(R.string.vm_call_log_declined, endedSession.participantName)
                    CallLifecycleState.FAILED.name ->
                        msg(R.string.vm_call_log_failed, endedSession.participantName)
                    else ->
                        msg(R.string.vm_call_log_ended_duration, finalSec / 60, finalSec % 60)
                }
            }
        }
    }

    // ==========================================
    // Admin Call Governance & Monitoring Controls
    // ==========================================
    fun updateCallGovernanceConfig(config: CallGovernanceConfigEntity) {
        viewModelScope.launch {
            callGovernanceManager.updateGovernanceConfig(config)
            _uiNotice.value = msg(R.string.vm_call_budget_saved)
        }
    }

    fun acknowledgeCallAlert(alertId: String) {
        viewModelScope.launch {
            callGovernanceManager.acknowledgeAlert(alertId)
        }
    }

    fun toggleUserCallBlock(userId: String, blocked: Boolean) {
        viewModelScope.launch {
            callGovernanceManager.toggleUserCallBlock(userId, blocked)
            _uiNotice.value = if (blocked) msg(R.string.vm_calls_blocked_user, userId) else msg(R.string.vm_calls_enabled_user, userId)
        }
    }

    fun toggleUserVipExemption(userId: String, exempt: Boolean) {
        viewModelScope.launch {
            callGovernanceManager.toggleUserVipExemption(userId, exempt)
            _uiNotice.value = if (exempt) msg(R.string.vm_vip_exemption_granted, userId) else msg(R.string.vm_vip_exemption_revoked, userId)
        }
    }


    fun clearNotice() {
        _uiNotice.value = null
    }

    fun getCoinPackages(): List<CoinPackage> = repository.getAvailableCoinPackages()
    fun getGifts(): List<GiftItem> = _giftCatalog.value.ifEmpty { repository.getAvailableGifts() }

    /**
     * Refresh everything the gifts UI shows: the catalog, the account's rank, the public feed and
     * the gifts this account received. One pass, because they are read on the same screens.
     */
    fun refreshGiftCatalogAndRank() {
        viewModelScope.launch {
            val catalog = repository.fetchGiftCatalog()
            _giftCatalog.value = catalog
            repository.fetchMyRank()?.let { _myRank.value = it }
            refreshBoostStatus()
            applyGiftFeed(repository.fetchGiftFeed(catalog = catalog))
            val pricing = repository.fetchPricing()
            if (pricing != null) {
                _serverPricing.value = pricing
                // The store shows the VIP card only when the server has the plan on sale.
                playBillingManager.setSubscriptionsEnabled(pricing.subscription != null)
                _pricingLoadFailed.value = false
            } else {
                // The app falls back to its bundled prices, which may not be what the server
                // charges today. The store says so instead of showing them as current.
                _pricingLoadFailed.value = true
            }
            val myUid = auth?.currentUser?.uid?.takeIf { it.isNotBlank() }
                ?: userProfile.value?.uid.orEmpty()
            if (myUid.isNotBlank()) {
                repository.fetchPublicProfile(myUid)?.let { public ->
                    _myReceivedGiftCount.value = public.giftsReceivedCount
                    _myReceivedGifts.value = com.example.data.repository.GiftCatalogMapper
                        .receivedRows(public.recentGifts, catalog)
                    // The server's badge for this account, not a local guess. It is absent while the
                    // agent program is off, and absent is what the chip reads as "no badge".
                    _myAgentBadge.value = public.badge?.kind
                }
            }
        }
    }

    private fun applyGiftFeed(rows: List<com.example.data.repository.GiftFeedRow>?) {
        if (rows == null) {
            _giftFeedLoadFailed.value = true
            return
        }
        _giftFeedLoadFailed.value = false
        _giftFeed.value = rows
    }

    /**
     * Reads the badge the server publishes for one account, for a screen that shows that account.
     *
     * The private chat header calls this for the person being chatted with. The message rows carry a
     * sender-supplied name, so a badge taken from a message would be a claim the sender made about
     * themselves; this is the server's answer, from the same field the profile screen reads.
     */
    fun loadPeerAgentBadge(uid: String) {
        val target = uid.trim()
        if (target.isBlank() || _peerAgentBadges.value.containsKey(target)) return
        viewModelScope.launch {
            val kind = repository.fetchPublicProfile(target)?.badge?.kind
            _peerAgentBadges.value = _peerAgentBadges.value + (target to kind)
        }
    }

    /**
     * Passes coins to another account. The server decides whether this account may: a normal account
     * answers AGENT_ONLY whatever the client believes, and the failure carries the app's sentence for
     * that code rather than a guess at it.
     */
    suspend fun transferAgentCoins(
        recipientUid: String,
        coins: Int,
        note: String?,
        idempotencyKey: String
    ): Result<com.example.data.remote.AgentTransferResponseDto> =
        repository.transferAgentCoins(recipientUid, coins, note, idempotencyKey)

    /** Passes on a gift the platform gave this account. */
    suspend fun transferAgentGift(
        grantId: String,
        recipientUid: String,
        idempotencyKey: String
    ): Result<com.example.data.remote.AgentGiftTransferResponseDto> =
        repository.transferAgentGift(grantId, recipientUid, idempotencyKey)

    /** Retry for the public gift feed after a failed read. */
    fun retryGiftFeed() {
        viewModelScope.launch { applyGiftFeed(repository.fetchGiftFeed(catalog = _giftCatalog.value)) }
    }

    /** Pull just the feed, for a screen that opened after the first refresh. */
    fun refreshGiftFeed() {
        viewModelScope.launch {
            applyGiftFeed(repository.fetchGiftFeed(catalog = _giftCatalog.value))
        }
    }
    fun getLiveStreams(): List<LiveStreamRoom> = liveStreams.value

    fun updateStreamPreviewClip(streamId: String, newTitle: String, agencyName: String, durationSeconds: Int = 4) {
        _rawLiveStreams.value = _rawLiveStreams.value.map { stream ->
            if (stream.id == streamId) {
                stream.copy(
                    previewClipTitle = newTitle,
                    agencyName = agencyName,
                    previewClipSeconds = durationSeconds,
                    isAgencyStream = true,
                    previewBadge = "$agencyName 💎"
                )
            } else {
                stream
            }
        }
        _uiNotice.value = msg(R.string.vm_clip_approved, durationSeconds)
    }


    // ==========================================
    // Daily Missions, Reporting & Leaderboard
    // ==========================================

    fun recordChatMessageSent() {
        viewModelScope.launch {
            repository.recordChatMessageEngagement()
        }
    }

    fun claimDailyMissionReward(missionId: String, onResult: (Boolean) -> Unit = {}) {
        if (!featureFlags.value.missionRewardsEnabled) {
            _uiNotice.value = msg(R.string.vm_missions_paused)
            onResult(false)
            return
        }
        viewModelScope.launch {
            val success = repository.claimDailyMissionReward(missionId)
            if (success) {
                _completedMissionsClaimCount.value += 1
                _uiNotice.value = msg(R.string.vm_mission_reward_claimed)

                // Trigger 'Rate Us' dialog after completing 2 or more daily missions
                if (_completedMissionsClaimCount.value >= 2) {
                    _showRateUsDialog.value = true
                }

                // Send notification for claimed mission
                AyerNotificationManager.sendDailyMissionReadyNotification(
                    context = getApplication(),
                    missionTitle = msg(R.string.vm_daily_mission_completed),
                    rewardCoins = 20
                )
            }
            onResult(success)
        }
    }

    fun dismissRateUsDialog() {
        _showRateUsDialog.value = false
    }

    fun triggerRateUsDialog() {
        _showRateUsDialog.value = true
    }

    fun recordUserRating(rating: Int, tags: List<String>) {
        _showRateUsDialog.value = false
        _uiNotice.value = msg(R.string.vm_rating_thanks, rating)
    }

    fun submitStreamReport(
        streamId: String,
        streamTitle: String,
        hostName: String,
        reason: String,
        details: String = "",
        onResult: (ReportSubmissionOutcome) -> Unit = {}
    ) {
        viewModelScope.launch {
            val user = userProfile.value
            val report = LiveStreamReport(
                streamId = streamId,
                streamTitle = streamTitle,
                hostName = hostName,
                reporterId = user?.id?.toString() ?: "user_me",
                reporterName = user?.name ?: msg(R.string.vm_default_reporter_name),
                reason = reason,
                details = details
            )
            val outcome = repository.submitLiveStreamReport(report)
            _uiNotice.value = when {
                !outcome.wasReceived -> msg(R.string.vm_report_send_failed_retry)
                ReportReasons.isChildSafety(reason) -> msg(R.string.vm_report_sent_child_safety)
                else -> msg(R.string.vm_report_sent_security)
            }
            onResult(outcome)
        }
    }

    /**
     * The creator leaderboard, as the server ranks it. The card used to be built here from the
     * account's own balance, which put every user at rank 1 with a number nothing had computed;
     * there is no local position any more, and an account the server has not ranked has none.
     */
    data class LeaderboardState(
        val loading: Boolean = true,
        val failed: Boolean = false,
        val rankable: Boolean = false,
        val rows: List<CreatorLeaderboardItem> = emptyList(),
        val me: CreatorLeaderboardItem? = null,
        val totalRanked: Int = 0,
        val minimumRequired: Int = 0
    )

    private val _leaderboard = MutableStateFlow(LeaderboardState())
    val leaderboard: StateFlow<LeaderboardState> = _leaderboard.asStateFlow()
    private var leaderboardJob: Job? = null

    fun refreshLeaderboard() {
        if (leaderboardJob?.isActive == true) return
        leaderboardJob = viewModelScope.launch {
            _leaderboard.value = _leaderboard.value.copy(loading = true, failed = false)
            val res = repository.fetchCreatorLeaderboard(LEADERBOARD_PAGE_SIZE)
            if (res == null) {
                _leaderboard.value = _leaderboard.value.copy(loading = false, failed = true)
                return@launch
            }
            val myUid = currentUserUid()
            _leaderboard.value = LeaderboardState(
                loading = false,
                failed = false,
                rankable = res.rankable,
                rows = res.entries.map { it.toLeaderboardItem(myUid) },
                me = res.me?.toLeaderboardItem(myUid),
                totalRanked = res.totalRanked,
                minimumRequired = res.minimumRequired
            )
        }
    }


    // ==========================================
    // Firebase Auth & +18 Age Verification Methods
    // ==========================================


    fun getCurrentUserEmail(): String? {
        return auth?.currentUser?.email
    }

    fun logoutUser(credentialManager: CredentialManager? = null) {
        // Two taps used to launch two sequences, each clearing and each writing the mark. One at a
        // time; the flag is released when the sequence ends.
        if (!signOutLatch.tryBegin()) return
        // Everything already in flight was sent under the session that is ending. Its answers must
        // not act on the session that comes next, so the generation moves before the sequence runs.
        com.example.data.SessionRevocationState.onSignOutStarted()
        // Signing out during a call used to leave the microphone and camera
        // capturing, the call foreground service running and the governance record
        // open. Close the call first, then sign out.
        if (_activeCallSession.value != null) {
            runCatching { endCallSession(reason = "USER_LOGOUT") }
        }
        runCatching { disposeWebRTCResources() }
        firestoreChatJob?.cancel()
        firestoreChatJob = null
        callTimerJob?.cancel()
        callTimerJob = null
        callSignalingObserverJob?.cancel()
        callSignalingObserverJob = null
        outgoingRingJob?.cancel()
        outgoingRingJob = null
        authSessionSyncJob?.cancel()
        authSessionSyncJob = null
        friendsSyncJob?.cancel()
        friendsSyncJob = null
        _friendsLoadState.value = FriendsLoadState.LOADING
        privateChatJob?.cancel()
        privateChatJob = null
        // P6-02: four more loops outlived the session they were polling with. The stream chat and
        // stream block observers, the stream heartbeat and the match queue poll all keep talking to
        // the backend with the bearer of the account that just left, and this view model stays in the
        // activity's store keyed by uid, so nothing else was going to stop them.
        streamChatJob?.cancel()
        streamChatJob = null
        streamBlockJob?.cancel()
        streamBlockJob = null
        streamHeartbeatJob?.cancel()
        streamHeartbeatJob = null
        matchPollingJob?.cancel()
        matchPollingJob = null

        signOutScope.launch {
            signOutLatch.releaseOnExit {
                // Two things have to happen while the session can still write, and they are
                // independent, so they run together and the second costs no extra wall-clock time:
                //
                // 1. The push registration has to go: the same write is rejected after signOut(), and
                //    a device left registered to this account keeps receiving its notifications for
                //    whoever signs in next.
                // 2. The backend has to be told the session is ending. The credential is about to be
                //    discarded, and a token captured before the sign-out otherwise keeps working until
                //    it expires - so the request has to be dispatched while the bearer still exists,
                //    which is why the sequence waits for it at all rather than firing and forgetting.
                //
                // Both are bounded, because offline neither resolves and a person who taps sign out has
                // to end up signed out on this device. Both bounds sit *outside* NonCancellable on
                // purpose: NonCancellable is a Job that never cancels, so a timeout nested inside it
                // could never cancel its own block and the bound would be decoration.
                val (pushCleared, revocationConfirmed) = coroutineScope {
                    val pushClear = async {
                        withTimeoutOrNull(PUSH_CLEAR_TIMEOUT_MS) {
                            repository.clearPushRegistration()
                        }
                    }
                    val revocation = async {
                        notifySignOutWithin(SIGN_OUT_REVOCATION_TIMEOUT_MS) {
                            repository.notifyServerSignOut().getOrThrow()
                        }
                    }
                    pushClear.await() to revocation.await()
                }
                if (pushCleared == null) {
                    // The device stays registered to the departing account until this is done, so it is
                    // recorded and retried at the next launch, while the old session is still valid.
                    PushRegistrationCleanup.markPending(getApplication())
                    Log.w(
                        "AyerViewModel",
                        "Timed out removing the push registration before sign-out; signing out anyway"
                    )
                } else if (pushCleared.isFailure) {
                    PushRegistrationCleanup.markPending(getApplication())
                    Log.w(
                        "AyerViewModel",
                        "Could not remove the push registration before sign-out; signing out anyway",
                        pushCleared.exceptionOrNull()
                    )
                } else {
                    PushRegistrationCleanup.clearPending(getApplication())
                }
                if (!revocationConfirmed) {
                    // Offline, refused, or slower than the bound. The credential is still discarded
                    // below: the sign-out is not conditional on the backend hearing about it.
                    Log.w(
                        "AyerViewModel",
                        "The backend did not confirm the sign-out in time; signing out anyway"
                    )
                }
                val credentialStateCleared = withTimeoutOrNull(PUSH_CLEAR_TIMEOUT_MS) {
                    val cm = credentialManager
                        ?: runCatching { CredentialManager.create(getApplication()) }.getOrNull()
                    cm == null || runCatching { cm.clearCredentialState(ClearCredentialStateRequest()) }.isSuccess
                }
                if (credentialStateCleared == null) {
                    Log.w("AyerViewModel", "Timed out clearing the credential state; signing out anyway")
                }
                withContext(NonCancellable) {
                    runCatching { auth?.signOut() }.onFailure {
                        Log.w("AyerViewModel", "Could not sign out of Firebase; continuing the local sign-out", it)
                    }
                    AyerNotificationManager.recordSignOut(getApplication())
                    try {
                        repository.clearLocalSessionData()
                    } finally {
                        // The account has left. A cleanup that failed must not leave its state, its
                        // paid media or its notifications behind on this device.
                        _rawFriendsList.value = emptyList()
                        _firestoreBlockedUsers.value = emptySet()
                        _privateChatMessages.value = emptyMap()
                        _ageVerificationSubmission.value = null
                        _isUserLoggedIn.value = false
                        sentPaidMediaCache.clear()
                        activePrivateChatFriendId = null
                        // The image cache holds every picture the departed account saw.
                        runCatching { com.example.util.AppImageCache.clear(getApplication()) }
                        runCatching { AyerNotificationManager.cancelAll(getApplication()) }
                    }
                }
                // Last, and genuinely best effort: the tray is already cleared and the app already says
                // signed out, so this can be bounded at five seconds without costing anything anyone
                // can see. The cache holds the departed account's chats and profile and its delete
                // scales with whatever that account accumulated. Bounded outside NonCancellable,
                // because a bound nested inside it can never cancel its own block; a timeout leaves the
                // cache until the next attempt, which is a privacy regression for one launch, not a hang.
                val firestoreReset = withTimeoutOrNull(FIRESTORE_RESET_TIMEOUT_MS) {
                    FirestoreClients.resetAfterSignOut(getApplication())
                }
                if (firestoreReset == null) {
                    Log.w("AyerViewModel", "Timed out clearing the Firestore cache; it stays until the next attempt")
                } else if (firestoreReset.isFailure) {
                    Log.w("AyerViewModel", "Could not clear the Firestore cache; it stays until the next attempt")
                }
            }
        }
    }

    // ==========================================
    // Friendship & Private Chat System (Firestore-backed + Privacy Enforced)
    // ==========================================

    fun currentUserUid(): String = auth?.currentUser?.uid ?: userProfile.value?.uid.orEmpty()

    fun openPrivateChat(friendId: String) {
        val myUid = currentUserUid()
        if (myUid.isBlank() || friendId.isBlank()) return
        if (activePrivateChatFriendId == friendId && privateChatJob?.isActive == true) return
        activePrivateChatFriendId = friendId
        privateChatJob?.cancel()
        _privateChatLoadState.value = ThreadLoadState.LOADING
        privateChatJob = viewModelScope.launch {
            repository.observePrivateChatMessages(
                myUid,
                friendId,
                onSnapshot = { _privateChatLoadState.value = ThreadLoadState.READY },
                onError = { _privateChatLoadState.value = ThreadLoadState.FAILED }
            ).collect { msgs ->
                val hydrated = msgs.map { msg ->
                    val cached = sentPaidMediaCache[msg.id]
                    if (msg.mediaUri == null && msg.senderId == myUid && cached != null) {
                        msg.copy(mediaUri = cached)
                    } else {
                        msg
                    }
                }
                val map = _privateChatMessages.value.toMutableMap()
                map[friendId] = hydrated
                _privateChatMessages.value = map
            }
        }
        // The refund action on a paid message is rebuilt from the server's own record, so it does
        // not depend on this device having watched the delivery fail.
        viewModelScope.launch { seedPaidMediaChargedFromServer() }
    }

    fun closePrivateChat() {
        privateChatJob?.cancel()
        privateChatJob = null
        activePrivateChatFriendId = null
        _privateChatLoadState.value = ThreadLoadState.LOADING
    }

    /** Retry for a private chat thread whose read failed. */
    fun retryPrivateChat() {
        val friendId = activePrivateChatFriendId
        if (friendId.isNullOrBlank()) return
        activePrivateChatFriendId = null
        openPrivateChat(friendId)
    }

    /**
     * Only the uid is sent. The server reads both identities from the profile documents, which only
     * their owners may write, so a name typed by the sender is no longer part of a friend request.
     */
    fun sendFriendRequest(targetUid: String, name: String = "") {
        val myUid = currentUserUid()
        if (targetUid.isBlank() || myUid.isBlank()) {
            _uiNotice.value = msg(R.string.vm_friend_request_invalid_user)
            return
        }
        viewModelScope.launch {
            val res = repository.sendFriendRequest(targetUid = targetUid)
            _uiNotice.value = if (res.isSuccess) {
                // The dialog no longer asks for a name, and the server resolves the identity from the
                // profiles, so a request without one says exactly that instead of showing a blank.
                msg(R.string.vm_friend_request_sent, name.ifBlank { msg(R.string.friends_unknown_user) })
            } else {
                noticeFor(res.exceptionOrNull(), R.string.vm_friend_request_send_failed)
            }
        }
    }

    /**
     * Loads the hosts who are live now, in the order the server sent them.
     *
     * A failed load becomes [com.example.ui.screens.LiveHostsUiState.Failed] and the screen says so;
     * it never becomes an empty list, which would read as "nobody is live".
     */
    fun loadAdminLiveHosts(limit: Int = 50) {
        _liveHostsState.value = com.example.ui.screens.LiveHostsUiState.Loading
        viewModelScope.launch {
            val res = repository.fetchAdminLiveHosts(limit)
            _liveHostsState.value = res.fold(
                onSuccess = { hosts ->
                    com.example.ui.screens.LiveHostsUiState.Ready(
                        hosts.map { it.toLiveHostItem() }
                    )
                },
                onFailure = { com.example.ui.screens.LiveHostsUiState.Failed }
            )
        }
    }

    fun acceptFriendRequest(friendId: String) {
        viewModelScope.launch {
            // The server reads the accepting side's name and country from the profile, so nothing
            // the client could type travels with the acceptance.
            val res = repository.acceptFriendRequest(friendId)
            if (res.isSuccess) {
                _rawFriendsList.value = _rawFriendsList.value.map {
                    if (it.id == friendId) it.copy(status = FriendshipStatus.ACCEPTED, lastMessage = msg(R.string.vm_friendship_accepted_now)) else it
                }
                _uiNotice.value = msg(R.string.vm_friend_request_accepted)
            } else {
                _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_request_accept_failed)
            }
        }
    }

    fun rejectFriendRequest(friendId: String) {
        viewModelScope.launch {
            repository.rejectOrUnfriend(friendId)
            _rawFriendsList.value = _rawFriendsList.value.filter { it.id != friendId }
            _uiNotice.value = msg(R.string.vm_friend_request_rejected)
        }
    }

    fun blockFriend(friendId: String) {
        viewModelScope.launch {
            repository.blockUser(friendId)
            _rawFriendsList.value = _rawFriendsList.value.map {
                if (it.id == friendId) it.copy(status = FriendshipStatus.BLOCKED, lastMessage = msg(R.string.vm_friendship_blocked)) else it
            }
            _uiNotice.value = msg(R.string.vm_user_blocked_all_interactions)
        }
    }

    fun unfriend(friendId: String) {
        viewModelScope.launch {
            // The repository answers Result, and this used to ignore it: a refused or offline
            // delete still dropped the row from the list and told the user it worked, and the
            // friend came back on the next sync. A control that lies about a delete is worse than
            // no control, so the list only changes when the server accepted the removal.
            if (repository.rejectOrUnfriend(friendId).isSuccess) {
                _rawFriendsList.value = _rawFriendsList.value.filter { it.id != friendId }
                _uiNotice.value = msg(R.string.vm_friendship_removed)
            } else {
                _uiNotice.value = msg(R.string.vm_friendship_remove_failed)
            }
        }
    }

    private suspend fun verifyPrivateMessageAllowed(friendId: String): Boolean {
        if (blockedUserIds.value.contains(friendId)) {
            _uiNotice.value = msg(R.string.vm_message_user_blocked)
            return false
        }
        val isFriend = _rawFriendsList.value.any { it.id == friendId && it.status == FriendshipStatus.ACCEPTED }
        val isVerified = userProfile.value?.ageVerified == true
        val check = repository.canSendDirectMessage(friendId, isFriend, isVerified)
        if (check.isFailure) {
            _uiNotice.value = noticeFor(check.exceptionOrNull(), R.string.vm_dm_privacy_blocked)
            return false
        }
        return true
    }

    fun sendPrivateTextMessage(friendId: String, text: String, textColor: String, bgColor: String) {
        if (text.isBlank()) return
        val myUid = currentUserUid()
        viewModelScope.launch {
            if (!verifyPrivateMessageAllowed(friendId)) return@launch
            val newMsg = PrivateChatMessage(
                senderId = myUid.ifBlank { "me" },
                text = text,
                textColorHex = textColor,
                bgColorHex = bgColor,
                timestamp = System.currentTimeMillis()
            )
            val res = repository.sendPrivateMessage(friendId, newMsg)
            if (res.isFailure) {
                _uiNotice.value = noticeFor(res.exceptionOrNull(), R.string.vm_message_send_failed)
            }
        }
    }

    fun sendPrivateMediaMessage(
        friendId: String,
        mediaUri: String,
        priceCoins: Int,
        mediaResId: Int? = null
    ) {
        val myUid = currentUserUid()
        viewModelScope.launch {
            if (!verifyPrivateMessageAllowed(friendId)) return@launch
            val pendingMsg = PrivateChatMessage(
                senderId = myUid.ifBlank { "me" },
                mediaResId = mediaResId,
                mediaUri = mediaUri,
                // The server refuses to unlock a paid image priced above its ceiling, so the
                // app never sets a price that could not be bought. Keep this equal to
                // MAX_PAID_MEDIA_COINS in backend/src/ledgerStore.js.
                mediaPriceCoins = priceCoins.coerceIn(1, MAX_PAID_MEDIA_PRICE_COINS),
                isUnlocked = false,
                unlockProgress = 0f,
                timestamp = System.currentTimeMillis()
            )
            // The picture belongs in Firebase Storage, not inside the message document:
            // a base64 image makes every chat listener download it again and pushes the
            // document toward the 1 MiB limit. Paid images upload to the gated
            // paid_media/ prefix: any signed-in account can read the ordinary chat path,
            // so a buyer with a modified client would otherwise fetch the image without
            // paying. Staged reveal: the client renders four quality tiers and the
            // backend delivers one sharper tier per paid stage, so the buyer's device
            // never holds more image than it paid for. If the bucket is not enabled yet
            // the upload fails and we keep the inline data URI as before.
            // The picker now hands over the local content:// uri, not a pre-encoded data URI, so
            // the image is decoded once here and goes to Storage as bytes. Base64 belongs on the
            // offline fallback only, further down.
            val app = getApplication<Application>()
            val isLocalImage = !StorageMediaHelper.isDataUri(mediaUri) && !StorageMediaHelper.isHttpUrl(mediaUri)
            val localBitmap = if (isLocalImage) {
                MediaImageHelper.decodeScaledBitmap(app, mediaUri).getOrNull()
            } else {
                null
            }
            val chatId = repository.privateChatId(myUid, friendId)
            val tiers = localBitmap?.let { MediaRenditionHelper.renderTiersFromBitmap(it) }
                ?: MediaRenditionHelper.renderTiers(mediaUri)
            var uploadedUri: String? = null
            var tierPaths: List<String>? = null
            if (tiers != null) {
                val urls = mutableListOf<String>()
                for (k in 1..MediaRenditionHelper.TIER_COUNT) {
                    val url = StorageMediaHelper.upload(
                        chatId, myUid, "${pendingMsg.id}_t$k", tiers[k - 1], "image/jpeg", paid = true
                    ).getOrNull()
                    if (url == null) break
                    urls.add(url)
                }
                if (urls.size == MediaRenditionHelper.TIER_COUNT) {
                    uploadedUri = urls.last()
                    tierPaths = (1..MediaRenditionHelper.TIER_COUNT).map {
                        MediaRenditionHelper.tierStoragePath(chatId, myUid, pendingMsg.id, it)
                    }
                }
            }
            // Fallback when renditions cannot be built (not a decodable image): a single
            // gated object, unlocked in one full charge.
            val paidPath = if (uploadedUri == null) {
                // One gated object, unlocked in a single full charge. From the local image it is the
                // highest-quality tier already in memory, so nothing is re-encoded here.
                val singleBytes = if (isLocalImage) tiers?.lastOrNull() else null
                uploadedUri = if (singleBytes != null) {
                    StorageMediaHelper.upload(
                        chatId, myUid, pendingMsg.id, singleBytes, "image/jpeg", paid = true
                    ).getOrNull()
                } else {
                    uploadInlineMediaIfPossible(myUid, friendId, pendingMsg.id, mediaUri, paid = true)
                }
                if (uploadedUri != null) {
                    StorageMediaHelper.paidStoragePath(
                        chatId,
                        myUid,
                        pendingMsg.id,
                        if (singleBytes != null) {
                            "jpg"
                        } else {
                            StorageMediaHelper.extensionForMime(StorageMediaHelper.dataUriMimeType(mediaUri))
                        }
                    )
                } else {
                    null
                }
            } else {
                tierPaths?.last()
            }
            val newMsg = if (uploadedUri != null) {
                pendingMsg.copy(mediaUri = uploadedUri, mediaStoragePath = paidPath, mediaTierPaths = tierPaths)
            } else {
                // The upload did not happen, so the image goes inline. This is the only path that
                // still puts base64 in the document, it is capped by the same ceiling and it shows
                // the same message as before. If even that fails the message is not sent, and the
                // sender is told why rather than losing the picture silently.
                val inline = when {
                    StorageMediaHelper.isDataUri(mediaUri) -> Result.success(mediaUri)
                    localBitmap != null -> MediaImageHelper.encodeBitmapToDataUri(localBitmap)
                    else -> Result.failure(IllegalStateException())
                }
                val dataUri = inline.getOrNull()
                if (dataUri == null) {
                    val reason = inline.exceptionOrNull()?.message
                    _uiNotice.value = if (!reason.isNullOrBlank()) reason else msg(R.string.pchat_image_process_failed)
                    localBitmap?.recycle()
                    return@launch
                }
                pendingMsg.copy(mediaUri = dataUri)
            }
            localBitmap?.recycle()
            val res = repository.sendPrivateMessage(
                friendId,
                newMsg)
            val finalUri = newMsg.mediaUri
            if (res.isSuccess && !finalUri.isNullOrBlank()) {
                sentPaidMediaCache[newMsg.id] = finalUri
            }
            // The image pipeline runs on the upload: one request, after the message exists, and only
            // for bytes that actually went to Storage. A data URI has no object to process, and with
            // the server's flag off nothing is asked at all.
            if (res.isSuccess && !StorageMediaHelper.isDataUri(newMsg.mediaUri)) {
                requestImageDerivatives(chatId, newMsg.id, paid = paidPath != null)
            }
            // The server scores a paid image before anyone can buy it, and only while its own flag is
            // on: with the flag off this answers NotAsked without a request, so the send behaves as it
            // did before this existed. A refusal means the object was deleted and no clearance was
            // written, so the seller hears the server's own sentence rather than "sent".
            val verification = if (res.isSuccess && paidPath != null) {
                repository.verifyPaidChatUpload(
                    chatId = chatId,
                    messageId = newMsg.id,
                    paidStoragePath = paidPath,
                    flagEnabled = featureFlags.value.chatMediaModerationEnabled
                )
            } else {
                com.example.data.ChatMediaVerification.Outcome.NotAsked
            }
            _uiNotice.value = when {
                !res.isSuccess -> noticeFor(res.exceptionOrNull(), R.string.vm_image_send_failed)
                verification is com.example.data.ChatMediaVerification.Outcome.Refused ->
                    verification.message?.takeIf { it.isNotBlank() }
                        ?: msg(R.string.vm_image_send_failed)
                else -> msg(R.string.vm_private_image_sent, newMsg.mediaPriceCoins)
            }
        }
    }

    /**
     * Paid video, same staged system as paid images: four cumulative mp4 renditions, one delivered per
     * paid stage, gated on PAID_VIDEO_ENABLED and the price floor. Refused while chat-media moderation
     * is on - nothing scores a video, so the server will not sell one: its unlock refuses the video and
     * its verify route refuses to score it. The seller hears it here, not a buyer at purchase.
     */
    fun sendPrivateVideoMessage(friendId: String, videoUri: android.net.Uri, priceCoins: Int) {
        if (!featureFlags.value.paidVideoEnabled) {
            _uiNotice.value = msg(R.string.vm_paid_video_not_enabled)
            return
        }
        if (featureFlags.value.chatMediaModerationEnabled) { _uiNotice.value = msg(R.string.vm_paid_video_moderation_on); return }
        val myUid = currentUserUid()
        val app = getApplication<Application>()
        viewModelScope.launch {
            if (!verifyPrivateMessageAllowed(friendId)) return@launch
            val durationMs = com.example.util.VideoRenditionHelper.readDurationMs(app, videoUri)
            if (durationMs == null || !com.example.util.VideoRenditionHelper.isSellable(durationMs)) {
                _uiNotice.value = msg(R.string.vm_video_duration_range, com.example.util.VideoRenditionHelper.MAX_SECONDS)
                return@launch
            }
            _uiNotice.value = msg(R.string.vm_video_preparing)
            val outDir = java.io.File(app.cacheDir, "paid_video_${System.currentTimeMillis()}")
            val files = com.example.util.VideoRenditionHelper.renderStages(app, videoUri, durationMs, outDir)
            if (files == null) {
                outDir.deleteRecursively()
                _uiNotice.value = msg(R.string.vm_video_prepare_failed)
                return@launch
            }
            try {
                if (files.any { it.length() > StorageMediaHelper.MAX_VIDEO_BYTES }) {
                    _uiNotice.value = msg(R.string.vm_video_too_large)
                    return@launch
                }
                // H31: a video is priced by the video's own window (50..600), not the chat-media
                // one. A price outside it listed a clip whose every unlock the server refuses.
                val videoPriceBounds = paidMediaPriceBounds(isVideo = true)
                val pendingMsg = PrivateChatMessage(
                    senderId = myUid.ifBlank { "me" },
                    mediaPriceCoins = priceCoins.coerceIn(videoPriceBounds.first, videoPriceBounds.last),
                    isUnlocked = false,
                    unlockProgress = 0f,
                    mediaKind = "video",
                    mediaDurationMs = durationMs,
                    timestamp = System.currentTimeMillis()
                )
                val chatId = repository.privateChatId(myUid, friendId)
                val urls = mutableListOf<String>()
                for (stage in 1..com.example.util.VideoRenditionHelper.STAGE_COUNT) {
                    val url = StorageMediaHelper.uploadPaidVideoFile(
                        chatId, myUid, "${pendingMsg.id}_v$stage", files[stage - 1]
                    ).getOrNull()
                    if (url == null) break
                    urls.add(url)
                }
                if (urls.size != com.example.util.VideoRenditionHelper.STAGE_COUNT) {
                    _uiNotice.value = msg(R.string.vm_video_upload_failed)
                    return@launch
                }
                val tierPaths = (1..com.example.util.VideoRenditionHelper.STAGE_COUNT).map {
                    com.example.util.VideoRenditionHelper.stageStoragePath(chatId, myUid, pendingMsg.id, it)
                }
                val newMsg = pendingMsg.copy(
                    mediaUri = urls.last(),
                    mediaStoragePath = tierPaths.last(),
                    mediaTierPaths = tierPaths
                )
                val res = repository.sendPrivateMessage(
                    friendId,
                    newMsg)
                // A refused write here is the rules' price window saying no. Reporting it as a
                // failed send hides the one thing the seller can fix (H31).
                val sendError = res.exceptionOrNull()
                _uiNotice.value = when {
                    res.isSuccess -> msg(R.string.vm_private_video_sent, newMsg.mediaPriceCoins)
                    isPriceWindowRefusal(sendError, priceCoins, videoPriceBounds) -> msg(
                        R.string.vm_video_price_refused,
                        MIN_PAID_VIDEO_PRICE_COINS,
                        MAX_PAID_VIDEO_PRICE_COINS
                    )
                    else -> noticeFor(sendError, R.string.vm_video_send_failed)
                }
            } finally {
                outDir.deleteRecursively()
            }
        }
    }

    fun sendVoiceMessage(
        friendId: String,
        durationSec: Int,
        voiceFilePath: String? = null,
        voiceAudioBase64: String? = null
    ) {
        if (durationSec <= 0 || durationSec > MAX_VOICE_NOTE_SECONDS) {
            _uiNotice.value = msg(R.string.vm_voice_note_duration_range, MAX_VOICE_NOTE_SECONDS)
            return
        }
        if (voiceAudioBase64 != null && voiceAudioBase64.length > MAX_VOICE_NOTE_BASE64_CHARS) {
            _uiNotice.value = msg(R.string.vm_voice_note_too_large)
            return
        }
        if (voiceFilePath != null && voiceAudioBase64.isNullOrBlank()) {
            _uiNotice.value = msg(R.string.vm_voice_note_too_long)
            return
        }
        val myUid = currentUserUid()
        viewModelScope.launch {
            if (!verifyPrivateMessageAllowed(friendId)) return@launch
            val pendingMsg = PrivateChatMessage(
                senderId = myUid.ifBlank { "me" },
                text = msg(R.string.vm_voice_note_label, durationSec),
                isVoiceMessage = true,
                voiceDurationSeconds = durationSec,
                voiceFilePath = voiceFilePath,
                voiceAudioBase64 = voiceAudioBase64,
                timestamp = System.currentTimeMillis()
            )
            // The clip goes to Firebase Storage so the document stays small; the inline
            // base64 stays as the fallback while Storage is not enabled.
            val uploadedUrl = uploadInlineMediaIfPossible(myUid, friendId, pendingMsg.id, voiceAudioBase64)
            val newMsg = if (uploadedUrl != null) {
                pendingMsg.copy(voiceFilePath = uploadedUrl, voiceAudioBase64 = null)
            } else {
                pendingMsg
            }
            val res = repository.sendPrivateMessage(friendId, newMsg)
            _uiNotice.value = if (res.isSuccess) {
                msg(R.string.vm_voice_note_sent_ok)
            } else {
                noticeFor(res.exceptionOrNull(), R.string.vm_voice_note_send_failed)
            }
        }
    }

    /**
     * Uploads an inline `data:` payload to Firebase Storage and returns the download URL,
     * or null when the value is not inline media or the upload fails (no bucket yet, no
     * network). Callers keep the inline payload in that case.
     */
    private suspend fun uploadInlineMediaIfPossible(
        myUid: String,
        friendId: String,
        messageId: String,
        inlineValue: String?,
        paid: Boolean = false
    ): String? {
        if (myUid.isBlank() || !StorageMediaHelper.isDataUri(inlineValue)) return null
        return StorageMediaHelper.uploadDataUri(
            chatId = repository.privateChatId(myUid, friendId),
            uid = myUid,
            messageId = messageId,
            dataUri = inlineValue!!,
            paid = paid
        ).getOrNull()
    }

    fun translatePrivateMessage(friendId: String, messageId: String, text: String) {
        val targetLang = if (_appLanguage.value == AppLanguage.ARABIC) "Arabic" else "English"
        viewModelScope.launch {
            val res = aiTranslationService.translateText(text, targetLang)
            res.onSuccess { translated ->
                // Stored under this reader's own key on the message, so it survives closing the app
                // without becoming something the other side can rewrite: the rules let a reader
                // write only their own entry, and let only the author write the message's text.
                repository.updatePrivateMessageTranslation(friendId, messageId, translated)
                val map = _privateChatMessages.value.toMutableMap()
                map[friendId] = (map[friendId] ?: emptyList()).map {
                    if (it.id == messageId) it.copy(translatedText = translated) else it
                }
                _privateChatMessages.value = map
            }.onFailure { err ->
                _uiNotice.value = translationNotice(err, R.string.vm_message_translate_failed)
            }
        }
    }

    fun startCallWithFriend(friend: FriendItem, isVideo: Boolean) {
        val candidate = MatchCandidate(
            id = friend.id,
            name = friend.name,
            age = friend.age,
            country = friend.country,
            countryCode = "AE",
            gender = "ANY",
            language = "العربية",
            bio = "صديق مقرب",
            interests = listOf("دردشة", "تعارف"),
            imageResId = friend.avatarResId
        )
        startCallSession(candidate, isVideo, friendIdForChatLog = friend.id)
    }

    private fun appendCallLogToPrivateChat(
        friendId: String,
        callId: String,
        isVideo: Boolean,
        status: String,
        durationSeconds: Int
    ) {
        val callLabel = if (isVideo) msg(R.string.vm_call_label_video) else msg(R.string.vm_call_label_voice)
        val statusSummary = when (status) {
            // ASCII digits and colon: this string is stored as a message and read on the other
            // person's device, so it cannot depend on this device's locale.
            CallLifecycleState.ENDED.name -> "$callLabel (${String.format(Locale.US, "%02d:%02d", durationSeconds / 60, durationSeconds % 60)})"
            CallLifecycleState.REJECTED.name -> msg(R.string.vm_call_log_label_declined, callLabel)
            CallLifecycleState.MISSED.name, CallLifecycleState.CANCELLED.name -> msg(R.string.vm_call_log_label_missed, callLabel)
            CallLifecycleState.BLOCKED_BUDGET.name -> msg(R.string.vm_call_log_label_budget_blocked, callLabel)
            else -> msg(R.string.vm_call_log_label_incomplete, callLabel)
        }
        val myUid = currentUserUid()
        viewModelScope.launch {
            // A call log is a private message, so it goes through the same gate every other send
            // uses. It used to be appended to the local list first and sent without the gate, with
            // the result dropped: a call log could appear in a chat whose permission excludes the
            // caller, and once the server refused the write it stayed on screen until the next sync.
            val gateAllowed = verifyPrivateMessageAllowed(friendId)
            val callLogMessage = PrivateChatMessage(
                senderId = myUid.ifBlank { "me" },
                text = statusSummary,
                callLogRecordId = callId,
                callLogIsVideo = isVideo,
                callLogStatus = status,
                callLogDurationSeconds = durationSeconds,
                timestamp = System.currentTimeMillis()
            )
            val sent: Result<PrivateChatMessage>? =
                if (gateAllowed) repository.sendPrivateMessage(friendId, callLogMessage) else null
            when (planCallLogAppend(gateAllowed = gateAllowed, sendSucceeded = sent?.isSuccess)) {
                CallLogPlan.REFUSED_BY_GATE -> Unit
                CallLogPlan.SEND_FAILED ->
                    _uiNotice.value = noticeFor(sent?.exceptionOrNull(), R.string.vm_message_send_failed)
                CallLogPlan.APPEND -> {
                    val currentMap = _privateChatMessages.value.toMutableMap()
                    val currentList = currentMap[friendId] ?: emptyList()
                    currentMap[friendId] = currentList + callLogMessage
                    _privateChatMessages.value = currentMap
                }
            }
        }
    }

    fun clearChatHistory(friendId: String) {
        viewModelScope.launch {
            repository.clearOwnPrivateChatMessages(friendId)
            val currentMap = _privateChatMessages.value.toMutableMap()
            currentMap[friendId] = emptyList()
            _privateChatMessages.value = currentMap
            _uiNotice.value = msg(R.string.vm_chat_history_cleared)
        }
    }

    // Privacy Settings State Management (Firestore-backed)
    private val _profileVisibility = MutableStateFlow(com.example.data.model.ProfileVisibilityOption.PUBLIC)
    val profileVisibility = _profileVisibility.asStateFlow()

    private val _directMessagePermission = MutableStateFlow(com.example.data.model.DirectMessagePermission.EVERYONE)
    val directMessagePermission = _directMessagePermission.asStateFlow()

    private val _showOnlineStatus = MutableStateFlow(true)
    val showOnlineStatus = _showOnlineStatus.asStateFlow()

    private val _hideLocationInMatch = MutableStateFlow(false)
    val hideLocationInMatch = _hideLocationInMatch.asStateFlow()

    /**
     * Writes the four privacy switches to the account document and reports whether the write landed.
     *
     * P6-04: the switch used to say "saved" before the request left the device and the answer was
     * dropped on the floor, so an offline tap promised a setting the next snapshot quietly took back.
     */
    private suspend fun persistPrivacyToFirestore(): Result<Unit> {
        val uid = currentUserUid()
        if (uid.isBlank()) return Result.failure(com.example.data.AyerError(R.string.err_login_required))
        return repository.updatePrivacySettings(
            uid = uid,
            profileVisibility = _profileVisibility.value.name,
            directMessagePermission = _directMessagePermission.value.name,
            showOnlineStatus = _showOnlineStatus.value,
            hideLocationInMatch = _hideLocationInMatch.value
        )
    }

    fun setProfileVisibility(option: com.example.data.model.ProfileVisibilityOption) {
        val previous = _profileVisibility.value
        _profileVisibility.value = option
        viewModelScope.launch {
            val result = persistPrivacyToFirestore()
            if (result.isSuccess) {
                _uiNotice.value = msg(R.string.vm_profile_visibility_saved, option.title)
            } else {
                // The switch goes back to the value the account still holds, so the screen and the
                // document never disagree about who can see what.
                _profileVisibility.value = previous
                _uiNotice.value = noticeFor(result.exceptionOrNull(), R.string.vm_privacy_save_failed)
            }
        }
    }

    fun setDirectMessagePermission(permission: com.example.data.model.DirectMessagePermission) {
        val previous = _directMessagePermission.value
        _directMessagePermission.value = permission
        viewModelScope.launch {
            val result = persistPrivacyToFirestore()
            if (result.isSuccess) {
                _uiNotice.value = msg(R.string.vm_dm_permissions_saved, permission.title)
            } else {
                _directMessagePermission.value = previous
                _uiNotice.value = noticeFor(result.exceptionOrNull(), R.string.vm_privacy_save_failed)
            }
        }
    }

    fun setShowOnlineStatus(enabled: Boolean) {
        val previous = _showOnlineStatus.value
        _showOnlineStatus.value = enabled
        viewModelScope.launch {
            val result = persistPrivacyToFirestore()
            if (result.isSuccess) {
                _uiNotice.value = if (enabled) msg(R.string.vm_online_status_visible) else msg(R.string.vm_online_status_hidden)
            } else {
                _showOnlineStatus.value = previous
                _uiNotice.value = noticeFor(result.exceptionOrNull(), R.string.vm_privacy_save_failed)
            }
        }
    }

    fun setHideLocationInMatch(enabled: Boolean) {
        val previous = _hideLocationInMatch.value
        _hideLocationInMatch.value = enabled
        viewModelScope.launch {
            val result = persistPrivacyToFirestore()
            if (result.isSuccess) {
                _uiNotice.value = if (enabled) msg(R.string.vm_match_location_hidden) else msg(R.string.vm_match_location_shown)
            } else {
                _hideLocationInMatch.value = previous
                _uiNotice.value = noticeFor(result.exceptionOrNull(), R.string.vm_privacy_save_failed)
            }
        }
    }

    fun submitUserReport(targetUserId: String, targetUserName: String, reason: String, details: String, chatId: String? = null, messageId: String? = null) {
        viewModelScope.launch {
            val me = userProfile.value
            val reporterId = auth?.currentUser?.uid ?: me?.uid.orEmpty()
            val reporterName = me?.name?.ifBlank { msg(R.string.vm_default_user_name) } ?: msg(R.string.vm_default_user_name)

            val report = com.example.data.model.UserProfileReport(
                targetUserId = targetUserId,
                targetUserName = targetUserName,
                reporterId = reporterId,
                reporterName = reporterName,
                reason = reason,
                details = details,
                chatId = chatId,
                messageId = messageId
            )
            val res = repository.submitUserProfileReport(report)
            _uiNotice.value = if (res.wasReceived) {
                if (ReportReasons.isChildSafety(reason)) {
                    msg(R.string.vm_report_sent_child_safety)
                } else {
                    msg(R.string.vm_report_sent_moderation)
                }
            } else {
                msg(R.string.vm_report_send_failed_retry)
            }
        }
    }

    fun reportFriend(friendId: String, friendName: String = "مستخدم", reason: String = "سلوك غير لائق", details: String = "") {
        submitUserReport(friendId, friendName, reason, details)
    }

    /** Reports one specific paid image: the moderation team gets the exact message reference. */
    fun reportPaidMediaMessage(friendId: String, friendName: String, messageId: String) {
        val myUid = currentUserUid()
        val chatId = if (myUid.isNotBlank()) repository.privateChatId(myUid, friendId) else null
        submitUserReport(friendId, friendName, "محتوى مدفوع غير لائق", "", chatId, messageId)
    }

    /**
     * H33. The stage schedule the server published on the last unlock for a message, keyed by
     * message id. The bubble reads the price of the next stage from here; nothing on the device
     * recomputes it, and an absent entry means the price is not known yet, which shows no price
     * rather than a guess.
     */
    /** The server's own paid-stage count per message, so the wipe jumps to it instead of guessing. */
    private val _paidMediaPaidStages = MutableStateFlow<Map<String, Int>>(emptyMap())
    val paidMediaPaidStages: StateFlow<Map<String, Int>> = _paidMediaPaidStages.asStateFlow()

    private val _paidMediaStageContracts =
        MutableStateFlow<Map<String, com.example.data.repository.AyerRepository.PaidMediaStageContract>>(emptyMap())
    val paidMediaStageContracts: StateFlow<Map<String, com.example.data.repository.AyerRepository.PaidMediaStageContract>> =
        _paidMediaStageContracts.asStateFlow()

    /** The buyer's reveal progress for a paid image, 0..1, or null when nothing is paid. */
    suspend fun paidMediaUnlockProgress(friendId: String, messageId: String): Float? =
        repository.paidMediaUnlockProgress(friendId, messageId)

    /**
     * Unlocks one reveal stage (1..4) of a tiered paid image, or the whole image when
     * [stage] is null. The server charges only that stage's share of the locked price.
     */
    /**
     * Message ids the server charged for and then failed to deliver a copy of. The buyer's coins
     * are gone and the message is still locked, so the refund stays reachable for these.
     */
    private val _paidMediaChargedMessages = MutableStateFlow<Set<String>>(emptySet())
    val paidMediaChargedMessages = _paidMediaChargedMessages.asStateFlow()
    /** The same debts in the order they were recorded, which is the form the store keeps. */
    private var paidMediaChargedEntries: List<com.example.data.local.PaidMediaChargedLedger.Entry> = emptyList()

    /** Records a charged-and-undelivered message in memory and in the store, so a restart keeps it. */
    private fun rememberPaidMediaCharged(chatId: String, messageId: String) {
        val next = com.example.data.local.PaidMediaChargedLedger.add(paidMediaChargedEntries, chatId, messageId)
        paidMediaChargedEntries = next
        // The screen first, then the store, with the write on its own coroutine: a DataStore write
        // suspends on real IO, so awaiting it here would keep the refund affordance off screen
        // until the disk answered, which PaidMediaDeliveryFailureTest catches - the buyer who was
        // just charged would see nothing to tap. A write that fails or is lost to a process death
        // costs the restart case only, and the retry that re-records it costs nothing.
        _paidMediaChargedMessages.value = com.example.data.local.PaidMediaChargedLedger.messageIds(next)
        viewModelScope.launch { runCatching { preferencesStore.setPaidMediaChargedMessageIds(next) } }
    }

    /** Drops it once the stage is delivered or the refund completes. */
    private fun forgetPaidMediaCharged(messageId: String) {
        val next = com.example.data.local.PaidMediaChargedLedger.remove(paidMediaChargedEntries, messageId)
        paidMediaChargedEntries = next
        _paidMediaChargedMessages.value = com.example.data.local.PaidMediaChargedLedger.messageIds(next)
        viewModelScope.launch { runCatching { preferencesStore.setPaidMediaChargedMessageIds(next) } }
    }

    /**
     * Rebuilds the paid-media debt record from the server's own charge rows.
     *
     * The local record only knows what this device watched fail, and its write can be lost to a
     * process death between the charge and the disk. The server has the charge itself and knows
     * which stages never arrived, so a restart asks it and the refund action comes back on the
     * message it belongs to.
     *
     * An answer settles two things and leaves a third alone: a purchase the server says is still
     * owed is added, one it says is settled is dropped - the content arrived, or the money is
     * already back - and a purchase it did not answer for keeps whatever this record holds. Dropping
     * on an omission would take away the only visible way to claim coins nobody has verified either
     * way, which is the loss this record exists to prevent.
     */
    @androidx.annotation.VisibleForTesting
    internal suspend fun seedPaidMediaChargedFromServer() {
        if (!(paidMediaEnabledForTesting ?: featureFlags.value.paidMediaEnabled)) return
        if (!paidMediaRecoveryInFlight.tryEnter()) return
        try {
            val res = paidMediaRecoveryCall?.invoke() ?: repository.paidMediaChargedPurchases()
            val purchases = res.getOrNull() ?: return
            var next = paidMediaChargedEntries
            for (purchase in purchases) {
                next = if (purchase.refunded || purchase.undeliveredCoins <= 0) {
                    com.example.data.local.PaidMediaChargedLedger.remove(next, purchase.messageId)
                } else {
                    // The chat is left empty on purpose: this record's chat column is the friend id
                    // the prune keys on, and the server answers with the chat document's id. These
                    // entries are settled by the server's own answer, which is what also covers the
                    // message having been deleted.
                    com.example.data.local.PaidMediaChargedLedger.merge(
                        next,
                        listOf(com.example.data.local.PaidMediaChargedLedger.Entry("", purchase.messageId))
                    )
                }
            }
            if (next == paidMediaChargedEntries) return
            paidMediaChargedEntries = next
            // Screen first, then the store, for the same reason the session record does it: the
            // bubble must not wait on a disk write to show the action the buyer is owed.
            _paidMediaChargedMessages.value = com.example.data.local.PaidMediaChargedLedger.messageIds(next)
            runCatching { preferencesStore.setPaidMediaChargedMessageIds(next) }
        } finally {
            paidMediaRecoveryInFlight.exit()
        }
    }

    /**
     * Messages whose paid content the seller deleted.
     *
     * The server refuses the unlock with a 410 and writes nothing on the message, so the live
     * listener never changes it and the bubble would offer the unlock for ever. The refusal is the
     * only signal there will ever be, so it is remembered here for the rest of the session.
     */
    private val _paidMediaGoneMessages = MutableStateFlow<Set<String>>(emptySet())
    val paidMediaGoneMessages = _paidMediaGoneMessages.asStateFlow()

    /**
     * The server's price for a message whose seller moved it after the bubble drew the old one. The
     * bubble shows this instead, and the retry sends it, so the buyer is never stuck refusing a
     * price that no longer exists.
     */
    private val _paidMediaPriceOverrides = MutableStateFlow<Map<String, Int>>(emptyMap())
    val paidMediaPriceOverrides = _paidMediaPriceOverrides.asStateFlow()

    fun unlockMediaMessage(
        friendId: String,
        messageId: String,
        price: Int,
        stage: Int? = null,
        // Tells the bubble whether the charge actually landed, so a slice the buyer never paid for
        // is not marked as taken (H35). Null when the caller does not need the answer.
        onResult: ((Boolean) -> Unit)? = null
    ) {
        if (!(paidMediaEnabledForTesting ?: featureFlags.value.paidMediaEnabled)) {
            _uiNotice.value = msg(R.string.vm_paid_content_paused)
            onResult?.invoke(false)
            return
        }
        // The seller deleted this content and the server said so once. Nothing on the message will
        // ever change, so a second tap cannot succeed: it repeats the sentence without spending
        // another charge attempt on a refusal that is already known.
        if (_paidMediaGoneMessages.value.contains(messageId)) {
            _uiNotice.value = msg(R.string.chat_media_removed_by_seller)
            onResult?.invoke(false)
            return
        }
        // Staged reveal charges only this stage's slice of the price; a full unlock needs
        // up to the whole price (the server charges only what is still unpaid).
        // H33: the price of the stage being unlocked is the server's number, published on the last
        // unlock response for this message. The device used to recompute it with float math that
        // merely happened to match. When it is not known the balance check is skipped and the
        // server decides - the buyer is never shown a price the app invented.
        // A seller can move the price after this bubble drew it. Once the server has told us the
        // price it will charge, that is the price the buyer sees and the price the retry agrees to.
        val effectivePrice = _paidMediaPriceOverrides.value[messageId] ?: price
        // Hole 4: the gate compares the balance with the charge the server will actually make for
        // this tap - that stage's slice, or what is still unpaid for the whole image - not with the
        // total, which is what blocked buyers who could afford the stage. No published schedule
        // means no invented number: the server decides.
        val stageContract = _paidMediaStageContracts.value[messageId]
        val stageCost: Int? = when {
            stageContract != null && effectivePrice > 0 ->
                AyerRepository.paidMediaNextCharge(effectivePrice, stage, stageContract)
            stage == null && effectivePrice > 0 -> effectivePrice
            else -> null
        }
        val currentProfile = userProfile.value
        if (stageCost != null && stageCost > 0 && (currentProfile == null || currentProfile.pointsBalance < stageCost)) {
            promptInsufficientCoins(
                msg(R.string.vm_unlock_insufficient_points, stageCost),
                stageCost
            )
            onResult?.invoke(false)
            return
        }

        viewModelScope.launch {
            // The server charges first and then writes isUnlocked + the image onto the
            // message; the live listener brings both back. Nothing is unlocked locally.
            val unlockRes = unlockCall?.invoke(friendId, messageId, stage, effectivePrice)
                ?: repository.unlockPaidMedia(friendId, messageId, stage, effectivePrice)
            onResult?.invoke(unlockRes.isSuccess)
            unlockRes.getOrNull()?.let { contract ->
                // The server's own schedule for the next tap, kept for the bubble.
                _paidMediaStageContracts.value = _paidMediaStageContracts.value + (messageId to contract)
                val paid = contract.deliveredStage ?: contract.chargedStages
                if (paid > 0) {
                    _paidMediaPaidStages.value = _paidMediaPaidStages.value + (messageId to paid)
                }
            }
            if (unlockRes.isSuccess) {
                // The stage arrived, so there is no debt left to give back for this message.
                forgetPaidMediaCharged(messageId)
                val contract = unlockRes.getOrNull()
                // A replay of a stage already paid for charges nothing, so saying "coins deducted"
                // would tell the buyer money moved when it did not (backend wallet.js duplicate).
                if (contract?.duplicate != true) {
                    // A replay charged nothing, so only a real charge is reported as a purchase.
                    ProductAnalytics.track(
                        AnalyticsEvent.PaidMediaPurchased(
                            stage = contract?.deliveredStage ?: (stage ?: 0),
                            stagesCharged = contract?.chargedStages ?: 0,
                            coins = stageCost ?: 0
                        )
                    )
                    _uiNotice.value = if (stage != null && stage < PAID_MEDIA_STAGES) {
                        msg(R.string.vm_unlock_points_deducted_continue, stageCost ?: price)
                    } else {
                        msg(R.string.vm_unlock_success)
                    }
                }
            } else {
                val failure = unlockRes.exceptionOrNull()
                if (failure is AyerRepository.PaidMediaPriceChanged && failure.newPriceCoins > 0) {
                    _paidMediaPriceOverrides.value =
                        _paidMediaPriceOverrides.value + (messageId to failure.newPriceCoins)
                }
                if (failure is AyerRepository.PaidMediaStageOutOfSequence) {
                    // The client asked for a stage ahead of what the server has paid, so this tap
                    // charged nothing: no notice, no refund affordance, nothing to apologise for.
                    // The refusal publishes the same schedule a success does, so the price on
                    // screen and the paid stage are written from it rather than left stale.
                    _paidMediaStageContracts.value = _paidMediaStageContracts.value + (
                        messageId to AyerRepository.PaidMediaStageContract(
                            stagePrices = failure.stagePrices,
                            nextStagePriceCoins = failure.nextStagePriceCoins,
                            deliveredStage = failure.deliveredStage
                        )
                        )
                    if (failure.deliveredStage > 0) {
                        _paidMediaPaidStages.value =
                            _paidMediaPaidStages.value + (messageId to failure.deliveredStage)
                    }
                    // Returning here is the point: the notice call below runs for every failure
                    // and would show the buyer the server's "open the stages in order" on a gesture
                    // that was already in order.
                    return@launch
                } else if (failure is AyerRepository.PaidMediaGone) {
                    // The seller deleted the content. The bubble stops offering the unlock, and a
                    // buyer who already paid for earlier stages keeps the refund path and a balance
                    // that matches the server.
                    _paidMediaGoneMessages.value = _paidMediaGoneMessages.value + messageId
                    if (failure.chargedStages > 0 || failure.chargedTotal > 0) {
                        rememberPaidMediaCharged(friendId, messageId)
                        val refresh = walletRefreshCall
                        if (refresh != null) refresh() else repository.refreshWalletFromBackend()
                    }
                    // The server's own sentence is Arabic whatever the phone is set to, and this is
                    // not a failed payment to apologise for: the app says it in the reader's
                    // language. Returning here is the point - the generic spend notice below would
                    // replace it with the server's text.
                    _uiNotice.value = msg(R.string.chat_media_removed_by_seller)
                    return@launch
                } else if (failure is AyerRepository.PaidMediaChargeWithoutDelivery &&
                    (failure.chargedStages > 0 || failure.chargedTotal > 0)
                ) {
                    // Coins moved and the picture did not arrive. Keep the refund reachable for
                    // this message, and put the server's own balance back on screen: the wallet
                    // summary is only applied on a 2xx, so the figure would otherwise stay at the
                    // pre-charge number.
                    rememberPaidMediaCharged(friendId, messageId)
                    val refresh = walletRefreshCall
                    if (refresh != null) refresh() else repository.refreshWalletFromBackend()
                }
                showSpendFailure(failure, R.string.vm_content_unlock_payment_failed, stageCost ?: price)
            }
        }
    }

    /**
     * Asks for the buyer's coins back on a paid message. The server owns the decision and sends
     * the sentence the buyer reads, so a refusal is shown as the server wrote it, never reworded
     * here: the same call can refund at once, queue a review, or refuse with a reason.
     */
    fun requestPaidMediaRefund(friendId: String, messageId: String) {
        viewModelScope.launch {
            val res = repository.requestPaidMediaRefund(friendId, messageId)
            // The money is back or it is not: a request waiting for a reviewer keeps the
            // affordance, and a completed refund removes it for good.
            if (res.isSuccess) {
                val done = res.getOrNull()?.status
                if (done.equals("REFUNDED", ignoreCase = true) ||
                    done.equals("ALREADY_REFUNDED", ignoreCase = true)
                ) {
                    forgetPaidMediaCharged(messageId)
                }
            }
            _uiNotice.value = if (res.isSuccess) {
                val outcome = res.getOrNull()
                when {
                    outcome == null -> msg(R.string.vm_refund_request_failed)
                    // The money is back but the copy could not be withdrawn: saying only
                    // "refunded" would tell the buyer the file is gone when it is not.
                    // The notice needs an explicit false from the server on either field. A missing field
                    // is unknown and says nothing; a contradictory pair (revoked false with complete
                    // true) still counts as not withdrawn.
                    outcome.status.equals("REFUNDED", ignoreCase = true) &&
                        (outcome.revocationComplete == false || outcome.revocationRevoked == false) ->
                        msg(R.string.vm_refund_revocation_incomplete, outcome.message)
                    // A request waiting for a reviewer needs the id the buyer can quote.
                    outcome.status.equals("PENDING", ignoreCase = true) &&
                        outcome.requestId != null ->
                        msg(R.string.vm_refund_pending_with_id, outcome.message, outcome.requestId.orEmpty())
                    // The refund had already happened and the server answered with it, which is what
                    // a resend deserves. The amount is the server's, never recomputed here.
                    outcome.status.equals("ALREADY_REFUNDED", ignoreCase = true) ->
                        outcome.refundedCoins?.takeIf { it > 0 }?.let { msg(R.string.vm_refund_already_returned, it) }
                            ?: outcome.message
                    else -> outcome.message
                }
            } else {
                noticeFor(res.exceptionOrNull(), R.string.vm_refund_request_failed)
            }
        }
    }

    fun clearUiNotice() {
        _uiNotice.value = null
    }

    override fun onCleared() {
        // P6-03: the notification's hang-up button reaches this view model through a static field.
        // A handler left there after the clear runs on a cancelled scope, so the end never reached
        // the server and the call kept billing. Clearing it first makes the service end the call
        // itself, which is the path it already takes when the process was recreated.
        CallForegroundService.onHangupFromNotification = null
        super.onCleared()
        runCatching { playBillingManager.endConnection() }
        try {
            callLiveKitEngine.disconnect()
        } catch (_: Throwable) {}
        try {
            callAudioRouter.stopCallAudio()
        } catch (_: Throwable) {}
        try {
            callTorchController.release()
        } catch (e: Throwable) {
            // ignore
        }
    }

    /**
     * Seeding and pruning for the paid-media debt record.
     *
     * Declared after every property it touches on purpose: this block reads the preferences
     * store and the private chat map, and an init block runs where it is written, so putting it
     * above either one would read a field that is still null.
     */
    init {
        viewModelScope.launch {
            val stored = preferencesStore.paidMediaChargedMessageIdsFlow.first()
            // The read above suspends, so it can land after the buyer has already been charged for
            // a message this session. Merge rather than assign: the in-memory record is newer than
            // the store, and writing the store's answer over it would take the refund away from the
            // buyer who was just charged - the exact loss this record exists to prevent.
            // PaidMediaDeliveryFailureTest pins it: both its cases were red at head 2f0ef404 while
            // this line assigned.
            // Stored first, so the older entries keep their place and takeLast still drops the
            // oldest. associateBy keeps the last value for a repeated message id, which is the
            // in-memory one: an entry recorded this session as the unknown-chat form Entry("", id)
            // must not be replaced by the store's older chat|id copy, because the in-memory record
            // is the one the buyer is owed against right now.
            val merged = (stored + paidMediaChargedEntries)
                .associateBy { it.messageId }
                .values.toList()
                .takeLast(com.example.data.local.PaidMediaChargedLedger.MAX_IDS)
            paidMediaChargedEntries = merged
            _paidMediaChargedMessages.value = com.example.data.local.PaidMediaChargedLedger.messageIds(merged)
        }
        // Per chat, never across the map: `_privateChatMessages` holds only the chats opened this
        // session, so a prune against every loaded message at once would drop every debt in every
        // chat the buyer has not opened - the loss this record exists to prevent. An entry is
        // dropped only when its own chat is loaded and the message is gone from it.
        //
        // A key in the map is not that load. The map takes one from whichever of a chat's two
        // listeners answers first, and the delivery-failure listener answers with the message list
        // it holds, which is empty until the message listener has answered; the call-log append and
        // the translate reply build one from an empty list as well. So the chat has to be the open
        // one, and its snapshot has to have arrived, before any of its debts are judged.
        viewModelScope.launch {
            _privateChatMessages.collect { threads ->
                if (paidMediaChargedEntries.isEmpty()) return@collect
                val active = activePrivateChatFriendId
                val messages = active?.let { threads[it] }
                val loaded = com.example.data.local.PaidMediaChargedLedger.loadedForPrune(
                    activeChatId = active,
                    isReady = _privateChatLoadState.value == ThreadLoadState.READY,
                    messageIds = messages.orEmpty().map { it.id }.toSet()
                )
                if (loaded.isEmpty()) return@collect
                val pruned = com.example.data.local.PaidMediaChargedLedger.prune(paidMediaChargedEntries, loaded)
                if (pruned != paidMediaChargedEntries) {
                    paidMediaChargedEntries = pruned
                    _paidMediaChargedMessages.value = com.example.data.local.PaidMediaChargedLedger.messageIds(pruned)
                    preferencesStore.setPaidMediaChargedMessageIds(pruned)
                }
            }
        }
    }

    /**
     * The signed thumbnail URL for one chat image, or null when the server has none.
     *
     * Asked from the bubble, once per message, and only for a free image the server recorded a
     * thumbnail for. Every answer that is not a thumbnail is null and the bubble keeps the original,
     * so this can never be the reason an image does not appear.
     */
    suspend fun chatMediaThumbUrl(friendId: String, messageId: String): String? {
        val myUid = currentUserUid()
        val enabled = featureFlags.value.imagePipelineEnabled
        val addressesAThread = myUid.isNotBlank() && friendId.isNotBlank() && messageId.isNotBlank()
        return if (enabled && addressesAThread) {
            repository.chatMediaThumbUrl(repository.privateChatId(myUid, friendId), messageId)
        } else {
            null
        }
    }

    /**
     * Asks the server to make the derivatives for an image that was just uploaded.
     *
     * Fire and forget on purpose: the upload is already the message, and this only decides whether a
     * smaller copy exists beside it. With the server's flag off nothing is asked at all.
     */
    private suspend fun requestImageDerivatives(chatId: String, messageId: String, paid: Boolean) {
        if (!featureFlags.value.imagePipelineEnabled) return
        repository.finalizeChatMedia(chatId, messageId, paid)
    }

    /**
     * The job every coroutine this ViewModel starts on [viewModelScope] hangs off, so a unit test
     * can stop them and wait for them before it hands `Dispatchers.Main` back.
     *
     * A unit test installs a test dispatcher as Main and resets it in `@After`. Some of what this
     * class starts suspends on a real thread - DataStore's own IO scope, Room's query executor - and
     * a continuation that resumes there after the test body has returned dispatches to
     * `Dispatchers.Main`. Resetting Main at that instant is what kotlinx-coroutines-test reports as
     * "Dispatchers.Main is used concurrently with setting it", and that is how
     * PaidMediaRecoverySeedTest failed once on main at 95b2a2fc: its assertion had already passed,
     * and the exception came from `resetMain()` in tearDown. Waiting for these jobs makes the end of
     * a test a point in time rather than a race.
     *
     * Declared at the end of the class on purpose: a seam nobody's code depends on does not need to
     * sit among the seams that production paths read, and moving the lines above it would take every
     * `AyerViewModel.kt:<line>` citation in docs/ with it.
     */
    @androidx.annotation.VisibleForTesting
    internal val workJobForTesting: kotlinx.coroutines.Job
        get() = viewModelScope.coroutineContext[kotlinx.coroutines.Job]!!
}

/**
 * A cancellation is not a failure, and `runCatching` cannot tell the difference. The engine rethrows
 * it so a screen that is gone ends its job; a `runCatching` between the two would catch it again and
 * turn it back into a silent success, which is the swallow this pair of changes exists to close.
 */
private fun <T> Result<T>.rethrowCancellation(): Result<T> =
    onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }
