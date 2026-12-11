package com.example.ui.theme

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The secondary lines in a chat bubble have to clear AA on a bubble colour the app does not control,
 * so the check lives on the function that chooses the colour rather than on one bubble.
 *
 * The first case is the defect, kept as a number: white at 45% over the default bubble is 4.41:1,
 * under AA. Every case after it is a bubble the app can actually be handed.
 */
class BubbleSecondaryTextTest {

  private val defaultBubble = BubbleSecondaryText.DEFAULT_BUBBLE
  private val lightBubble = Color(0xFFF2F2F2)

  private fun contrastOf(colour: Color, bubble: Color) =
    BubbleSecondaryText.contrastRatio(BubbleSecondaryText.over(colour, bubble), bubble)

  @Test
  fun `white at 45 percent is below AA on the default bubble, which is the defect`() {
    val old = Color.White.copy(alpha = 0.45f)
    val ratio = contrastOf(old, defaultBubble)
    assertEquals(4.41f, ratio, 0.02f)
    assertTrue("the old constant should be under AA, was $ratio", ratio < BubbleSecondaryText.MIN_CONTRAST)
  }

  @Test
  fun `white at 45 percent is invisible on a light bubble`() {
    val ratio = contrastOf(Color.White.copy(alpha = 0.45f), lightBubble)
    assertTrue("white on #F2F2F2 should be about 1.05:1, was $ratio", ratio < 1.2f)
  }

  @Test
  fun `the default bubble keeps white and raises the alpha only as far as AA needs`() {
    val chosen = BubbleSecondaryText.on(defaultBubble)
    assertEquals(1f, chosen.red, 0.001f)
    assertEquals(1f, chosen.green, 0.001f)
    assertEquals(1f, chosen.blue, 0.001f)
    // 0.45 composites to 4.41:1 and 0.50 to 5.12:1, so one step of 0.05 is the smallest change that clears AA.
    assertEquals(0.50f, chosen.alpha, 0.01f)
    assertTrue(contrastOf(chosen, defaultBubble) >= BubbleSecondaryText.MIN_CONTRAST)
  }

  @Test
  fun `a light bubble gets black ink, which is the only ink that can be read on it`() {
    val chosen = BubbleSecondaryText.on(lightBubble)
    assertEquals(0f, chosen.red, 0.001f)
    assertEquals(0f, chosen.green, 0.001f)
    assertEquals(0f, chosen.blue, 0.001f)
    // Two steps: 0.45 is 3.29:1 and 0.55 is 4.63:1.
    assertEquals(0.55f, chosen.alpha, 0.01f)
    assertTrue("expected about 4.6:1, was ${contrastOf(chosen, lightBubble)}", contrastOf(chosen, lightBubble) >= BubbleSecondaryText.MIN_CONTRAST)
  }

  @Test
  fun `45 percent clears AA on no background at all, which is why every bubble moves`() {
    // The best any background can do for the old constant: white at 45% over a pure black bubble is
    // 4.41:1, and black at 45% over a pure white one is 3.35:1. So it cannot pass anywhere, every
    // bubble takes at least one step, and the smallest change this makes is 0.50.
    assertTrue(contrastOf(Color.White.copy(alpha = 0.45f), Color.Black) < BubbleSecondaryText.MIN_CONTRAST)
    assertTrue(contrastOf(Color.Black.copy(alpha = 0.45f), Color.White) < BubbleSecondaryText.MIN_CONTRAST)
    for (r in 0..255 step 51) {
      for (g in 0..255 step 51) {
        for (b in 0..255 step 51) {
          val bubble = Color(red = r / 255f, green = g / 255f, blue = b / 255f)
          val chosen = BubbleSecondaryText.on(bubble)
          assertTrue(
            "bubble rgb($r,$g,$b) kept 45% at ${chosen.alpha}",
            chosen.alpha > BubbleSecondaryText.PREFERRED_ALPHA
          )
        }
      }
    }
  }

  @Test
  fun `no bubble colour can defeat the choice`() {
    // Every step of 51 in each channel, so the grid covers the corners and the mid greys where a
    // white-or-black ink is weakest.
    for (r in 0..255 step 51) {
      for (g in 0..255 step 51) {
        for (b in 0..255 step 51) {
          val bubble = Color(red = r / 255f, green = g / 255f, blue = b / 255f)
          val chosen = BubbleSecondaryText.on(bubble)
          val ratio = contrastOf(chosen, bubble)
          assertTrue(
            "bubble rgb($r,$g,$b) got ${chosen} at $ratio:1",
            ratio >= BubbleSecondaryText.MIN_CONTRAST
          )
        }
      }
    }
  }

