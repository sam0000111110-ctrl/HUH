package com.example.analytics

import android.util.Log

/**
 * The app's single entry point for product analytics, and the switch that turns it off.
 *
 * Call sites say what happened ([track] with an [AnalyticsEvent]); this object decides whether
 * anything is sent, maps the event, and hands the result to the sink. Nothing else in the app
 * touches the analytics SDK, so "is analytics on" is one rule in one place instead of a condition
 * repeated at every call site.
 *
 * Off is the shipped state, and off means nothing is sent at all: with the flag off [track] returns
 * before the mapper runs and before the sink is touched, which is what
 * `AnalyticsGateTest.flagOffSendsNothing` counts. Everything that decides it defaults to off or
 * absent: the manifest disables collection for the SDK itself, the remembered server answer reads as
 * off, this object starts disabled, and only a server that says yes turns it on. The person's own
 * switch can only ever take that away, never add to it.
 *
 * Why a flag at all: collecting this data is a disclosure. The Play Data safety form and the privacy
 * policy describe a product that does not collect it today
 * (`docs/legal/data-safety-answer-sheet.md`, `docs/legal/privacy-policy.md`), so the code ships dark
 * and the owner turns it on when the forms say what it does. `docs/PRODUCT_ANALYTICS.md` lists
 * exactly what those two documents have to say first, and why turning the flag on without them is a
 * misdeclaration.
 */
object ProductAnalytics {

  private const val TAG = "ProductAnalytics"

  @Volatile
  private var sink: AnalyticsSink? = null

  @Volatile
  private var preferences: AnalyticsPreferences? = null

  @Volatile
  private var serverAllows: Boolean = false

  @Volatile
  private var optedOut: Boolean = false

  @Volatile
  private var enabled: Boolean = false

  /**
   * Called once from `Application.onCreate`, before anything can be tracked.
   *
   * The forced first evaluation is what makes a launch honest in both directions: a device that
   * remembers "on" enables collection before the first event, and a device that remembers "off" -
   * including one that enabled it under an older build - gets an explicit off, which is the only way
   * to undo a `setAnalyticsCollectionEnabled(true)` the SDK persisted from a previous version.
   */
  fun install(preferences: AnalyticsPreferences, sink: AnalyticsSink) {
    this.preferences = preferences
    this.sink = sink
    serverAllows = preferences.readServerFlag()
    optedOut = preferences.readOptOut()
    applyEnabled(force = true)
  }

  /**
   * The server's answer, after a flags fetch. Null means the fetch did not answer and the last
   * answer stands (see [AnalyticsGate]).
   */
  fun applyRemoteFlag(remote: Boolean?) {
    val next = AnalyticsGate.resolveServer(serverAllows, remote)
    if (next != serverAllows) {
      serverAllows = next
      runCatching { preferences?.writeServerFlag(next) }
    }
    applyEnabled()
  }

  /**
   * The person's own answer, from the privacy settings switch. Honoured immediately: collection is
   * switched off in the same call, so an opt-out does not wait for the next launch or flags fetch.
   */
  fun setOptOut(optedOut: Boolean) {
    if (this.optedOut == optedOut) return
    this.optedOut = optedOut
    runCatching { preferences?.writeOptOut(optedOut) }
    applyEnabled()
  }

  fun isOptedOut(): Boolean = optedOut

  fun isEnabled(): Boolean = enabled

  /** Records one event. A no-op when analytics is off, and never throws. */
  fun track(event: AnalyticsEvent) {
    if (!enabled) return
    AnalyticsEventMapper.map(event)?.let { record ->
      runCatching { sink?.log(record) }
        .onFailure { Log.w(TAG, "Could not record the analytics event ${record.name}", it) }
    }
  }

  private fun applyEnabled(force: Boolean = false) {
    val next = AnalyticsGate.isEnabled(serverAllows, optedOut)
    if (!force && next == enabled) return
    enabled = next
    runCatching { sink?.setCollectionEnabled(next) }
  }

  /** Forgets the sink and both answers. Tests only: a process installs once, in the Application. */
  internal fun resetForTesting() {
    sink = null
    preferences = null
    serverAllows = false
    optedOut = false
    enabled = false
  }
}
