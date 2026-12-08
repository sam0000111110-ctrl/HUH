package com.example.calls

import android.content.Context
import android.content.SharedPreferences
import androidx.annotation.Keep
import com.squareup.moshi.JsonClass
import com.squareup.moshi.Moshi

/**
 * Call-reliability configuration, as served by `GET /api/config/call-reliability`.
 *
 * Two rules from the reliability plan are enforced here:
 *  - every behaviour change is a flag, and every flag defaults to OFF, so an app that never
 *    reaches the server behaves exactly like today's build;
 *  - the server owns the thresholds, but the app clamps whatever arrives into the same safe
 *    bounds the server uses. A bad or hostile value can never create a negative grace period
 *    or a sampling loop that spins.
 *
 * Nothing in this file changes call behaviour on its own: the call paths read
 * [CallReliabilityStore.snapshot] only when their own flag is on.
 */
@Keep
@JsonClass(generateAdapter = true)
data class CallReliabilityFlagsDto(
  val graceHangup: Boolean = false,
  val incomingCallUi: Boolean = false,
  val telemetry: Boolean = false,
  val stateMachine: Boolean = false,
  val signalingReliability: Boolean = false,
  val fastDeathDetection: Boolean = false,
  val recoveryLadder: Boolean = false,
  val networkChangeTrigger: Boolean = false,
  val honestConnected: Boolean = false,
  val startupSpeed: Boolean = false,
  val osSurvival: Boolean = false,
  val interruptions: Boolean = false,
  val degradationLadder: Boolean = false,
  val causeAttribution: Boolean = false,
  val audioPriority: Boolean = false,
  val dataSaver: Boolean = false,
  /**
   * Rejoin a live room whose connection dropped, with a fresh token, instead of leaving the viewer
   * on the connecting screen. Absent from the server's payload resolves to false, which is the
   * shipped default: a field the server does not send must never throw here.
   */
  val streamClientRecovery: Boolean = false,
  /**
   * Keep the host's own broadcast in a foreground service, so the camera and the microphone are
   * not stopped when the host leaves the app or the screen goes off. Absent from the server's
   * payload resolves to false, which is the shipped default: the service is never started.
   */
  val streamForeground: Boolean = false,
  /**
   * Say every few seconds that this host is still publishing, so the server can tell a quiet room
   * from a dead publish. Absent from the server's payload resolves to false: nothing is sent.
   */
  val streamHeartbeat: Boolean = false
)

@Keep
@JsonClass(generateAdapter = true)
data class CallGraceConfigDto(
  val peerLeaveGraceMs: Int = 5000,
  val roomDisconnectGraceMs: Int = 8000,
  val webhookLeaveGraceMs: Int = 10000
)

@Keep
@JsonClass(generateAdapter = true)
data class CallTelemetryConfigDto(
  val localSampleMs: Int = 2000,
  val serverSampleMs: Int = 5000,
  val retentionDays: Int = 30,
  val mosHysteresisMs: Int = 4000,
  val oneWayAudioWindowMs: Int = 6000
)

@Keep
@JsonClass(generateAdapter = true)
data class CallStateMachineConfigDto(
  val rejoinWindowMs: Int = 30000,
  val zombieTimeoutMs: Int = 60000,
  val heartbeatMs: Int = 5000
)

@Keep
@JsonClass(generateAdapter = true)
data class CallRecoveryConfigDto(
  val firstWaitMs: Int = 2000,
  val iceRestartTimeoutMs: Int = 5000,
  val relayTimeoutMs: Int = 8000,
  val rebuildTimeoutMs: Int = 10000,
  val maxAttempts: Int = 3,
  val circuitBreakerFailures: Int = 2
)

@Keep
@JsonClass(generateAdapter = true)
data class CallDeathConfigDto(
  val heartbeatMs: Int = 1000,
  val packetStallMs: Int = 3000
)

@Keep
@JsonClass(generateAdapter = true)
data class CallTurnConfigDto(
  val credentialTtlSeconds: Int = 3600,
  val forceRelayAfterFailures: Int = 2
)

@Keep
@JsonClass(generateAdapter = true)
data class CallDegradeConfigDto(
  val downswitchSamples: Int = 3,
  val upswitchStableMs: Int = 15000,
  val cooldownMs: Int = 10000,
  val videoBitrateMobileKbps: Int = 600,
  val videoBitrateTurnKbps: Int = 400,
  val audioBitrateKbps: Int = 32,
  val degradationScoreThreshold: Int = 3,
  val recoveryScoreThreshold: Int = 4
)

@Keep
@JsonClass(generateAdapter = true)
data class CallIncomingConfigDto(
  val pushRetryCount: Int = 4,
  val pushRetryIntervalMs: Int = 5000,
  val notificationTimeoutMs: Int = 45000
)

