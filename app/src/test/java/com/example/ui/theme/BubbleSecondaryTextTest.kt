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
  fun `the current look is kept wherever it already clears AA`() {
    // On a white bubble black ink at 0.45 is 6.27:1, so nothing about the look has to change.
    val chosen = BubbleSecondaryText.on(Color.White)
    assertEquals(BubbleSecondaryText.PREFERRED_ALPHA, chosen.alpha, 0.001f)
    assertEquals(0f, chosen.red, 0.001f)
    assertEquals(0f, chosen.green, 0.001f)
    assertEquals(0f, chosen.blue, 0.001f)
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
}
