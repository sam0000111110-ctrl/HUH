package com.example.calls

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class IncomingCallNotificationPlanTest {

  @Test
  fun `with the flag off the notification keeps its shipped shape`() {
    val plan = IncomingCallNotificationPlan.from(CallReliabilityConfigDto())
    assertFalse(plan.withCallActions)
    assertFalse(plan.fullScreenIntent)
    assertEquals(0L, plan.timeoutMs)
  }

  @Test
  fun `with the flag on the notification gets actions, a full-screen intent and a timeout`() {
    val config = CallReliabilityConfigDto(
      flags = CallReliabilityFlagsDto(incomingCallUi = true),
      incoming = CallIncomingConfigDto(notificationTimeoutMs = 45000)
    )
    val plan = IncomingCallNotificationPlan.from(config)
    assertTrue(plan.withCallActions)
    assertTrue(plan.fullScreenIntent)
    assertEquals(45000L, plan.timeoutMs)
  }

  @Test
  fun `an absurd timeout is clamped even when the flag is on`() {
    val config = CallReliabilityConfigDto(
      flags = CallReliabilityFlagsDto(incomingCallUi = true),
      incoming = CallIncomingConfigDto(notificationTimeoutMs = 9_999_999)
    )
    assertEquals(120_000L, IncomingCallNotificationPlan.from(config).timeoutMs)
  }
}

class IncomingCallBusTest {

  @Test
  fun `an answer request is consumed exactly once`() {
    IncomingCallBus.requestAnswer(IncomingCallBus.AnswerRequest("call_1"))
    val first = IncomingCallBus.consumeAnswer()
    assertEquals("call_1", first?.callId)
    // The request carries the call id and nothing else: the activity that receives the answer
    // intent is exported, so a name taken from it would be a name a stranger typed.
    assertNull(IncomingCallBus.consumeAnswer())
  }

  @Test
  fun `dismissing one call leaves another call's invite alone`() {
    IncomingCallBus.emitIncomingCall(
      IncomingCallInvite(callId = "call_a", roomName = "room_a", callerId = "u1", callerName = "أحمد")
    )
    IncomingCallBus.dismissIncomingCall("call_b")
    assertEquals("call_a", IncomingCallBus.pendingInvite.value?.callId)
    IncomingCallBus.dismissIncomingCall("call_a")
    assertNull(IncomingCallBus.pendingInvite.value)
  }
}

class CallReliabilityRuntimeTest {

  @Test
  fun `a default config reports every flag off`() {
    // Explicit reset: the runtime is process-wide, so another test may have published already.
    CallReliabilityRuntime.update(CallReliabilityConfigDto())
    assertFalse(CallReliabilityRuntime.isOn { it.incomingCallUi })
    assertFalse(CallReliabilityRuntime.isOn { it.telemetry })
  }

  @Test
  fun `the runtime serves the last published config, clamped`() = runTest {
    CallReliabilityRuntime.update(
      CallReliabilityConfigDto(
        flags = CallReliabilityFlagsDto(incomingCallUi = true),
        grace = CallGraceConfigDto(peerLeaveGraceMs = 999_999)
      )
    )
    assertTrue(CallReliabilityRuntime.isOn { it.incomingCallUi })
    assertEquals(15000, CallReliabilityRuntime.config().grace.peerLeaveGraceMs)
  }

  @Test
  fun `a store publishes its config so the fcm service sees the same values`() = runTest {
    val store = CallReliabilityStore(
      object : CallReliabilityCache {
        override fun read(): CallReliabilityConfigDto? = null
        override fun write(config: CallReliabilityConfigDto) = Unit
      }
    ) { CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(incomingCallUi = true)) }

    store.refresh()

    assertTrue(CallReliabilityRuntime.isOn { it.incomingCallUi })
  }
}
