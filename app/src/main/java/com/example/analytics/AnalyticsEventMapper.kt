package com.example.analytics

/**
 * The one place a domain event becomes the name and parameters an analytics SDK receives.
 *
 * It is a pure function over Kotlin values: no Android type, no Firebase type, no clock, no context.
 * That is what lets the whole mapping be tested on the JVM with no device and no Firebase project,
 * which is the only kind of verification available to this repository before a real build runs
 * (`docs/PRODUCT_ANALYTICS.md`, "What is verified and what is not").
 *
 * The events are split along the seam the product has: what people do in the app
 * ([EngagementEventMapper]) and what they buy ([PurchaseEventMapper]). One object holding both was
 * thirteen functions and over detekt's limit, and the split is the real one rather than a count fix:
 * the purchase events read prices and product ids, the engagement events read outcomes and durations.
 *
 * Three rules, in the order they are applied, by [sanitize]:
 *
 *  1. The event name must be in [AnalyticsVocabulary.eventNames]. A name that is not there is
 *     dropped rather than sent, so a call site cannot invent an event by mistyping one.
 *  2. A parameter must be on that event's row in [AnalyticsVocabulary.parametersByEvent], and its
 *     value must be shaped like a token: letters, digits and underscore, 40 characters at most. This
 *     is the backstop that makes personal data hard to add by accident - a name with a space, a
 *     phone number with a plus, an email with an at sign, an Arabic display name and a message body
 *     all fail it and are dropped.
 *  3. Anything that would be a free-form identifier (a gift id, a pack id, a currency code) has to
 *     match its own pattern before it is sent. When it does not, the parameter is dropped and the
 *     event still counts: losing one field is the failure mode that cannot leak anything.
 */
object AnalyticsEventMapper {

  /**
   * Maps an event to what the SDK receives, or null when nothing about it can be sent safely.
   *
   * A null answer is not an error and is never surfaced: analytics is a side channel, and a call
   * site that could not produce a representable event carries on exactly as before.
   *
   * THE CONTRACT, written down because a nullable one caller assumes non-null is a bug waiting:
   * null means "send nothing", and it has exactly two causes - an event neither half of the
   * vocabulary handles, and an event whose name is not in [AnalyticsVocabulary.eventNames]. Both are
   * normal. Every caller handles it: [ProductAnalytics.track] is the only production caller and it
   * drops the null, and the tests read the record through `?.` or `mapNotNull`. Nothing may call this
   * and assume a record came back.
   */
  fun map(event: AnalyticsEvent): AnalyticsRecord? {
    val mapped = EngagementEventMapper.map(event) ?: PurchaseEventMapper.map(event)
    return mapped?.let { sanitize(it) }
  }

  /**
   * Drops an event whose name is not in the vocabulary, and drops any parameter that is not on that
   * event's row or is not shaped like a token. This is the rule that makes the no-PII promise hold
   * even if a later call site hands over something it should not.
   */
  internal fun sanitize(record: AnalyticsRecord): AnalyticsRecord? {
    val allowed = AnalyticsVocabulary.parametersByEvent[record.name] ?: return null
    val kept = record.params.filter { (name, value) -> name in allowed && isSafeValue(value) }
    return AnalyticsRecord(record.name, kept)
  }

  private fun isSafeValue(value: Any): Boolean = when (value) {
    is String -> AnalyticsPatterns.SAFE_VALUE.matches(value)
    is Boolean -> true
    is Long -> true
    else -> false
  }
}

/** The patterns a value has to match before it is sent. One definition, two mappers. */
internal object AnalyticsPatterns {

  /** An id from a fixed vocabulary: a Play product id, a gift catalog id. Never a display name. */
  val ID = Regex("[A-Za-z0-9_]{1,40}")

  /** An ISO 4217 currency code, uppercase. Play publishes it that way. */
  val CURRENCY = Regex("[A-Z]{3}")

  /** Every value that may be sent as a string. Deliberately narrow: no space, no punctuation. */
  val SAFE_VALUE = Regex("[A-Za-z0-9_]{1,40}")
}

/**
 * What people do in the app: launching it, matching, calling, broadcasting, gifting.
 *
 * Returns null for an event that belongs to [PurchaseEventMapper], so the two together cover the
 * sealed type and the facade needs no third branch.
 */
internal object EngagementEventMapper {

  fun map(event: AnalyticsEvent): AnalyticsRecord? = when (event) {
    AnalyticsEvent.AppOpen -> AnalyticsRecord(AnalyticsVocabulary.APP_OPEN, emptyMap())
    AnalyticsEvent.SignUpCompleted -> AnalyticsRecord(AnalyticsVocabulary.SIGN_UP_COMPLETED, emptyMap())
    is AnalyticsEvent.MatchStarted -> matchStarted(event)
    is AnalyticsEvent.CallStarted -> callStarted(event)
    is AnalyticsEvent.CallEnded -> callEnded(event)
    AnalyticsEvent.StreamStarted -> AnalyticsRecord(AnalyticsVocabulary.STREAM_STARTED, emptyMap())
    is AnalyticsEvent.StreamEnded -> streamEnded(event)
    is AnalyticsEvent.GiftSent -> giftSent(event)
    is AnalyticsEvent.CoinPackPurchaseStarted,
    is AnalyticsEvent.CoinPackPurchaseCompleted,
    is AnalyticsEvent.PaidMediaPurchased -> null
  }

