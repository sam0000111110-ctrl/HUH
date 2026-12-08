package com.example.util

import java.net.URI

/**
 * H34. The paid-media gate used to be a substring test on the message's uri:
 * `uri.contains("delivered_paid")`. Any uri carrying those characters anywhere - a filename that
 * merely ends with them, a query parameter, a folder named `not_delivered_paid` - passed the gate,
 * and a locked clip or image then rendered from bytes the server never delivered after charging.
 *
 * The gate is a path segment, not a substring: only a uri whose path has a segment that is exactly
 * `delivered_paid` was written by the delivery step. Anything we cannot parse is not delivered.
 */
internal const val DELIVERED_PAID_SEGMENT = "delivered_paid"

internal fun isDeliveredPaidUri(uri: String?): Boolean {
    if (uri.isNullOrBlank()) return false
    val path = runCatching { URI(uri).path }.getOrNull() ?: return false
    val segments = path.split('/')
    // The segment has to be followed by the delivered file itself: a bare `delivered_paid` with
    // nothing after it is not something the delivery step wrote.
    return segments.last().isNotEmpty() && segments.dropLast(1).any { it == DELIVERED_PAID_SEGMENT }
}