  @Test
  fun `the hex a message carries is read the way the bubble reads it`() {
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("#1E1B2E"))
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("1E1B2E"))
    assertEquals(Color(0xFFF2F2F2), BubbleSecondaryText.bubbleColor("#F2F2F2"))
    assertEquals(Color(0x80FF0000), BubbleSecondaryText.bubbleColor("#80FF0000"))
    assertEquals(BubbleSecondaryText.on(lightBubble), BubbleSecondaryText.onBubble("#F2F2F2"))
  }

  @Test
  fun `an unreadable colour falls back to the default bubble rather than to no colour`() {
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor(null))
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor(""))
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("#12"))
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("not a colour"))
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("#GGGGGG"))
    assertEquals(BubbleSecondaryText.on(defaultBubble), BubbleSecondaryText.onBubble("not a colour"))
  }

  @Test
  fun `the grammar is the container's, so #RGB and #ARGB are not colours here either`() {
    // android.graphics.Color.parseColor accepts only 7- and 9-character hex plus a name, so a
    // short form is drawn as the default bubble - and must get the default bubble's ink, not a
    // light bubble's.
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("#FFF"))
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("#8FFF"))
    assertEquals(BubbleSecondaryText.on(defaultBubble), BubbleSecondaryText.onBubble("#FFF"))
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("#12345"))
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("#123456789"))
  }

  @Test
  fun `a colour name is read the way the platform table reads it, and transparent is not one`() {
    // sColorNameMap in AOSP graphics/java/android/graphics/Color.java. If the platform ever gains a
    // name, this map is where the gap shows.
    val names = mapOf(
      "black" to 0xFF000000L, "darkgray" to 0xFF444444L, "darkgrey" to 0xFF444444L,
      "gray" to 0xFF888888L, "grey" to 0xFF888888L, "lightgray" to 0xFFCCCCCCL,
      "lightgrey" to 0xFFCCCCCCL, "white" to 0xFFFFFFFFL, "red" to 0xFFFF0000L,
      "green" to 0xFF00FF00L, "blue" to 0xFF0000FFL, "yellow" to 0xFFFFFF00L,
      "cyan" to 0xFF00FFFFL, "aqua" to 0xFF00FFFFL, "magenta" to 0xFFFF00FFL,
      "fuchsia" to 0xFFFF00FFL, "lime" to 0xFF00FF00L, "maroon" to 0xFF800000L,
      "navy" to 0xFF000080L, "olive" to 0xFF808000L, "purple" to 0xFF800080L,
      "silver" to 0xFFC0C0C0L, "teal" to 0xFF008080L
    )
    assertEquals(23, names.size)
    for ((name, argb) in names) {
      assertEquals("name $name", Color(argb), BubbleSecondaryText.bubbleColor(name))
      assertEquals("name $name upper", Color(argb), BubbleSecondaryText.bubbleColor(name.uppercase()))
    }
    assertEquals(defaultBubble, BubbleSecondaryText.bubbleColor("transparent"))
    // "white" is drawn white, so the ink has to be black, not white: this is the case a parser that
    // only understood hex would have got wrong in the invisible direction.
    assertEquals(0f, BubbleSecondaryText.onBubble("white").red, 0.001f)
    assertTrue(contrastOf(BubbleSecondaryText.onBubble("white"), Color.White) >= BubbleSecondaryText.MIN_CONTRAST)
  }

  @Test
  fun `the light-mode default bubble is the case this row exists for`() {
    // PrivateChatScreen.kt:137 - the default bubble in light mode, not a colour anyone has to pick.
    val bubble = BubbleSecondaryText.bubbleColor("#F1F5F9")
    assertTrue("white at 45% should be invisible on it, was ${contrastOf(Color.White.copy(alpha = 0.45f), bubble)}", contrastOf(Color.White.copy(alpha = 0.45f), bubble) < 1.1f)
    val chosen = BubbleSecondaryText.onBubble("#F1F5F9")
    assertTrue("expected about 4.6:1, was ${contrastOf(chosen, bubble)}", contrastOf(chosen, bubble) >= BubbleSecondaryText.MIN_CONTRAST)
  }
}
