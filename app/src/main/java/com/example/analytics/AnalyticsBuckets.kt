package com.example.analytics

/**
 * Durations and coin amounts, folded into fixed buckets before they are sent.
 *
 * Two reasons, and neither is cosmetic. A bucket is what a chart can group by: "how long are calls"
 * is answered by five bars and not by a scatter of 1,847 distinct seconds. And a bucket is a smaller
 * claim about a person than an exact number, so a precise call length and a precise spend do not
 * leave the device even though neither is directly identifying.
 *
 * The boundaries are the ones the product's questions are asked with: a call under 30 seconds is
 * usually a mis-connect, and the difference between 1-3 minutes and 3-10 minutes is the difference
 * between a chat and a conversation.
 */
object AnalyticsBuckets {

  const val UNKNOWN = "unknown"

  /** Under 30 s, 30 s to a minute, 1 to 3 minutes, 3 to 10 minutes, over 10 minutes. */
  fun duration(seconds: Int): String = when {
    seconds < 0 -> UNKNOWN
    seconds < 30 -> "under_30s"
    seconds < 60 -> "30s_1m"
    seconds < 180 -> "1m_3m"
    seconds < 600 -> "3m_10m"
    else -> "over_10m"
  }

  /** Nothing, 1 to 9, 10 to 49, 50 to 199, 200 to 999, 1000 and over. */
  fun coins(coins: Int): String = when {
    coins <= 0 -> "zero"
    coins < 10 -> "1_9"
    coins < 50 -> "10_49"
    coins < 200 -> "50_199"
    coins < 1000 -> "200_999"
    else -> "1000_plus"
  }
}
