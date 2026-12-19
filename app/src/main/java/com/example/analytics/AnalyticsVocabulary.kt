package com.example.analytics

/**
 * The closed vocabulary: every event name the app may send and every parameter each one may carry.
 *
 * It is closed on purpose. A mapper that forwards whatever a call site hands it turns a typo into a
 * new event and a helpful developer into a new parameter, and a dashboard with three spellings of
 * one event answers nothing. [AnalyticsEventMapper] drops an event whose name is not here and drops
 * any parameter whose name is not on that event's row, so adding an event or a field is a visible
 * edit to this file rather than something that happens by accident at a call site.
 *
 * The names are snake_case because that is what the analytics console displays and groups by, and
 * because Firebase's own automatic events are named the same way.
 */
object AnalyticsVocabulary {

  const val APP_OPEN = "app_open"
  const val SIGN_UP_COMPLETED = "signup_completed"
  const val MATCH_STARTED = "match_started"
  const val CALL_STARTED = "call_started"
  const val CALL_ENDED = "call_ended"
  const val STREAM_STARTED = "stream_started"
  const val STREAM_ENDED = "stream_ended"
  const val GIFT_SENT = "gift_sent"
  const val COIN_PACK_PURCHASE_STARTED = "coin_pack_purchase_started"
  const val COIN_PACK_PURCHASE_COMPLETED = "coin_pack_purchase_completed"
  const val PAID_MEDIA_PURCHASED = "paid_media_purchased"

  const val PARAM_CHAT_TYPE = "chat_type"
  const val PARAM_VIDEO = "video"
  const val PARAM_DIRECTION = "direction"
  const val PARAM_OUTCOME = "outcome"
  const val PARAM_END_REASON = "end_reason"
  const val PARAM_DURATION_BUCKET = "duration_bucket"
  const val PARAM_GIFT_ID = "gift_id"
  const val PARAM_VALUE_BUCKET = "value_bucket"
  const val PARAM_DUPLICATE = "duplicate"
  const val PARAM_PACK_ID = "pack_id"
  const val PARAM_PRICE_MICROS = "price_micros"
  const val PARAM_CURRENCY = "currency"
  const val PARAM_COINS_BUCKET = "coins_bucket"
  const val PARAM_ALREADY_CREDITED = "already_credited"
  const val PARAM_STAGE = "stage"
  const val PARAM_STAGES_CHARGED = "stages_charged"

  /** Every event name the app may send. Anything else is dropped by the mapper. */
  val eventNames: Set<String> = setOf(
    APP_OPEN,
    SIGN_UP_COMPLETED,
    MATCH_STARTED,
    CALL_STARTED,
    CALL_ENDED,
    STREAM_STARTED,
    STREAM_ENDED,
    GIFT_SENT,
    COIN_PACK_PURCHASE_STARTED,
    COIN_PACK_PURCHASE_COMPLETED,
    PAID_MEDIA_PURCHASED
  )

  /**
   * The parameters each event may carry. An event with no row here may carry nothing, which is the
   * default for the events that are a bare count.
   */
  val parametersByEvent: Map<String, Set<String>> = mapOf(
    APP_OPEN to emptySet(),
    SIGN_UP_COMPLETED to emptySet(),
    MATCH_STARTED to setOf(PARAM_CHAT_TYPE),
    CALL_STARTED to setOf(PARAM_VIDEO, PARAM_DIRECTION),
    CALL_ENDED to setOf(PARAM_VIDEO, PARAM_OUTCOME, PARAM_END_REASON, PARAM_DURATION_BUCKET),
    STREAM_STARTED to emptySet(),
    STREAM_ENDED to setOf(PARAM_DURATION_BUCKET),
    GIFT_SENT to setOf(PARAM_GIFT_ID, PARAM_VALUE_BUCKET, PARAM_DUPLICATE),
    COIN_PACK_PURCHASE_STARTED to setOf(PARAM_PACK_ID, PARAM_PRICE_MICROS, PARAM_CURRENCY),
    COIN_PACK_PURCHASE_COMPLETED to setOf(PARAM_PACK_ID, PARAM_COINS_BUCKET, PARAM_ALREADY_CREDITED),
    PAID_MEDIA_PURCHASED to setOf(PARAM_STAGE, PARAM_STAGES_CHARGED, PARAM_COINS_BUCKET)
  )

  /** Every parameter name that can appear on any event, for the test that keeps this list honest. */
  val allParameterNames: Set<String> = parametersByEvent.values.flatten().toSet()

  /** The match types the app can ask for. */
  val chatTypes: Set<String> = setOf("TEXT", "VOICE", "VIDEO")

  /** The call outcomes the app can record, as the call record spells them. */
  val callOutcomes: Set<String> = setOf("ended", "missed", "cancelled", "rejected", "failed", "blocked", "other")

  /**
   * The internal end codes, folded into a small fixed set.
   *
   * The app has a dozen of them and they are internal strings that have changed before, so they are
   * not sent as they are: a dashboard keyed on `INVITE_NOT_PUBLISHED` would stop meaning anything
   * the day that code is renamed. Anything not in this table is `other`, which is a count worth
   * having on its own.
   */
  val endReasons: Map<String, String> = mapOf(
    "PEER_LEFT" to "remote_hangup",
    "PEER_ENDED" to "remote_hangup",
    "SERVER_ENDED" to "remote_hangup",
    "REJECTED_BY_CALLEE" to "declined",
    "OUT_OF_COINS" to "no_coins",
    "LIVEKIT_NOT_CONFIGURED" to "setup_failed",
    "LIVEKIT_CONNECT_FAILED" to "setup_failed",
    "INVITE_NOT_PUBLISHED" to "setup_failed",
    "MAX_DURATION_REACHED" to "max_duration",
    "USER_LOGOUT" to "signed_out",
    "DISCONNECTED" to "disconnected"
  )

  /** The value a call end reason folds to when the app hung up on its own with no code. */
  const val END_REASON_LOCAL_HANGUP = "local_hangup"

  /** The value an unrecognised end code folds to. */
  const val END_REASON_OTHER = "other"

  /** The values [endReasons] can produce, plus the two that are not in the table. */
  val endReasonValues: Set<String> =
    endReasons.values.toSet() + setOf(END_REASON_LOCAL_HANGUP, END_REASON_OTHER)
}
