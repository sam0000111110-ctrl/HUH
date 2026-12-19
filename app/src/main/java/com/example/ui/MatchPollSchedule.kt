package com.example.ui

/**
 * How often the match screen asks the server whether a partner has arrived.
 *
 * One request every two seconds per waiting user is the largest avoidable load in the system: at the
 * 1,000-concurrent launch target it is up to 500 requests per second from people who are only
 * waiting, against a measured pass line of about 600 rps for the whole mixed workload
 * (`docs/LOAD_TEST_2026-12-18.md`).
 *
 * Behind `MATCH_POLL_BACKOFF_ENABLED` (`docs/FLAG_REGISTER.md`, published to the app as
 * `featureFlags.matchPollBackoffEnabled`) the cadence keeps [FAST_INTERVAL_MS] for the first
 * [FAST_WINDOW_SECONDS] of a wait, so the common case - somebody already in the queue - still feels
 * instant, and then backs off to [SLOW_INTERVAL_MS]. With the flag off every wait gets
 * [FAST_INTERVAL_MS], which is the interval the app has always used.
 *
 * The elapsed wait comes from the number the screen already shows (`matchWaitSeconds`), which is the
 * server's own count of how long this user has been in the queue, set by the join response and
 * refreshed by every poll. The client keeps no second clock that could disagree with it.
 */
internal object MatchPollSchedule {
    /** Today's interval, and the one that stays for the first seconds of a wait. */
    const val FAST_INTERVAL_MS = 2_000L

    /** How long a wait stays on [FAST_INTERVAL_MS] before backing off, when the flag is on. */
    const val FAST_WINDOW_SECONDS = 8

    /** The interval after the fast window, when the server says the flag is on. */
    const val SLOW_INTERVAL_MS = 5_000L

    /**
     * The delay before the next poll, given how long this user has been waiting and whether the
     * server turned the backoff on. Flag off is the old constant for every wait.
     */
    fun intervalMs(elapsedWaitSeconds: Int, backoffEnabled: Boolean): Long =
        if (backoffEnabled && elapsedWaitSeconds >= FAST_WINDOW_SECONDS) SLOW_INTERVAL_MS else FAST_INTERVAL_MS
}
