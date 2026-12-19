package com.example.analytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The event mapping, tested on the JVM with no device and no Firebase project.
 *
 * This is the part of product analytics that can be proved here: which name and which parameters
 * leave the app for each thing that happened, and - the half that matters more - what is dropped
 * rather than sent. Nothing in this file proves an event reached a dashboard; that needs a real
 * build against the real project and is marked as unverified in `docs/PRODUCT_ANALYTICS.md`.
 */
class AnalyticsEventMapperTest {

  // ---- the events that carry nothing ------------------------------------------------------------

  @Test
  fun `app open carries no parameters`() {
    val record = AnalyticsEventMapper.map(AnalyticsEvent.AppOpen)
    assertEquals("app_open", record?.name)
    assertEquals(emptyMap<String, Any>(), record?.params)
  }

  @Test
  fun `sign up carries no parameters`() {
    val record = AnalyticsEventMapper.map(AnalyticsEvent.SignUpCompleted)
    assertEquals("signup_completed", record?.name)
    assertEquals(emptyMap<String, Any>(), record?.params)
  }

  // ---- match ------------------------------------------------------------------------------------

  @Test
  fun `a match carries its chat type`() {
    val record = AnalyticsEventMapper.map(AnalyticsEvent.MatchStarted("voice"))
    assertEquals("match_started", record?.name)
    assertEquals("VOICE", record?.params?.get("chat_type"))
  }

  @Test
  fun `an unknown chat type is dropped and the match still counts`() {
    val record = AnalyticsEventMapper.map(AnalyticsEvent.MatchStarted("video+filter:gulf"))
    assertEquals("match_started", record?.name)
    assertFalse(record?.params?.containsKey("chat_type") ?: true)
  }

  // ---- calls ------------------------------------------------------------------------------------

  @Test
  fun `a call start carries its type and direction`() {
    val outgoing = AnalyticsEventMapper.map(AnalyticsEvent.CallStarted(video = true, direction = CallDirection.OUTGOING))
    assertEquals("call_started", outgoing?.name)
    assertEquals(true, outgoing?.params?.get("video"))
    assertEquals("outgoing", outgoing?.params?.get("direction"))

    val incoming = AnalyticsEventMapper.map(AnalyticsEvent.CallStarted(video = false, direction = CallDirection.INCOMING))
    assertEquals(false, incoming?.params?.get("video"))
    assertEquals("incoming", incoming?.params?.get("direction"))
  }

  @Test
  fun `a call end carries the outcome, the reason and a duration bucket`() {
    val record = AnalyticsEventMapper.map(
      AnalyticsEvent.CallEnded(outcome = "ENDED", endReason = "PEER_LEFT", durationSeconds = 95, video = true)
    )
    assertEquals("call_ended", record?.name)
    assertEquals("ended", record?.params?.get("outcome"))
    assertEquals("remote_hangup", record?.params?.get("end_reason"))
    assertEquals("1m_3m", record?.params?.get("duration_bucket"))
    assertEquals(true, record?.params?.get("video"))
  }

  @Test
  fun `no end code means the person hung up`() {
    val record = AnalyticsEventMapper.map(
      AnalyticsEvent.CallEnded(outcome = "ENDED", endReason = null, durationSeconds = 10, video = false)
    )
    assertEquals("local_hangup", record?.params?.get("end_reason"))
  }

  @Test
  fun `an internal code that is not in the table folds to other`() {
    val record = AnalyticsEventMapper.map(
      AnalyticsEvent.CallEnded(outcome = "FAILED", endReason = "SOMETHING_NEW", durationSeconds = 0, video = false)
    )
    assertEquals("other", record?.params?.get("end_reason"))
    assertEquals("failed", record?.params?.get("outcome"))
  }

  @Test
  fun `every call outcome the app can record maps to a value in the fixed set`() {
    val recorded = listOf("IDLE", "ENDED", "REJECTED", "MISSED", "CANCELLED", "FAILED", "BLOCKED_BUDGET", "WAT")
    recorded.forEach { outcome ->
      val record = AnalyticsEventMapper.map(
        AnalyticsEvent.CallEnded(outcome = outcome, endReason = null, durationSeconds = 1, video = false)
      )
      val value = record?.params?.get("outcome") as String
      assertTrue("$outcome produced $value", value in AnalyticsVocabulary.callOutcomes)
    }
  }

  // ---- streams ----------------------------------------------------------------------------------

  @Test
  fun `a stream start carries nothing and a stream end carries its duration`() {
    assertEquals(emptyMap<String, Any>(), AnalyticsEventMapper.map(AnalyticsEvent.StreamStarted)?.params)
    val ended = AnalyticsEventMapper.map(AnalyticsEvent.StreamEnded(durationSeconds = 640))
    assertEquals("stream_ended", ended?.name)
    assertEquals("over_10m", ended?.params?.get("duration_bucket"))
  }

