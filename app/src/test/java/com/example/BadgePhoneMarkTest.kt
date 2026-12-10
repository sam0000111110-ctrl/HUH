package com.example

import com.example.data.remote.BadgeUserDto
import com.example.ui.text.BadgePhoneMark
import com.example.ui.text.badgePhoneMark
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The badge admin list is the one screen where a super admin reads other people's phone numbers, so
 * it has to say whether the number was proved. `phone_verified` is what the server stores: a number
 * the client posted carries false, a number the token proved carries true.
 *
 * The invariant that matters is the third case: a body with no flag at all must read as typed, never
 * as verified. An older backend, or a body that lost the field, is not proof of anything.
 */
class BadgePhoneMarkTest {

  private val adapter =
    Moshi.Builder().add(KotlinJsonAdapterFactory()).build().adapter(BadgeUserDto::class.java)

  @Test
  fun `a number the token proved is marked verified`() {
    val dto = adapter.fromJson("""{"uid":"u1","phoneNumber":"+201000000001","phoneVerified":true}""")!!
    assertEquals(BadgePhoneMark.VERIFIED, badgePhoneMark(dto.phoneVerified))
  }

  @Test
  fun `a number the client posted is marked unverified`() {
    val dto = adapter.fromJson("""{"uid":"u1","phoneNumber":"+201000000001","phoneVerified":false}""")!!
    assertEquals(BadgePhoneMark.UNVERIFIED, badgePhoneMark(dto.phoneVerified))
  }

  @Test
  fun `a body with no flag is not read as verified`() {
    val dto = adapter.fromJson("""{"uid":"u1","phoneNumber":"+201000000001"}""")!!
    assertEquals(BadgePhoneMark.UNVERIFIED, badgePhoneMark(dto.phoneVerified))
  }

  @Test
  fun `the server's other flag is carried too`() {
    val dto = adapter.fromJson("""{"uid":"u1","phoneNumber":"+201000000001","emailVerified":true}""")!!
    assertEquals(true, dto.emailVerified)
  }
}
