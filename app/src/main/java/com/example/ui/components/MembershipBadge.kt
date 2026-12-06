package com.example.ui.components

import com.example.data.remote.SubscriptionStatusDto

/**
 * The membership badge label, decided in one place so the rule is testable and the screens stay
 * thin: nothing while the subscription is inactive, the server's own badge label while it is
 * active, and a resource fallback when the server sends no label.
 */
object MembershipBadge {
  fun labelFor(status: SubscriptionStatusDto?, fallback: String): String? {
    if (status?.active != true) return null
    val badge = status.badge?.trim().orEmpty()
    return if (badge.isNotEmpty()) badge else fallback.ifBlank { null }
  }
}
