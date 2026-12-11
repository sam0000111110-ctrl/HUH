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
    assertEquals(4.42f, ratio, 0.05f)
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
  fun `near-black colours keep the old alpha, and the greys show the band`() {
    // White at the preferred alpha over a near-black background lifts the composite while that
    // background's own luminance stays almost nothing, so a band of near-black colours clears AA at
    // 0.45. Color packs the alpha into eight bits, so it reads back as 0.45098, and packs the
    // composite into eight bits per channel too, so the band is not a clean run: #0A0A0A and #181818
    // step while #191919 keeps. The sweep cannot see it - it steps by 51, darkest #333333.
    val keeps = (0..255).filter { v ->
      val grey = Color(red = v / 255f, green = v / 255f, blue = v / 255f)
      BubbleSecondaryText.on(grey).alpha <= BubbleSecondaryText.PREFERRED_ALPHA + 0.005f
    }
    assertTrue("expected a band among the near-black greys, got $keeps", keeps.size in 12..20)
    assertTrue("the band should sit near black, was $keeps", keeps.all { it in 0..40 })
    assertTrue("the sweep's darkest non-zero grey must stay outside the band", 51 !in keeps)
    for (v in keeps) {
      val grey = Color(red = v / 255f, green = v / 255f, blue = v / 255f)
      assertTrue(
        "grey $v kept the preferred alpha at ${contrastOf(Color.White.copy(alpha = 0.45f), grey)}",
        contrastOf(Color.White.copy(alpha = 0.45f), grey) >= BubbleSecondaryText.MIN_CONTRAST
      )
    }

    // The best background for the old constant, and it clears: "45% clears nowhere" is false, and a
    // near-black bubble from another writer keeps the look it had. 4.52:1 as drawn, and the same at
    // the float alpha: the composite's byte is 124 both ways.
    val nearBlack = Color(0xFF111111)
    val chosen = BubbleSecondaryText.on(nearBlack)
    assertEquals(BubbleSecondaryText.PREFERRED_ALPHA, chosen.alpha, 0.005f)
    assertTrue(
      "expected about 4.5:1, was ${contrastOf(chosen, nearBlack)}",
      contrastOf(chosen, nearBlack) >= BubbleSecondaryText.MIN_CONTRAST
    )

    // The band is colours, not only greys: a near-black green keeps the preferred alpha too.
    val nearBlackGreen = Color(0xFF0A110C)
    assertEquals(BubbleSecondaryText.PREFERRED_ALPHA, BubbleSecondaryText.on(nearBlackGreen).alpha, 0.005f)
    assertTrue(
      "rgb(10,17,12) should clear at ${contrastOf(BubbleSecondaryText.on(nearBlackGreen), nearBlackGreen)}",
      contrastOf(BubbleSecondaryText.on(nearBlackGreen), nearBlackGreen) >= BubbleSecondaryText.MIN_CONTRAST
    )

    // Both edges: the grey just below the band and the one just above it step and still clear.
    for (v in listOf(8, 26)) {
      val grey = Color(red = v / 255f, green = v / 255f, blue = v / 255f)
      assertTrue(
        "grey $v should have taken a step, got ${BubbleSecondaryText.on(grey).alpha}",
        BubbleSecondaryText.on(grey).alpha > BubbleSecondaryText.PREFERRED_ALPHA + 0.005f
      )
      assertTrue(contrastOf(BubbleSecondaryText.on(grey), grey) >= BubbleSecondaryText.MIN_CONTRAST)
    }
  }

  @Test
  fun `every bubble the app can produce moves at least one step`() {
    // The six colours the app writes: both defaults and the four picker colours.
    for (hex in listOf("#1E1B2E", "#F1F5F9", "#3B82F6", "#4C1D95", "#065F46", "#831843")) {
      val bubble = BubbleSecondaryText.bubbleColor(hex)
      val chosen = BubbleSecondaryText.on(bubble)
      assertTrue("$hex kept the preferred alpha", chosen.alpha > BubbleSecondaryText.PREFERRED_ALPHA + 0.005f)
      assertTrue("$hex is under AA at ${contrastOf(chosen, bubble)}", contrastOf(chosen, bubble) >= BubbleSecondaryText.MIN_CONTRAST)
    }
    // Black at 45% clears on no background at all: 3.35:1 at best, over pure white.
    assertTrue(contrastOf(Color.Black.copy(alpha = 0.45f), Color.White) < BubbleSecondaryText.MIN_CONTRAST)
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
