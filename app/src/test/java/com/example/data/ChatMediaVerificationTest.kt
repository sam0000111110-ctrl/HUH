package com.example.data

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The flag decides whether a paid upload is scored, and off has to mean off.
 *
 * The first case is the one that matters: with the flag off no request may leave the device, so a
 * seller's upload behaves exactly as it did before this existed, network included. The assertion is
 * a count of how many times the call site was reached, so deleting the flag check cannot leave it
 * green - it would reach the call once and answer Cleared instead of NotAsked.
 *
 * The other cases keep the four answers apart, because they mean different things to the seller: a
 * refusal is the only one that changes what the send reports.
 */
class ChatMediaVerificationTest {

  private val gated = "paid_media/chat_1/uid_1/msg_1.jpg"

  @Test
  fun `with the flag off nothing is asked and no request leaves the device`() = runBlocking {
    var calls = 0
    val outcome = ChatMediaVerification.verifyPaidUpload(
      flagEnabled = false,
      paidStoragePath = gated
    ) {
      calls += 1
      ChatMediaVerification.Answer.Cleared
    }
    assertEquals(ChatMediaVerification.Outcome.NotAsked, outcome)
    assertEquals("a verify request left the device with the flag off", 0, calls)
  }

  @Test
  fun `a message with no gated object is not asked about even with the flag on`() = runBlocking {
    var calls = 0
    for (path in listOf(null, "", "   ")) {
      val outcome = ChatMediaVerification.verifyPaidUpload(flagEnabled = true, paidStoragePath = path) {
        calls += 1
        ChatMediaVerification.Answer.Cleared
      }
      assertEquals(ChatMediaVerification.Outcome.NotAsked, outcome)
    }
    assertEquals("an inline or missing object is not a scored upload", 0, calls)
  }

  @Test
  fun `with the flag on the upload is asked about once and a clearance is cleared`() = runBlocking {
    var calls = 0
    val outcome = ChatMediaVerification.verifyPaidUpload(flagEnabled = true, paidStoragePath = gated) {
      calls += 1
      ChatMediaVerification.Answer.Cleared
    }
    assertEquals(ChatMediaVerification.Outcome.Cleared, outcome)
    assertEquals(1, calls)
  }

  @Test
  fun `a refusal carries the server's own sentence and its code`() = runBlocking {
    val sentence = "لم يُنشر المحتوى وحُذف، لأنه لم يجتز الفحص الآلي. جرّب رفع صورة أخرى."
    val outcome = ChatMediaVerification.verifyPaidUpload(flagEnabled = true, paidStoragePath = gated) {
      ChatMediaVerification.Answer.Refused(
        code = "CHAT_MEDIA_MODERATION_BLOCKED",
        message = sentence
      )
    }
    assertTrue(outcome is ChatMediaVerification.Outcome.Refused)
    val refused = outcome as ChatMediaVerification.Outcome.Refused
    assertEquals("CHAT_MEDIA_MODERATION_BLOCKED", refused.code)
    assertEquals(sentence, refused.message)
  }

  @Test
  fun `a server with the flag off is not a refusal and the upload stands`() = runBlocking {
    val outcome = ChatMediaVerification.verifyPaidUpload(flagEnabled = true, paidStoragePath = gated) {
      ChatMediaVerification.Answer.FeatureDisabled
    }
    assertEquals(ChatMediaVerification.Outcome.FeatureOff, outcome)
  }

  @Test
  fun `a 503 from a server whose flag is off is read from the code, not the status`() {
    val outcome = ChatMediaVerification.answerFor(503, ChatMediaVerification.FEATURE_DISABLED, null)
    assertEquals(ChatMediaVerification.Answer.FeatureDisabled, outcome)
  }

  @Test
  fun `a 503 from a scorer that could not run is a refusal, not the flag being off`() {
    val sentence = "تعذّر فحص المحتوى الآن، فلم يُتِح للبيع. سيُراجع المحتوى، ولا حاجة لرفعه مرة أخرى."
    val answer = ChatMediaVerification.answerFor(503, "CHAT_MEDIA_MODERATION_UNAVAILABLE", sentence)
    assertTrue(answer is ChatMediaVerification.Answer.Refused)
    val refused = answer as ChatMediaVerification.Answer.Refused
    assertEquals("CHAT_MEDIA_MODERATION_UNAVAILABLE", refused.code)
    assertEquals(sentence, refused.message)
  }

  @Test
  fun `an answered clearance is cleared and an unreadable answer is a failure`() {
    assertEquals(ChatMediaVerification.Answer.Cleared, ChatMediaVerification.answerFor(200, null, null))
    assertTrue(ChatMediaVerification.answerFor(500, null, null) is ChatMediaVerification.Answer.Failed)
  }

  @Test
  fun `a failed call is not a refusal and the upload stands`() = runBlocking {
    val outcome = ChatMediaVerification.verifyPaidUpload(flagEnabled = true, paidStoragePath = gated) {
      ChatMediaVerification.Answer.Failed("offline")
    }
    assertTrue(outcome is ChatMediaVerification.Outcome.Failed)
    assertEquals("offline", (outcome as ChatMediaVerification.Outcome.Failed).reason)
  }
}
