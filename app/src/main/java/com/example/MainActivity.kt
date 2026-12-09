package com.example

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.calls.IncomingCallBus
import com.example.data.model.AccountStatus
import com.example.data.remote.BackendPlatformApi
import com.example.ui.AyerViewModel
import com.example.ui.MainScreen
import com.example.ui.locale.AppLanguage
import com.example.ui.locale.ProvideAppLanguage
import com.example.ui.screens.AgeVerificationGateScreen
import com.example.ui.screens.AppUpdateRequiredScreen
import com.example.ui.screens.ScreenCapture
import com.example.ui.screens.requiresUpdate
import com.example.ui.screens.LoginScreen
import com.example.ui.submitAgeVerification
import com.example.ui.theme.AyerTheme
import com.example.util.AppPreferencesStore
import com.example.util.authStateFlow
import com.example.util.configureAppCheck
import com.google.firebase.auth.FirebaseAuth
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.theme.AyerPrimary
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

private const val TOKEN_REFRESH_MIN_INTERVAL_MS = 5 * 60 * 1000L

/**
 * Where a notification tap asked the app to open.
 *
 * The notifications have written a target into the launcher intent for a long time and nothing
 * ever read it, so every tap - a chat message, a mission reminder, an admin call notice, a
 * running call or stream - opened the app on whatever screen it was last left on, or on the
 * first tab after a cold start. The activity reads the target in [MainActivity.onCreate] and
 * [MainActivity.onNewIntent] and leaves it here; the screen tree applies it once it is up.
 *
 * The activity is exported - it is the launcher - so any app on the device can start it with a
 * target of its choosing. That is why the targets are a closed set, why the chat target carries
 * only a partner id that still has to match a friend already in the list, and why the admin
 * target is only honoured for an agent account. A stranger can ask for a screen; it cannot ask
 * for data or for another account's conversation.
 */
object NotificationNav {
    const val EXTRA_NAVIGATE_TO = "EXTRA_NAVIGATE_TO"
    const val EXTRA_CHAT_PARTNER_ID = "EXTRA_CHAT_PARTNER_ID"

    const val TARGET_CHAT = "chat"
    const val TARGET_MISSIONS = "missions"
    const val TARGET_INCOMING_CALL = "incoming_call"
    const val TARGET_CALL_ADMIN = "call_admin"
    const val TARGET_ACTIVE_CALL = "active_call"
    const val TARGET_ACTIVE_STREAM = "active_stream"

    private val knownTargets = setOf(
        TARGET_CHAT,
        TARGET_MISSIONS,
        TARGET_INCOMING_CALL,
        TARGET_CALL_ADMIN,
        TARGET_ACTIVE_CALL,
        TARGET_ACTIVE_STREAM
    )

    data class Request(val target: String, val chatPartnerId: String?)

    private val _request = MutableStateFlow<Request?>(null)
    val request: StateFlow<Request?> = _request.asStateFlow()

    /** Reads the target out of an intent. Unknown or blank targets are ignored, not stored. */
    fun requestFrom(intent: Intent?) {
        val target = intent?.getStringExtra(EXTRA_NAVIGATE_TO)?.trim().orEmpty()
        if (target !in knownTargets) return
        val partnerId = intent?.getStringExtra(EXTRA_CHAT_PARTNER_ID)?.trim()?.takeIf { it.isNotEmpty() }
        _request.value = Request(target = target, chatPartnerId = partnerId)
    }

    /** Reads and clears the pending request, so one tap is never applied twice. */
    fun consume(): Request? {
        val pending = _request.value
        if (pending != null) _request.value = null
        return pending
    }
}

class MainActivity : ComponentActivity() {
    private var lastForcedTokenRefreshMs = 0L

