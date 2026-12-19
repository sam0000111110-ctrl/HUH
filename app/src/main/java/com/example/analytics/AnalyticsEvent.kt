package com.example.analytics

/**
 * One thing that happened in the product, as the app knows it.
 *
 * This is the domain side of product analytics and it holds no analytics SDK type: an event is a
 * Kotlin value, and [AnalyticsEventMapper] is the only place that turns one into the name and
 * parameters an SDK receives. That split is what makes the mapping testable without a device and
 * without a Firebase project, which is the whole reason it exists (docs/PRODUCT_ANALYTICS.md).
 *
 * The set is deliberately small: every event here answers a question somebody will actually ask
 * about this product, and the doc names the question next to each one. An event that nobody would
 * query is a maintenance cost with no answer behind it, so it does not go in this file.
 *
 * What an event may carry is equally deliberate. No event takes a name, a phone number, a message
 * body, a media URL, a stream title or any other free text: the fields below are ids from a fixed
 * vocabulary, counts, flags and durations, and [AnalyticsEventMapper] drops anything that is not
 * shaped like one. A field that would have to carry what a person typed does not belong here.
 */
sealed interface AnalyticsEvent {
  /** The app reached the foreground-worthy point of a launch. The retention denominator. */
  data object AppOpen : AnalyticsEvent

  /** The server created this account on this sign-in, so this is a new person, not a return. */
  data object SignUpCompleted : AnalyticsEvent

  /** A random match was found and the two people were put in a room together. */
  data class MatchStarted(val chatType: String) : AnalyticsEvent

  /**
   * A call was actually placed or answered on this device. [video] is the call type the server
   * agreed to, which is not always the one the caller asked for: a downgrade is the truth here.
   */
  data class CallStarted(val video: Boolean, val direction: CallDirection) : AnalyticsEvent

  /**
   * A call this device placed or answered is over.
   *
   * [outcome] is the server's final status for the call and [endReason] the internal code that
   * ended it, both mapped to a fixed vocabulary by the mapper. [durationSeconds] is the connected
   * duration the call record reports, not wall-clock time from the first tap.
   */
  data class CallEnded(
    val outcome: String,
    val endReason: String?,
    val durationSeconds: Int,
    val video: Boolean
  ) : AnalyticsEvent

  /** This device started broadcasting. Viewing a stream is not this event. */
  data object StreamStarted : AnalyticsEvent

  /** A broadcast this device was hosting ended. */
  data class StreamEnded(val durationSeconds: Int) : AnalyticsEvent

  /**
   * A gift was charged and sent. [giftId] is the catalog id, never the gift's display name, which
   * is text the catalog owns and could be localised or changed by an admin.
   */
  data class GiftSent(val giftId: String, val coins: Int, val duplicate: Boolean) : AnalyticsEvent

  /**
   * The Play payment sheet was opened for a coin pack. [priceMicros] and [currency] come from the
   * Play product details the sheet is about to show, and are zero and blank when Play had not
   * published a price for that pack yet.
   */
  data class CoinPackPurchaseStarted(
    val packId: String,
    val priceMicros: Long,
    val currency: String
  ) : AnalyticsEvent

  /**
   * The server verified a Play purchase and credited coins. [alreadyCredited] is true when the
   * server recognised the token and charged nothing new, which is a replay and not a sale.
   */
  data class CoinPackPurchaseCompleted(
    val packId: String,
    val coins: Int,
    val alreadyCredited: Boolean
  ) : AnalyticsEvent

  /**
   * A paid photo or video stage was charged and delivered. [coins] is what the tap cost.
   *
   * A replay of a stage that was already paid for charges nothing and is not this event: a purchase
   * count that includes replays answers the wrong question.
   */
  data class PaidMediaPurchased(
    val stage: Int,
    val stagesCharged: Int,
    val coins: Int
  ) : AnalyticsEvent
}

/** Which side of a call this device was on. */
enum class CallDirection {
  OUTGOING,
  INCOMING
}
