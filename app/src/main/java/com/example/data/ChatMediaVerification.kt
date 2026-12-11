package com.example.data

/**
 * Asks the server to score a paid image before anyone can buy it.
 *
 * The server owns the decision. `POST /api/chat/media-verify` scores the object the seller just
 * uploaded and writes a clearance that the unlock route requires while chat media moderation is on;
 * a refused image is deleted and never gets one. The client's whole job is to ask at the right
 * moment and to say what came back.
 *
 * The flag is the server's, read from `/api/config/flags`. Off - which is how it ships - means no
 * request leaves the device at all, so a seller's upload behaves exactly as it did before this
 * existed, network included. That is why the decision lives here rather than at the call site: a
 * caller cannot forget the flag and make the request anyway.
 *
 * On, it covers paid images only: a priced video is never scored here or anywhere else, so turning
 * the flag on moderates images and leaves video unmoderated. That gap is its own row, not a
 * reason for this helper to refuse a video.
 */
internal object ChatMediaVerification {
    /** What the seller's send should do after the paid upload has been written. */
    internal sealed interface Outcome {
    /** Nothing was asked: the flag is off, or the message is not a gated object. */
    data object NotAsked : Outcome

    /** The server scored the object and wrote its clearance. */
    data object Cleared : Outcome

    /** The server refused it and deleted the object. [message] is its own Arabic sentence. */
    data class Refused(val code: String, val message: String?) : Outcome

    /** The server said the feature is off. Not a refusal: the upload stands. */
    data object FeatureOff : Outcome

    /** The call failed or answered something unreadable. Not a refusal: the upload stands. */
    data class Failed(val reason: String) : Outcome
  }

  /** The answer as the transport saw it, so the decision can be tested without a device. */
  internal sealed interface Answer {
    data object Cleared : Answer

    data class Refused(val code: String, val message: String?) : Answer

    /** `503 FEATURE_DISABLED`: the server has the flag off even though this device thought it on. */
    data object FeatureDisabled : Answer

    data class Failed(val reason: String) : Answer
  }

  /** The one code that means "the flag is off", as opposed to a refusal. */
  internal const val FEATURE_DISABLED = "FEATURE_DISABLED"

  /**
   * Reads the server's answer.
   *
   * The code decides, not the status: the route answers `503` both when the feature is off and when
   * the scorer could not run, and those are opposite answers to the seller. Reading the status alone
   * would let a scorer outage pass as "no gate" and leave an unscored image on sale.
   */
  internal fun answerFor(status: Int, error: String?, message: String?): Answer = when {
    status in 200..299 -> Answer.Cleared
    error == FEATURE_DISABLED -> Answer.FeatureDisabled
    !error.isNullOrBlank() -> Answer.Refused(error, message)
    else -> Answer.Failed("verify answered $status")
  }

  /**
   * Whether to ask at all. A free message is not a scored object, and neither is one that fell back
   * to an inline data URI, so both answer false without looking at the flag.
   */
  internal fun shouldAsk(flagEnabled: Boolean, paidStoragePath: String?): Boolean =
    flagEnabled && !paidStoragePath.isNullOrBlank()

  internal suspend fun verifyPaidUpload(
    flagEnabled: Boolean,
    paidStoragePath: String?,
    ask: suspend () -> Answer
  ): Outcome {
    if (!shouldAsk(flagEnabled, paidStoragePath)) return Outcome.NotAsked
    return when (val answer = ask()) {
      is Answer.Cleared -> Outcome.Cleared
      is Answer.Refused -> Outcome.Refused(answer.code, answer.message)
      is Answer.FeatureDisabled -> Outcome.FeatureOff
      is Answer.Failed -> Outcome.Failed(answer.reason)
    }
  }
}