    override fun onDestroy() {
        // The screen-capture guard counts holders across the process; the last activity out clears
        // it, so a holder that never disposed cannot leave FLAG_SECURE on for good. A configuration
        // change is not the last activity out: the manifest declares no configChanges, so a rotation
        // destroys this instance and builds another, and clearing here would drop the flag for the
        // moment between the two - on a screen that may be showing paid media.
        if (!isChangingConfigurations) ScreenCapture.reset()
        super.onDestroy()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureAppCheck(this, intent)
        handleCallIntent(intent)
        // Only on a fresh start: a recreated activity gets the same intent back and would
        // navigate a second time for a tap the user already made.
        if (savedInstanceState == null) NotificationNav.requestFrom(intent)
        enableEdgeToEdge()

        val preferencesStore = AppPreferencesStore(applicationContext)
        val firebaseAuth = runCatching { FirebaseAuth.getInstance() }.getOrNull()

        setContent {
            val isDarkPref by preferencesStore.darkThemeFlow.collectAsStateWithLifecycle(initialValue = null)
            val appLanguage by preferencesStore.appLanguageFlow.collectAsStateWithLifecycle(initialValue = AppLanguage.ARABIC)
            val systemInDark = isSystemInDarkTheme()
            val useDark = isDarkPref ?: systemInDark

            AyerTheme(darkTheme = useDark) {
                ProvideAppLanguage(language = appLanguage) {
                    // The published version floor is read before anything else renders, so a build
                    // below it is stopped at the login screen too. Gating only the signed-in screens
                    // would let an outdated build sign in and then meet 401s it cannot act on.
                    // The answer is computed from the version code compiled into this build and the
                    // number the server published on this launch; nothing is stored, so a build that
                    // was allowed yesterday cannot ride a cached yes.
                    var updateRequired by remember { mutableStateOf(false) }
                    LaunchedEffect(Unit) {
                        updateRequired = requiresUpdate(
                            installedVersionCode = com.example.BuildConfig.VERSION_CODE,
                            publishedMinSupportedVersionCode =
                                BackendPlatformApi.publishedMinSupportedVersionCodeAtLaunch()
                        )
                    }
                    if (updateRequired) {
                        AppUpdateRequiredScreen()
                    } else {
                        AppRootContent(firebaseAuth = firebaseAuth)
                    }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        refreshIdTokenOnForeground()
    }

    /**
     * Token hygiene each time the app comes back to the foreground.
     *
     * The ID token carries the account's claims - ageVerified, banned, vipActive, broadcastLevel -
     * and a token minted before a claim changed keeps the old value until it expires, up to an
     * hour. A claims write can also fail while the app is open (the purchase still succeeds, the
     * badge write is logged), and without this the user would have to force-quit or wait out the
     * token to see what they paid for. Refreshing on return to the foreground closes both, and
     * hides nothing: a failed write is still logged server-side.
     *
     * Throttled to one forced refresh every few minutes, because a user who switches apps often
     * would otherwise mint a token on every switch and Firebase rate-limits that.
     */
    private fun refreshIdTokenOnForeground() {
        val now = System.currentTimeMillis()
        if (now - lastForcedTokenRefreshMs < TOKEN_REFRESH_MIN_INTERVAL_MS) return
        val user = runCatching { FirebaseAuth.getInstance().currentUser }.getOrNull() ?: return
        lastForcedTokenRefreshMs = now
        user.getIdToken(true).addOnFailureListener {
            // A stale token is not fatal: the cached one keeps working until it expires, and the
            // next foreground tries again.
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleCallIntent(intent)
        NotificationNav.requestFrom(intent)
    }

    /**
     * The notification's answer button opens the app with the call id, so the call can be accepted
     * even when the process that received the ring is gone.
     *
     * Only the id is read. This activity is exported - it is the launcher - so any app on the device
     * can start it with any extras it likes. `EXTRA_CALLER_NAME` and `EXTRA_CALL_IS_VIDEO` used to be
     * taken from the intent and put straight on the incoming-call screen, which made the caller's
     * name a value a stranger could type. The name and the call type now come from the server's
     * accept response, which is the only party that knows them, and an id that is not a call ringing
     * for this account is refused by that same response.
     */
    private fun handleCallIntent(intent: Intent?) {
        if (intent?.getBooleanExtra("EXTRA_CALL_ANSWER", false) != true) return
        val callId = intent.getStringExtra("EXTRA_CALL_ID").orEmpty()
        if (callId.isBlank()) return
        IncomingCallBus.requestAnswer(IncomingCallBus.AnswerRequest(callId = callId))
    }
}

@Composable
private fun AppRootContent(firebaseAuth: FirebaseAuth?) {
    val authFlow = remember(firebaseAuth) { firebaseAuth?.authStateFlow() }
    val currentUser by if (authFlow != null) {
        authFlow.collectAsStateWithLifecycle(initialValue = firebaseAuth?.currentUser)
    } else {
        remember { androidx.compose.runtime.mutableStateOf(null) }
    }

    val signedInUser = currentUser
    if (signedInUser == null) {
        LoginScreen(onAuthSuccess = {})
    } else {
        val uid = signedInUser.uid
        key(uid) {
            val viewModel: AyerViewModel = viewModel(key = uid)
            val userProfile by viewModel.userProfile.collectAsStateWithLifecycle()
            val ageSubmission by viewModel.ageVerificationSubmission.collectAsStateWithLifecycle()
            val isSubmittingAge by viewModel.isSubmittingAgeVerification.collectAsStateWithLifecycle()
            val ageError by viewModel.ageVerificationError.collectAsStateWithLifecycle()

            androidx.compose.runtime.LaunchedEffect(viewModel) {
                IncomingCallBus.answerRequest.collect { request ->
                    if (request != null) {
                        val pending = IncomingCallBus.consumeAnswer() ?: return@collect
                        viewModel.acceptIncomingCallById(pending.callId)
                    }
                }
            }

            // Unknown is not allowed on a security field. This used to read a missing status as
            // ACTIVE, so a profile that arrived without one walked straight into the app.
            val accountStatus = AccountStatus.resolve(userProfile?.status, null)
            val canEnterMain = userProfile?.ageVerified == true &&
                userProfile?.underageLocked != true &&
                AccountStatus.isActive(accountStatus)
            // The flow starts with an empty profile, so "not loaded yet" is a blank uid. Without
            // this, a verified user saw the age-verification gate on every cold start until the
            // document arrived, and an offline start left them there with nothing to do.
            val profileLoaded = userProfile?.uid?.isNotBlank() == true

            if (!profileLoaded) {
                StartupProfileGate(onSignOut = { viewModel.logoutUser() })
            } else if (canEnterMain) {
                androidx.compose.runtime.CompositionLocalProvider(
                    com.example.ui.text.LocalAppCopy provides viewModel.appCopy
                ) {
                    MainScreen(viewModel = viewModel)
                }
            } else {
                AgeVerificationGateScreen(
                    userProfile = userProfile,
                    ageSubmission = ageSubmission,
                    isSubmitting = isSubmittingAge,
                    errorMessage = ageError,
                    onSubmitAgeVerification = { dob, acceptedTerms, acceptedPrivacy ->
                        viewModel.submitAgeVerification(dob, acceptedTerms, acceptedPrivacy)
                    },
                    onSignOut = { viewModel.logoutUser() }
                )
            }
        }
    }
}

/**
 * Shown while the profile document is still on its way.
 *
 * It waits instead of guessing, and after a few seconds it says why it is taking so long
 * without taking away the one action that still works offline: signing out.
 */
@Composable
private fun StartupProfileGate(onSignOut: () -> Unit) {
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(8_000)
        slow = true
    }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF030712))
            .testTag("startup_profile_gate"),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(24.dp)
        ) {
            CircularProgressIndicator(color = AyerPrimary, strokeWidth = 3.dp)
            Spacer(Modifier.height(16.dp))
            Text(
                text = stringResource(R.string.startup_profile_loading),
                color = Color.White,
                fontWeight = FontWeight.Bold,
                fontSize = 15.sp,
                textAlign = TextAlign.Center
            )
            if (slow) {
                Spacer(Modifier.height(10.dp))
                Text(
                    text = stringResource(R.string.startup_profile_slow),
                    color = Color(0xFF94A3B8),
                    fontSize = 12.sp,
                    textAlign = TextAlign.Center
                )
                Spacer(Modifier.height(14.dp))
                TextButton(
                    onClick = onSignOut,
                    modifier = Modifier.testTag("startup_sign_out")
                ) {
                    Text(
                        text = stringResource(R.string.up_logout),
                        color = AyerPrimary,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}
