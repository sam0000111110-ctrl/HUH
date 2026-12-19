package com.example.analytics

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The switch: off sends nothing, on sends one event, and the two answers that decide it.
 *
 * `flagOffSendsNothing` is the test the whole flag exists for. Analytics is a disclosure, so a build
 * that has not been declared to collect must send nothing at all - not one event, not a session
 * start of our own - and the only way to hold that promise in a repository that cannot run a device
 * is to count what reaches the sink. The sink here is a fake, so the count is exact.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AnalyticsGateTest {

  private class RecordingSink(private val failOnLog: Boolean = false) : AnalyticsSink {
    val records = mutableListOf<AnalyticsRecord>()
    val collectionStates = mutableListOf<Boolean>()

    override fun setCollectionEnabled(enabled: Boolean) {
      collectionStates += enabled
    }

    override fun log(record: AnalyticsRecord) {
      if (failOnLog) throw IllegalStateException("the sink is broken")
      records += record
    }
  }

  private class MemoryPreferences(
    private var serverFlag: Boolean = false,
    private var optedOut: Boolean = false
  ) : AnalyticsPreferences {
    var serverWrites = 0
      private set
    var optOutWrites = 0
      private set

    override fun readServerFlag(): Boolean = serverFlag

    override fun writeServerFlag(enabled: Boolean) {
      serverFlag = enabled
      serverWrites += 1
    }

    override fun readOptOut(): Boolean = optedOut

    override fun writeOptOut(optedOut: Boolean) {
      this.optedOut = optedOut
      optOutWrites += 1
    }
  }

  @Before
  fun setUp() {
    ProductAnalytics.resetForTesting()
  }

  @After
  fun tearDown() {
    ProductAnalytics.resetForTesting()
  }

  @Test
  fun `flag off sends nothing`() {
    val sink = RecordingSink()
    ProductAnalytics.install(MemoryPreferences(serverFlag = false), sink)

    ProductAnalytics.track(AnalyticsEvent.AppOpen)
    ProductAnalytics.track(AnalyticsEvent.SignUpCompleted)
    ProductAnalytics.track(AnalyticsEvent.GiftSent("gift_rose", 25, false))

    assertFalse(ProductAnalytics.isEnabled())
    assertEquals(0, sink.records.size)
  }

  @Test
  fun `installing with the flag off switches the SDK off explicitly`() {
    val sink = RecordingSink()
    ProductAnalytics.install(MemoryPreferences(serverFlag = false), sink)

    // Explicit, not merely absent: the SDK persists a previous setAnalyticsCollectionEnabled(true)
    // across app versions, so a launch that only stays silent would keep sending.
    assertEquals(listOf(false), sink.collectionStates)
  }

  @Test
  fun `flag on sends the mapped event`() {
    val sink = RecordingSink()
    ProductAnalytics.install(MemoryPreferences(serverFlag = true), sink)

    ProductAnalytics.track(AnalyticsEvent.AppOpen)

    assertTrue(ProductAnalytics.isEnabled())
    assertEquals(listOf(true), sink.collectionStates)
    assertEquals(1, sink.records.size)
    assertEquals("app_open", sink.records.first().name)
    assertEquals(emptyMap<String, Any>(), sink.records.first().params)
  }

  @Test
  fun `the server's yes turns it on and is remembered`() {
    val prefs = MemoryPreferences(serverFlag = false)
    val sink = RecordingSink()
    ProductAnalytics.install(prefs, sink)

    ProductAnalytics.applyRemoteFlag(true)
    ProductAnalytics.track(AnalyticsEvent.AppOpen)

    assertTrue(ProductAnalytics.isEnabled())
    assertTrue(prefs.readServerFlag())
    assertEquals(1, sink.records.size)
  }

  @Test
  fun `the server's no turns it off and is remembered`() {
    val prefs = MemoryPreferences(serverFlag = true)
    val sink = RecordingSink()
    ProductAnalytics.install(prefs, sink)

    ProductAnalytics.applyRemoteFlag(false)
    ProductAnalytics.track(AnalyticsEvent.AppOpen)

    assertFalse(ProductAnalytics.isEnabled())
    assertFalse(prefs.readServerFlag())
    assertEquals(0, sink.records.size)
    assertEquals(listOf(true, false), sink.collectionStates)
  }

  @Test
  fun `a failed fetch keeps the last answer, in both directions`() {
    ProductAnalytics.install(MemoryPreferences(serverFlag = false), RecordingSink())
    ProductAnalytics.applyRemoteFlag(null)
    assertFalse(ProductAnalytics.isEnabled())

    ProductAnalytics.resetForTesting()
    ProductAnalytics.install(MemoryPreferences(serverFlag = true), RecordingSink())
    ProductAnalytics.applyRemoteFlag(null)
    assertTrue(ProductAnalytics.isEnabled())
  }

  @Test
  fun `the person's opt-out stops collection immediately and is remembered`() {
    val prefs = MemoryPreferences(serverFlag = true)
    val sink = RecordingSink()
    ProductAnalytics.install(prefs, sink)
    assertTrue(ProductAnalytics.isEnabled())

    ProductAnalytics.setOptOut(true)

    // No restart, no next fetch: the SDK is switched off inside the same call.
    assertFalse(ProductAnalytics.isEnabled())
    assertTrue(ProductAnalytics.isOptedOut())
    assertTrue(prefs.readOptOut())
    assertEquals(listOf(true, false), sink.collectionStates)

    ProductAnalytics.track(AnalyticsEvent.AppOpen)
    assertEquals(0, sink.records.size)

    // And the choice survives the next launch, which is the only reason it is on disk.
    ProductAnalytics.resetForTesting()
    val nextSink = RecordingSink()
    ProductAnalytics.install(prefs, nextSink)
    assertFalse(ProductAnalytics.isEnabled())
    assertEquals(listOf(false), nextSink.collectionStates)
  }

  @Test
  fun `the person cannot turn it on when the server says no`() {
    ProductAnalytics.install(MemoryPreferences(serverFlag = false), RecordingSink())
    ProductAnalytics.setOptOut(false)
    assertFalse(ProductAnalytics.isEnabled())
  }

  @Test
  fun `the gate is the two answers together`() {
    assertTrue(AnalyticsGate.isEnabled(serverAllows = true, optedOut = false))
    assertFalse(AnalyticsGate.isEnabled(serverAllows = true, optedOut = true))
    assertFalse(AnalyticsGate.isEnabled(serverAllows = false, optedOut = false))
    assertFalse(AnalyticsGate.isEnabled(serverAllows = false, optedOut = true))
  }

  @Test
  fun `the server's answer is the last one that arrived, or the remembered one`() {
    assertTrue(AnalyticsGate.resolveServer(stored = false, remote = true))
    assertFalse(AnalyticsGate.resolveServer(stored = true, remote = false))
    assertTrue(AnalyticsGate.resolveServer(stored = true, remote = null))
    assertFalse(AnalyticsGate.resolveServer(stored = false, remote = null))
  }

  @Test
  fun `a broken sink does not break the caller`() {
    ProductAnalytics.install(MemoryPreferences(serverFlag = true), RecordingSink(failOnLog = true))
    // The point is that this returns rather than throwing: a gift that was charged must not fail
    // because the analytics SDK did.
    ProductAnalytics.track(AnalyticsEvent.AppOpen)
  }

  @Test
  fun `an event whose field cannot be mapped still counts, without that field`() {
    val sink = RecordingSink()
    ProductAnalytics.install(MemoryPreferences(serverFlag = true), sink)
    ProductAnalytics.track(AnalyticsEvent.MatchStarted("nonsense"))
    assertEquals(1, sink.records.size)
    assertEquals(emptyMap<String, Any>(), sink.records.first().params)
  }
}