@Keep
@JsonClass(generateAdapter = true)
data class CallRolloutConfigDto(
  // Share of users (0..100) who get the call-reliability flags that are on. The rest stay on
  // the old behaviour and form the control group. 100 keeps today's meaning of a flag.
  val percent: Int = 100
)

/**
 * Stable cohort assignment: the same user always lands in the same bucket (FNV-1a of the uid
 * modulo 100), so a user never flips between treated and control. The server uses the same
 * function (`isInRolloutCohort` in `backend/src/callReliability.js`); both are pinned to the
 * same test vectors.
 */
object CallRollout {
  fun bucket(uid: String): Int {
    var hash = 0x811C9DC5L
    for (b in uid.toByteArray(Charsets.UTF_8)) {
      hash = hash xor (b.toLong() and 0xFF)
      hash = (hash * 0x01000193L) and 0xFFFFFFFFL
    }
    return (hash % 100L).toInt()
  }

  fun inCohort(uid: String?, percent: Int): Boolean {
    if (percent >= 100) return true
    if (percent <= 0 || uid.isNullOrBlank()) return false
    return bucket(uid) < percent
  }

  /** The config with every flag off when this user is in the control group. */
  fun effective(config: CallReliabilityConfigDto, uid: String?): CallReliabilityConfigDto {
    return if (inCohort(uid, config.rollout.percent)) config else config.copy(flags = CallReliabilityFlagsDto())
  }
}

@Keep
@JsonClass(generateAdapter = true)
data class CallReliabilityConfigDto(
  val version: Int = 1,
  val flags: CallReliabilityFlagsDto = CallReliabilityFlagsDto(),
  val grace: CallGraceConfigDto = CallGraceConfigDto(),
  val telemetry: CallTelemetryConfigDto = CallTelemetryConfigDto(),
  val stateMachine: CallStateMachineConfigDto = CallStateMachineConfigDto(),
  val recovery: CallRecoveryConfigDto = CallRecoveryConfigDto(),
  val death: CallDeathConfigDto = CallDeathConfigDto(),
  val turn: CallTurnConfigDto = CallTurnConfigDto(),
  val degrade: CallDegradeConfigDto = CallDegradeConfigDto(),
  val incoming: CallIncomingConfigDto = CallIncomingConfigDto(),
  val rollout: CallRolloutConfigDto = CallRolloutConfigDto()
)

/**
 * The same bounds the server clamps to (`CALL_RELIABILITY_BOUNDS` in
 * `backend/src/callReliability.js`). Kept in one place here so every call path clamps the
 * same way instead of inventing its own limits.
 */
object CallReliabilityBounds {
  fun clamp(value: Int, min: Int, max: Int): Int = value.coerceIn(min, max)
}

/**
 * Returns the config with every threshold inside its safe range. Unknown or missing fields
 * already arrive as their bundled defaults from the DTOs, so this only has to bound values.
 */
