package com.example

import com.example.ui.text.badgeNameFor
import org.junit.Assert.assertEquals
import org.junit.Test

/** The display rule for server badge names: English outside Arabic, Arabic inside it, each as fallback. */
class BadgeNameDisplayTest {

  @Test
  fun `an english ui shows the english name`() {
    assertEquals("Gold Host", badgeNameFor(isArabicUi = false, nameAr = "مضيف ذهبي", nameEn = "Gold Host"))
  }

  @Test
  fun `an arabic ui shows the arabic name`() {
    assertEquals("مضيف ذهبي", badgeNameFor(isArabicUi = true, nameAr = "مضيف ذهبي", nameEn = "Gold Host"))
  }

  @Test
  fun `a blank english name falls back to arabic`() {
    assertEquals("مضيف ذهبي", badgeNameFor(isArabicUi = false, nameAr = "مضيف ذهبي", nameEn = "  "))
  }

  @Test
  fun `a blank arabic name falls back to english`() {
    assertEquals("Gold Host", badgeNameFor(isArabicUi = true, nameAr = "", nameEn = "Gold Host"))
  }

  @Test
  fun `both blank renders empty rather than a stray space`() {
    assertEquals("", badgeNameFor(isArabicUi = false, nameAr = " ", nameEn = " "))
  }

  @Test
  fun `surrounding whitespace is trimmed`() {
    assertEquals("Gold Host", badgeNameFor(isArabicUi = false, nameAr = " مضيف ذهبي ", nameEn = " Gold Host "))
  }
}
