package com.example.calls

import com.squareup.moshi.Moshi
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallReliabilityConfigTest {

  private class FakeCache(var stored: CallReliabilityConfigDto? = null) : CallReliabilityCache {
    var writes = 0
    override fun read(): CallReliabilityConfigDto? = stored
    override fun write(config: CallReliabilityConfigDto) {
      stored = config
      writes += 1
    }
  }

  private val adapter = Moshi.Builder().build().adapter(CallReliabilityConfigDto::class.java)

  @Test
  fun `every flag defaults to off`() {
    val config = CallReliabilityConfigDto()
    val onFlags = listOf(
      config.flags.graceHangup,
      config.flags.incomingCallUi,
      config.flags.telemetry,
      config.flags.stateMachine,
      config.flags.signalingReliability,
      config.flags.fastDeathDetection,
      config.flags.recoveryLadder,
      config.flags.networkChangeTrigger,
      config.flags.turnConfig,
      config.flags.honestConnected,
      config.flags.startupSpeed,
      config.flags.osSurvival,
      config.flags.interruptions,
      config.flags.degradationLadder,
      config.flags.causeAttribution,
      config.flags.audioPriority,
      config.flags.dataSaver
    ).filter { it }
    assertTrue("no flag may default to on, found $onFlags", onFlags.isEmpty())
  }

  @Test
  fun `sanitized clamps every threshold into its safe range`() {
    val hostile = CallReliabilityConfigDto(
      grace = CallGraceConfigDto(peerLeaveGraceMs = -9000, roomDisconnectGraceMs = 900_000, webhookLeaveGraceMs = 900_000),
      telemetry = CallTelemetryConfigDto(localSampleMs = 1, serverSampleMs = 1, retentionDays = 5000, mosHysteresisMs = -1, oneWayAudioWindowMs = 1),
      stateMachine = CallStateMachineConfigDto(rejoinWindowMs = -1, zombieTimeoutMs = 1, heartbeatMs = 1),
      recovery = CallRecoveryConfigDto(firstWaitMs = -1, iceRestartTimeoutMs = 1, relayTimeoutMs = 1, rebuildTimeoutMs = 1, maxAttempts = 99, circuitBreakerFailures = 0),
      death = CallDeathConfigDto(heartbeatMs = 1, packetStallMs = 1),
      turn = CallTurnConfigDto(credentialTtlSeconds = 1, forceRelayAfterFailures = 0),
      degrade = CallDegradeConfigDto(downswitchSamples = 0, upswitchStableMs = 1, cooldownMs = 1, videoBitrateMobileKbps = 1, videoBitrateTurnKbps = 1, audioBitrateKbps = 1, degradationScoreThreshold = 0, recoveryScoreThreshold = 9),
      incoming = CallIncomingConfigDto(pushRetryCount = 99, pushRetryIntervalMs = 1, notificationTimeoutMs = 1)
    ).sanitized()

    assertEquals(0, hostile.grace.peerLeaveGraceMs)
    assertEquals(20000, hostile.grace.roomDisconnectGraceMs)
    assertEquals(30000, hostile.grace.webhookLeaveGraceMs)
    assertEquals(1000, hostile.telemetry.localSampleMs)
    assertEquals(2000, hostile.telemetry.serverSampleMs)
    assertEquals(90, hostile.telemetry.retentionDays)
    assertEquals(0, hostile.telemetry.mosHysteresisMs)
    assertEquals(2000, hostile.telemetry.oneWayAudioWindowMs)
    assertEquals(0, hostile.stateMachine.rejoinWindowMs)
    assertEquals(10000, hostile.stateMachine.zombieTimeoutMs)
    assertEquals(500, hostile.stateMachine.heartbeatMs)
    assertEquals(0, hostile.recovery.firstWaitMs)
    assertEquals(2000, hostile.recovery.iceRestartTimeoutMs)
    assertEquals(5, hostile.recovery.maxAttempts)
    assertEquals(1, hostile.recovery.circuitBreakerFailures)
    assertEquals(500, hostile.death.heartbeatMs)
    assertEquals(1000, hostile.death.packetStallMs)
    assertEquals(600, hostile.turn.credentialTtlSeconds)
    assertEquals(1, hostile.turn.forceRelayAfterFailures)
    assertEquals(1, hostile.degrade.downswitchSamples)
    assertEquals(2000, hostile.degrade.upswitchStableMs)
    assertEquals(1000, hostile.degrade.cooldownMs)
    assertEquals(100, hostile.degrade.videoBitrateMobileKbps)
    assertEquals(8, hostile.degrade.audioBitrateKbps)
    assertEquals(1, hostile.degrade.degradationScoreThreshold)
    assertEquals(5, hostile.degrade.recoveryScoreThreshold)
    assertEquals(10, hostile.incoming.pushRetryCount)
    assertEquals(1000, hostile.incoming.pushRetryIntervalMs)
    assertEquals(5000, hostile.incoming.notificationTimeoutMs)
  }

  @Test
  fun `a missing section keeps its bundled default and an unknown flag is ignored`() {
    val parsed = adapter.fromJson("""{"flags":{"telemetry":true,"madeUpFlag":true}}""")!!
    assertTrue(parsed.flags.telemetry)
    assertFalse(parsed.flags.graceHangup)
    assertEquals(CallGraceConfigDto().peerLeaveGraceMs, parsed.grace.peerLeaveGraceMs)
    assertEquals(CallDegradeConfigDto().videoBitrateTurnKbps, parsed.degrade.videoBitrateTurnKbps)
  }

  @Test
  fun `the store starts on defaults when nothing is cached and nothing loads`() = runBlocking {
    val store = CallReliabilityStore(FakeCache()) { null }
    assertFalse(store.isOn { it.telemetry })
    assertEquals(5000, store.snapshot().grace.peerLeaveGraceMs)
    assertFalse(store.refresh())
  }

  @Test
  fun `a cached config is used before any network call`() {
    val cache = FakeCache(CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(telemetry = true)))
    val store = CallReliabilityStore(cache) { throw AssertionError("must not fetch on construction") }
    assertTrue(store.isOn { it.telemetry })
  }

  @Test
  fun `a successful refresh replaces the config and is persisted`() = runBlocking {
    val cache = FakeCache()
    val store = CallReliabilityStore(cache) {
      CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(graceHangup = true), grace = CallGraceConfigDto(peerLeaveGraceMs = 3000))
    }
    assertTrue(store.refresh())
    assertTrue(store.isOn { it.graceHangup })
    assertEquals(3000, store.snapshot().grace.peerLeaveGraceMs)
    assertEquals(1, cache.writes)
    assertEquals(3000, cache.stored?.grace?.peerLeaveGraceMs)
  }

  @Test
  fun `a failed refresh keeps the previous config`() = runBlocking {
    val cache = FakeCache(CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(recoveryLadder = true)))
    val store = CallReliabilityStore(cache) { null }
    assertFalse(store.refresh())
    assertTrue(store.isOn { it.recoveryLadder })
    assertEquals(0, cache.writes)
  }

  @Test
  fun `an absurd served value is clamped before it reaches a call`() = runBlocking {
    val store = CallReliabilityStore(FakeCache()) {
      CallReliabilityConfigDto(grace = CallGraceConfigDto(peerLeaveGraceMs = 999_999))
    }
    store.refresh()
    assertEquals(15000, store.snapshot().grace.peerLeaveGraceMs)
  }

  @Test
  fun `the codec round-trips a config and tolerates a corrupt value`() {
    val config = CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(telemetry = true))
    val decoded = CallReliabilityCodec.decode(CallReliabilityCodec.encode(config))
    assertEquals(config.flags, decoded?.flags)
    assertEquals(null, CallReliabilityCodec.decode("{not json"))
    assertEquals(null, CallReliabilityCodec.decode(""))
  }
}