  private fun matchStarted(event: AnalyticsEvent.MatchStarted): AnalyticsRecord {
    val chatType = event.chatType.uppercase()
    val params = if (chatType in AnalyticsVocabulary.chatTypes) {
      mapOf(AnalyticsVocabulary.PARAM_CHAT_TYPE to chatType)
    } else {
      emptyMap()
    }
    return AnalyticsRecord(AnalyticsVocabulary.MATCH_STARTED, params)
  }

  private fun callStarted(event: AnalyticsEvent.CallStarted): AnalyticsRecord = AnalyticsRecord(
    AnalyticsVocabulary.CALL_STARTED,
    mapOf(
      AnalyticsVocabulary.PARAM_VIDEO to event.video,
      AnalyticsVocabulary.PARAM_DIRECTION to event.direction.name.lowercase()
    )
  )

  private fun callEnded(event: AnalyticsEvent.CallEnded): AnalyticsRecord = AnalyticsRecord(
    AnalyticsVocabulary.CALL_ENDED,
    mapOf(
      AnalyticsVocabulary.PARAM_VIDEO to event.video,
      AnalyticsVocabulary.PARAM_OUTCOME to outcomeOf(event.outcome),
      AnalyticsVocabulary.PARAM_END_REASON to endReasonOf(event.endReason),
      AnalyticsVocabulary.PARAM_DURATION_BUCKET to AnalyticsBuckets.duration(event.durationSeconds)
    )
  )

  private fun streamEnded(event: AnalyticsEvent.StreamEnded): AnalyticsRecord = AnalyticsRecord(
    AnalyticsVocabulary.STREAM_ENDED,
    mapOf(AnalyticsVocabulary.PARAM_DURATION_BUCKET to AnalyticsBuckets.duration(event.durationSeconds))
  )

  private fun giftSent(event: AnalyticsEvent.GiftSent): AnalyticsRecord {
    val params = mutableMapOf<String, Any>(
      AnalyticsVocabulary.PARAM_VALUE_BUCKET to AnalyticsBuckets.coins(event.coins),
      AnalyticsVocabulary.PARAM_DUPLICATE to event.duplicate
    )
    if (AnalyticsPatterns.ID.matches(event.giftId)) params[AnalyticsVocabulary.PARAM_GIFT_ID] = event.giftId
    return AnalyticsRecord(AnalyticsVocabulary.GIFT_SENT, params)
  }

  /** The call record's final status, folded to a fixed set. Unknown spellings are `other`. */
  private fun outcomeOf(raw: String): String {
    val normalized = raw.lowercase()
    return if (normalized in AnalyticsVocabulary.callOutcomes) normalized else "other"
  }

  /** The internal end code, folded to a fixed set. No code at all means the user hung up. */
  private fun endReasonOf(raw: String?): String {
    val code = raw?.trim().orEmpty()
    if (code.isEmpty()) return AnalyticsVocabulary.END_REASON_LOCAL_HANGUP
    return AnalyticsVocabulary.endReasons[code] ?: AnalyticsVocabulary.END_REASON_OTHER
  }
}

/** What people buy: coin packs through Play, and paid media in a chat. */
internal object PurchaseEventMapper {

  fun map(event: AnalyticsEvent): AnalyticsRecord? = when (event) {
    is AnalyticsEvent.CoinPackPurchaseStarted -> coinPackPurchaseStarted(event)
    is AnalyticsEvent.CoinPackPurchaseCompleted -> coinPackPurchaseCompleted(event)
    is AnalyticsEvent.PaidMediaPurchased -> paidMediaPurchased(event)
    else -> null
  }

  private fun coinPackPurchaseStarted(event: AnalyticsEvent.CoinPackPurchaseStarted): AnalyticsRecord {
    val params = mutableMapOf<String, Any>()
    if (AnalyticsPatterns.ID.matches(event.packId)) params[AnalyticsVocabulary.PARAM_PACK_ID] = event.packId
    // A price Play has not published is zero here, and a zero price would read as a free pack.
    if (event.priceMicros > 0) params[AnalyticsVocabulary.PARAM_PRICE_MICROS] = event.priceMicros
    if (AnalyticsPatterns.CURRENCY.matches(event.currency)) {
      params[AnalyticsVocabulary.PARAM_CURRENCY] = event.currency
    }
    return AnalyticsRecord(AnalyticsVocabulary.COIN_PACK_PURCHASE_STARTED, params)
  }

  private fun coinPackPurchaseCompleted(event: AnalyticsEvent.CoinPackPurchaseCompleted): AnalyticsRecord {
    val params = mutableMapOf<String, Any>(
      AnalyticsVocabulary.PARAM_COINS_BUCKET to AnalyticsBuckets.coins(event.coins),
      AnalyticsVocabulary.PARAM_ALREADY_CREDITED to event.alreadyCredited
    )
    if (AnalyticsPatterns.ID.matches(event.packId)) params[AnalyticsVocabulary.PARAM_PACK_ID] = event.packId
    return AnalyticsRecord(AnalyticsVocabulary.COIN_PACK_PURCHASE_COMPLETED, params)
  }

  private fun paidMediaPurchased(event: AnalyticsEvent.PaidMediaPurchased): AnalyticsRecord = AnalyticsRecord(
    AnalyticsVocabulary.PAID_MEDIA_PURCHASED,
    mapOf(
      AnalyticsVocabulary.PARAM_STAGE to event.stage.toLong(),
      AnalyticsVocabulary.PARAM_STAGES_CHARGED to event.stagesCharged.toLong(),
      AnalyticsVocabulary.PARAM_COINS_BUCKET to AnalyticsBuckets.coins(event.coins)
    )
  )
}