  // ---- gifts ------------------------------------------------------------------------------------

  @Test
  fun `a gift carries its catalog id and a value bucket, never its name`() {
    val record = AnalyticsEventMapper.map(AnalyticsEvent.GiftSent(giftId = "gift_rose", coins = 25, duplicate = false))
    assertEquals("gift_sent", record?.name)
    assertEquals("gift_rose", record?.params?.get("gift_id"))
    assertEquals("10_49", record?.params?.get("value_bucket"))
    assertEquals(false, record?.params?.get("duplicate"))
  }

  @Test
  fun `a gift id that is not an id is dropped and the gift still counts`() {
    val arabicName = AnalyticsEventMapper.map(
      AnalyticsEvent.GiftSent(giftId = "وردة حمراء", coins = 25, duplicate = false)
    )
    assertEquals("gift_sent", arabicName?.name)
    assertNull(arabicName?.params?.get("gift_id"))
    assertEquals("10_49", arabicName?.params?.get("value_bucket"))
  }

  // ---- coin packs -------------------------------------------------------------------------------

  @Test
  fun `a purchase start carries the pack and the price Play published`() {
    val record = AnalyticsEventMapper.map(
      AnalyticsEvent.CoinPackPurchaseStarted(packId = "ayer_coins_550", priceMicros = 4_990_000, currency = "EGP")
    )
    assertEquals("coin_pack_purchase_started", record?.name)
    assertEquals("ayer_coins_550", record?.params?.get("pack_id"))
    assertEquals(4_990_000L, record?.params?.get("price_micros"))
    assertEquals("EGP", record?.params?.get("currency"))
  }

  @Test
  fun `a purchase start with no published price carries no price`() {
    val record = AnalyticsEventMapper.map(
      AnalyticsEvent.CoinPackPurchaseStarted(packId = "ayer_coins_550", priceMicros = 0, currency = "")
    )
    assertEquals("coin_pack_purchase_started", record?.name)
    assertNull(record?.params?.get("price_micros"))
    assertNull(record?.params?.get("currency"))
    assertEquals("ayer_coins_550", record?.params?.get("pack_id"))
  }

  @Test
  fun `a purchase completion carries the coins bucket and whether it was a replay`() {
    val fresh = AnalyticsEventMapper.map(
      AnalyticsEvent.CoinPackPurchaseCompleted(packId = "ayer_coins_1200", coins = 1200, alreadyCredited = false)
    )
    assertEquals("coin_pack_purchase_completed", fresh?.name)
    assertEquals("1000_plus", fresh?.params?.get("coins_bucket"))
    assertEquals(false, fresh?.params?.get("already_credited"))

    val replay = AnalyticsEventMapper.map(
      AnalyticsEvent.CoinPackPurchaseCompleted(packId = "ayer_coins_1200", coins = 1200, alreadyCredited = true)
    )
    assertEquals(true, replay?.params?.get("already_credited"))
  }

  // ---- paid media -------------------------------------------------------------------------------

  @Test
  fun `paid media carries stage numbers as numbers and the spend as a bucket`() {
    val record = AnalyticsEventMapper.map(
      AnalyticsEvent.PaidMediaPurchased(stage = 2, stagesCharged = 2, coins = 60)
    )
    assertEquals("paid_media_purchased", record?.name)
    assertEquals(2L, record?.params?.get("stage"))
    assertEquals(2L, record?.params?.get("stages_charged"))
    assertEquals("50_199", record?.params?.get("coins_bucket"))
  }

  // ---- the buckets ------------------------------------------------------------------------------

  @Test
  fun `duration buckets break at the boundaries the product asks about`() {
    assertEquals("unknown", AnalyticsBuckets.duration(-1))
    assertEquals("under_30s", AnalyticsBuckets.duration(0))
    assertEquals("under_30s", AnalyticsBuckets.duration(29))
    assertEquals("30s_1m", AnalyticsBuckets.duration(30))
    assertEquals("30s_1m", AnalyticsBuckets.duration(59))
    assertEquals("1m_3m", AnalyticsBuckets.duration(60))
    assertEquals("1m_3m", AnalyticsBuckets.duration(179))
    assertEquals("3m_10m", AnalyticsBuckets.duration(180))
    assertEquals("3m_10m", AnalyticsBuckets.duration(599))
    assertEquals("over_10m", AnalyticsBuckets.duration(600))
  }

  @Test
  fun `coin buckets break at the boundaries the product asks about`() {
    assertEquals("zero", AnalyticsBuckets.coins(0))
    assertEquals("zero", AnalyticsBuckets.coins(-5))
    assertEquals("1_9", AnalyticsBuckets.coins(1))
    assertEquals("1_9", AnalyticsBuckets.coins(9))
    assertEquals("10_49", AnalyticsBuckets.coins(10))
    assertEquals("10_49", AnalyticsBuckets.coins(49))
    assertEquals("50_199", AnalyticsBuckets.coins(50))
    assertEquals("50_199", AnalyticsBuckets.coins(199))
    assertEquals("200_999", AnalyticsBuckets.coins(200))
    assertEquals("200_999", AnalyticsBuckets.coins(999))
    assertEquals("1000_plus", AnalyticsBuckets.coins(1000))
  }

