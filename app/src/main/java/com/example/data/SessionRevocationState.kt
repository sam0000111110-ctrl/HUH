package com.example.data

import com.example.R
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The one place a refused session is noticed, and the one place the handling of it is remembered.
 *
 * The refusal arrives on whichever authenticated call happened to be in flight - a sync, a wallet
 * read, a message send - so it is detected in the HTTP client rather than at each call site. What
 * happened then has to outlive the ViewModel: signing out drops the Firebase user, the app builds
 * one ViewModel per uid, and the loop this guards against spans exactly that boundary. A guard
 * living in the ViewModel would start from zero after every sign-in and never see the second
 * refusal.
 *
 * With `AUTH_REVOKE_ON_LOGOUT` off on the server this is never touched: no call answers
 * `TOKEN_REVOKED`, so nothing here runs and the app behaves exactly as it does today.
 *
 * A class rather than an object so the rules can be tested on a fresh instance; the app uses the
 * single instance behind [SessionRevocationState].
 */
internal class SessionRevocation {

    private val guard = SessionRevocationGuard()

    private var handled = 0L
    private val _revocations = MutableStateFlow(0L)

    /** Bumped once per refused session. The signed-in screen reacts to each new bump. */
    val revocations: StateFlow<Long> = _revocations.asStateFlow()

    /**
     * Set while the login screen must not sign in on its own. This is how the loop ends: the second
     * refusal in a row signs out and stops, so the person has to ask for the sign-in themselves.
     */
    @Volatile
    var autoSignInSuppressed: Boolean = false
        private set

    /**
     * The sentence the login screen shows, if there is one. Resolved where it is drawn.
     *
     * A flow, not a plain field: a refusal can land while the login screen is already composed, and
     * a field read during composition would leave that sentence off the screen until something else
     * redrew it.
     */
    private val _notice = MutableStateFlow<Int?>(null)
    val notice: StateFlow<Int?> = _notice.asStateFlow()

    val noticeResId: Int? get() = _notice.value

    /**
     * Which session this process is on.
     *
     * Bumped when a sign-in succeeds and when a sign-out starts, so a refusal can be matched to the
     * session that asked for it. A request sent before the bump and answered after it is about a
     * session that is over.
     */
    private val generation = AtomicLong(0)
    val currentGeneration: Long get() = generation.get()

    @Synchronized
    fun onRevoked(nowMs: Long): SessionRevocationGuard.Action {
        val action = guard.onRevoked(nowMs)
        _notice.value = when (action) {
            SessionRevocationGuard.Action.SIGN_IN_AGAIN -> R.string.session_revoked_signing_in_again
            SessionRevocationGuard.Action.STOP_AND_TELL -> R.string.session_revoked_sign_in_again
        }
        if (action == SessionRevocationGuard.Action.STOP_AND_TELL) {
            autoSignInSuppressed = true
        }
        handled += 1
        _revocations.value = handled
        return action
    }

    /** A sign-in the app believes worked; only this can make a later refusal a loop. */
    fun onSignInSucceeded() {
        generation.incrementAndGet()
        guard.onSignInSucceeded()
        _notice.value = null
    }

    /**
     * The sign-out sequence has begun. Everything already in flight was sent under the old
     * session, so its answers must not act on the new one.
     */
    fun onSignOutStarted() {
        generation.incrementAndGet()
    }

    /** The person asked to sign in, so the automatic path is allowed again. */
    fun onUserAskedToSignIn() {
        autoSignInSuppressed = false
    }
}

/** The process-wide instance the app uses. */
internal object SessionRevocationState {

    private val impl = SessionRevocation()

    val revocations: StateFlow<Long> get() = impl.revocations

    val autoSignInSuppressed: Boolean get() = impl.autoSignInSuppressed

    val noticeResId: Int? get() = impl.noticeResId

    /** The login screen draws this, so a refusal that lands late still reaches the person. */
    val notice: StateFlow<Int?> get() = impl.notice

    /** The session this process is on; a refusal from an older one is dropped. */
    val generation: Long get() = impl.currentGeneration

    fun onRevoked(nowMs: Long): SessionRevocationGuard.Action = impl.onRevoked(nowMs)

    fun onSignInSucceeded() = impl.onSignInSucceeded()

    fun onSignOutStarted() = impl.onSignOutStarted()

    fun onUserAskedToSignIn() = impl.onUserAskedToSignIn()
}