fun CallReliabilityConfigDto.sanitized(): CallReliabilityConfigDto {
  fun c(value: Int, min: Int, max: Int) = CallReliabilityBounds.clamp(value, min, max)
  return copy(
    rollout = rollout.copy(percent = c(rollout.percent, 0, 100)),
    grace = grace.copy(
      peerLeaveGraceMs = c(grace.peerLeaveGraceMs, 0, 15000),
      roomDisconnectGraceMs = c(grace.roomDisconnectGraceMs, 0, 20000),
      webhookLeaveGraceMs = c(grace.webhookLeaveGraceMs, 0, 30000)
    ),
    telemetry = telemetry.copy(
      localSampleMs = c(telemetry.localSampleMs, 1000, 30000),
      serverSampleMs = c(telemetry.serverSampleMs, 2000, 60000),
      retentionDays = c(telemetry.retentionDays, 1, 90),
      mosHysteresisMs = c(telemetry.mosHysteresisMs, 0, 30000),
      oneWayAudioWindowMs = c(telemetry.oneWayAudioWindowMs, 2000, 30000)
    ),
    stateMachine = stateMachine.copy(
      rejoinWindowMs = c(stateMachine.rejoinWindowMs, 0, 120000),
      zombieTimeoutMs = c(stateMachine.zombieTimeoutMs, 10000, 300000),
      heartbeatMs = c(stateMachine.heartbeatMs, 500, 5000)
    ),
    recovery = recovery.copy(
      firstWaitMs = c(recovery.firstWaitMs, 0, 10000),
      iceRestartTimeoutMs = c(recovery.iceRestartTimeoutMs, 2000, 20000),
      relayTimeoutMs = c(recovery.relayTimeoutMs, 2000, 30000),
      rebuildTimeoutMs = c(recovery.rebuildTimeoutMs, 2000, 30000),
      maxAttempts = c(recovery.maxAttempts, 1, 5),
      circuitBreakerFailures = c(recovery.circuitBreakerFailures, 1, 5)
    ),
    death = death.copy(
      heartbeatMs = c(death.heartbeatMs, 500, 5000),
      packetStallMs = c(death.packetStallMs, 1000, 15000)
    ),
    turn = turn.copy(
      credentialTtlSeconds = c(turn.credentialTtlSeconds, 600, 86400),
      forceRelayAfterFailures = c(turn.forceRelayAfterFailures, 1, 5)
    ),
    degrade = degrade.copy(
      downswitchSamples = c(degrade.downswitchSamples, 1, 10),
      upswitchStableMs = c(degrade.upswitchStableMs, 2000, 60000),
      cooldownMs = c(degrade.cooldownMs, 1000, 60000),
      videoBitrateMobileKbps = c(degrade.videoBitrateMobileKbps, 100, 4000),
      videoBitrateTurnKbps = c(degrade.videoBitrateTurnKbps, 100, 4000),
      audioBitrateKbps = c(degrade.audioBitrateKbps, 8, 128),
      degradationScoreThreshold = c(degrade.degradationScoreThreshold, 1, 5),
      recoveryScoreThreshold = c(degrade.recoveryScoreThreshold, 1, 5)
    ),
    incoming = incoming.copy(
      pushRetryCount = c(incoming.pushRetryCount, 0, 10),
      pushRetryIntervalMs = c(incoming.pushRetryIntervalMs, 1000, 15000),
      notificationTimeoutMs = c(incoming.notificationTimeoutMs, 5000, 120000)
    )
  )
}

/** Where the last config lives between launches. */
interface CallReliabilityCache {
  fun read(): CallReliabilityConfigDto?
  fun write(config: CallReliabilityConfigDto)
}

/** Stores the config as one JSON object; a corrupt value reads back as "use defaults". */
object CallReliabilityCodec {
  private val moshi: Moshi = Moshi.Builder().build()
  private val adapter = moshi.adapter(CallReliabilityConfigDto::class.java)

  fun encode(config: CallReliabilityConfigDto): String = adapter.toJson(config)

  fun decode(json: String?): CallReliabilityConfigDto? {
    if (json.isNullOrBlank()) return null
    return runCatching { adapter.fromJson(json) }.getOrNull()
  }
}

class SharedPreferencesCallReliabilityCache(context: Context) : CallReliabilityCache {
  private val prefs: SharedPreferences =
    context.applicationContext.getSharedPreferences("ayer_call_reliability", Context.MODE_PRIVATE)

  override fun read(): CallReliabilityConfigDto? = CallReliabilityCodec.decode(prefs.getString(KEY_CONFIG, null))

  override fun write(config: CallReliabilityConfigDto) {
    prefs.edit().putString(KEY_CONFIG, CallReliabilityCodec.encode(config)).apply()
  }

  private companion object {
    const val KEY_CONFIG = "config"
  }
}

/**
 * Holds the current config for reads and hands refreshes to the network layer.
 *
 * [snapshot] is called from call paths that must never block or throw, so the config is read
 * once at construction and replaced whole after a successful refresh. A failed refresh keeps
 * the previous config, and the bundled defaults are always the floor.
 */
class CallReliabilityStore(
  private val cache: CallReliabilityCache,
  private val fetch: suspend () -> CallReliabilityConfigDto?
) {
  @Volatile
  private var current: CallReliabilityConfigDto = (cache.read() ?: CallReliabilityConfigDto()).sanitized()

  init {
    // The FCM service and the notification actions have no repository, so they read the same
    // snapshot through CallReliabilityRuntime.
    CallReliabilityRuntime.update(current)
  }

  fun snapshot(): CallReliabilityConfigDto = CallRollout.effective(current, CallReliabilityRuntime.userId)

  /** True only when the server explicitly turned [selector] on. Unknown or absent flags are off. */
  fun isOn(selector: (CallReliabilityFlagsDto) -> Boolean): Boolean = selector(snapshot().flags)

  suspend fun refresh(): Boolean {
    val fetched = fetch() ?: return false
    val sanitized = fetched.sanitized()
    current = sanitized
    cache.write(sanitized)
    CallReliabilityRuntime.update(sanitized)
    return true
  }

  /** Test seam: installs a config without touching the cache or the network. */
  internal fun setForTesting(config: CallReliabilityConfigDto) {
    current = config.sanitized()
    CallReliabilityRuntime.update(current)
  }
}