  // ---- the no-PII backstop ----------------------------------------------------------------------

  @Test
  fun `a parameter that is not on the event's row is dropped`() {
    val record = AnalyticsEventMapper.sanitize(
      AnalyticsRecord(
        AnalyticsVocabulary.APP_OPEN,
        mapOf("phone" to "+201211780776", "name" to "sam", "uid" to "abc123")
      )
    )
    assertEquals(emptyMap<String, Any>(), record?.params)
  }

  @Test
  fun `an event name that is not in the vocabulary is dropped entirely`() {
    assertNull(AnalyticsEventMapper.sanitize(AnalyticsRecord("signup_complete", emptyMap())))
    assertNull(AnalyticsEventMapper.sanitize(AnalyticsRecord("app_open_typo", emptyMap())))
  }

  @Test
  fun `a value that is not shaped like a token is dropped`() {
    val values = listOf(
      "sam adam" to "a space",
      "sam@example.com" to "an at sign",
      "+201211780776" to "a phone number",
      "وردة" to "Arabic text",
      "line\nbreak" to "a newline",
      "a".repeat(41) to "a value over the length limit",
      "semi;colon" to "punctuation"
    )
    values.forEach { (value, why) ->
      val record = AnalyticsEventMapper.sanitize(
        AnalyticsRecord(AnalyticsVocabulary.GIFT_SENT, mapOf(AnalyticsVocabulary.PARAM_GIFT_ID to value))
      )
      assertFalse("$why should not be sent", record?.params?.containsKey("gift_id") ?: false)
    }
  }

  @Test
  fun `a numeric or boolean value is passed through and any other type is dropped`() {
    val record = AnalyticsEventMapper.sanitize(
      AnalyticsRecord(
        AnalyticsVocabulary.PAID_MEDIA_PURCHASED,
        mapOf(
          AnalyticsVocabulary.PARAM_STAGE to 3L,
          AnalyticsVocabulary.PARAM_COINS_BUCKET to "1_9",
          AnalyticsVocabulary.PARAM_STAGES_CHARGED to mapOf("nested" to "map")
        )
      )
    )
    assertEquals(3L, record?.params?.get("stage"))
    assertEquals("1_9", record?.params?.get("coins_bucket"))
    assertNull(record?.params?.get("stages_charged"))
  }

  // ---- the vocabulary itself --------------------------------------------------------------------

  @Test
  fun `every event name is a legal Firebase event name`() {
    val legal = Regex("[a-z][a-z0-9_]{0,39}")
    AnalyticsVocabulary.eventNames.forEach { name ->
      assertTrue("$name is not a legal event name", legal.matches(name))
    }
  }

  @Test
  fun `every parameter name is legal and avoids the reserved prefixes`() {
    val legal = Regex("[a-z][a-z0-9_]{0,39}")
    val reserved = listOf("firebase_", "google_", "ga_")
    AnalyticsVocabulary.allParameterNames.forEach { name ->
      assertTrue("$name is not a legal parameter name", legal.matches(name))
      assertFalse("$name uses a reserved prefix", reserved.any { name.startsWith(it) })
    }
  }

  @Test
  fun `the parameters the mapper can emit are exactly the documented ones`() {
    val everyEvent = listOf(
      AnalyticsEvent.AppOpen,
      AnalyticsEvent.SignUpCompleted,
      AnalyticsEvent.MatchStarted("TEXT"),
      AnalyticsEvent.CallStarted(video = true, direction = CallDirection.OUTGOING),
      AnalyticsEvent.CallEnded(outcome = "ENDED", endReason = "PEER_LEFT", durationSeconds = 60, video = true),
      AnalyticsEvent.StreamStarted,
      AnalyticsEvent.StreamEnded(durationSeconds = 60),
      AnalyticsEvent.GiftSent(giftId = "gift_rose", coins = 25, duplicate = false),
      AnalyticsEvent.CoinPackPurchaseStarted(packId = "ayer_coins_100", priceMicros = 1_000_000, currency = "EGP"),
      AnalyticsEvent.CoinPackPurchaseCompleted(packId = "ayer_coins_100", coins = 100, alreadyCredited = false),
      AnalyticsEvent.PaidMediaPurchased(stage = 1, stagesCharged = 1, coins = 30)
    )
    val emitted = everyEvent.mapNotNull { AnalyticsEventMapper.map(it) }.flatMap { it.params.keys }.toSet()
    assertEquals(AnalyticsVocabulary.allParameterNames, emitted)
    assertEquals(everyEvent.size, everyEvent.mapNotNull { AnalyticsEventMapper.map(it) }.size)
  }
}
