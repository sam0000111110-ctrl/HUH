package com.example.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallSignalingReliabilityTest {

  @Test
  fun `sequences grow per call and reject duplicates and stragglers`() {
    val tracker = CallSignalSequenceTracker()
    assertEquals(1L, tracker.nextSequence("c1"))
    assertEquals(2L, tracker.nextSequence("c1"))
    assertEquals(1L, tracker.nextSequence("c2"))
    assertTrue(tracker.accept("c1", 3))
    assertFalse("duplicate of the same sequence is ignored", tracker.accept("c1", 3))
    assertFalse("an older write never wins", tracker.accept("c1", 2))
    assertTrue(tracker.accept("c1", 4))
    assertEquals(4L, tracker.lastAccepted("c1"))
  }

  @Test
  fun `outgoing numbers and accepted peer numbers are counted separately`() {
    val tracker = CallSignalSequenceTracker()
    assertEquals(1L, tracker.nextSequence("c1"))
    assertEquals(2L, tracker.nextSequence("c1"))
    assertTrue("the peer numbers its own writes from 1 too", tracker.accept("c1", 1))
    assertTrue(tracker.accept("c1", 2))
    assertFalse("a repeat of the peer's write is ignored", tracker.accept("c1", 2))
    assertFalse("an older peer write never wins", tracker.accept("c1", 1))
    assertEquals("our own numbering is untouched by the peer", 3L, tracker.nextSequence("c1"))
  }

  @Test
  fun `a status this device wrote is not re-applied, and a legacy write still is`() {
    val tracker = CallSignalSequenceTracker()
    assertFalse("our own write is already on screen", tracker.acceptFrom("c1", 7L, "me", "me"))
    assertTrue(tracker.acceptFrom("c1", 1L, "peer", "me"))
    assertFalse(tracker.acceptFrom("c1", 1L, "peer", "me"))
    assertTrue(
      "a document written before this feature carries no sequence",
      tracker.acceptFrom("c1", null, null, "me")
    )
  }

  @Test
  fun `a repeated invite inside the window is suppressed, and surfaces again after it`() {
    val dedupe = CallInviteDedupe(windowMs = 3000)
    assertTrue(dedupe.shouldEmit("c1:DIALING", 1000))
    assertFalse(dedupe.shouldEmit("c1:DIALING", 2500))
    assertTrue(dedupe.shouldEmit("c1:DIALING", 4500))
    assertTrue("a different call is independent", dedupe.shouldEmit("c2:DIALING", 4600))
  }

  @Test
  fun `generations advance and older ones are stale`() {
    val generations = NegotiationGenerations()
    assertEquals(1, generations.begin("c1"))
    assertTrue(generations.isCurrent("c1", 1))
    assertEquals(2, generations.begin("c1"))
    assertFalse(generations.isCurrent("c1", 1))
    assertTrue(generations.isCurrent("c1", 2))
    assertEquals(0, generations.currentGeneration("c2"))
  }

  @Test
  fun `resend stops after the attempt cap and the breaker opens after repeated failures`() {
    val resender = CallSignalResender()
    assertTrue(resender.recordFailure("s1", maxAttempts = 3, breakerFailures = 2))
    assertTrue(resender.recordFailure("s1", 3, 2))
    assertFalse("third failure hits the cap", resender.recordFailure("s1", 3, 2))
    assertFalse(resender.isOpen())
    assertTrue(resender.recordFailure("s2", 3, 2))
    assertTrue(resender.recordFailure("s2", 3, 2))
    assertFalse("second signal exhausts its attempts too", resender.recordFailure("s2", 3, 2))
    assertTrue("second exhausted signal opens the breaker", resender.isOpen())
    assertFalse("an open breaker refuses everything", resender.recordFailure("s3", 3, 2))
    resender.onAck("s1")
    assertFalse(resender.isOpen())
    assertEquals(0, resender.attemptsFor("s1"))
  }

  @Test
  fun `an ack clears the failure count for that signal`() {
    val resender = CallSignalResender()
    resender.recordFailure("s1", 3, 2)
    assertEquals(1, resender.attemptsFor("s1"))
    resender.onAck("s1")
    assertEquals(0, resender.attemptsFor("s1"))
  }
}
