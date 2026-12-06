package com.example.ui.components

import com.example.data.remote.SubscriptionStatusDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MembershipBadgeTest {

  @Test
  fun `no badge while the subscription is inactive or missing`() {
    assertNull(MembershipBadge.labelFor(null, "VIP"))
    assertNull(MembershipBadge.labelFor(SubscriptionStatusDto(active = false, badge = "VIP"), "VIP"))
  }

  @Test
  fun `the server's own label wins while the subscription is active`() {
    assertEquals("VIP", MembershipBadge.labelFor(SubscriptionStatusDto(active = true, badge = "VIP"), "fallback"))
    assertEquals("GOLD CLUB", MembershipBadge.labelFor(SubscriptionStatusDto(active = true, badge = "GOLD CLUB"), "VIP"))
  }

  @Test
  fun `a blank server label falls back to the resource`() {
    assertEquals("VIP", MembershipBadge.labelFor(SubscriptionStatusDto(active = true, badge = "  "), "VIP"))
  }
}
