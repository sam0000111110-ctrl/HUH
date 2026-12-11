package com.example.ui.theme

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The 23 names `android.graphics.Color.parseColor` accepts, checked against the parser itself.
 *
 * The table is [BubbleSecondaryText.NAMED_BUBBLE_COLOURS] and this reads it; there is no second copy
 * in the tree. Until this existed the test held its own transcription, so a value wrong in both
 * places passed - and three entries are deliberately not CSS (`green` is #00FF00, not #008000, and
 * the greys are #444444 / #888888 / #CCCCCC), which is the mistake someone editing from web
 * knowledge makes and a transcription agrees with.
 *
 * Robolectric rather than the plain JVM classpath, because `android.graphics.Color` is not on it:
 * the oracle is the platform's own parser, the one the bubble's container uses to draw the colour.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BubbleNamedColoursTest {

  private fun platformArgb(name: String): Long =
    android.graphics.Color.parseColor(name).toLong() and 0xFFFFFFFFL

  @Test
  fun `every name in the table is the colour the platform gives that name`() {
    val table = BubbleSecondaryText.NAMED_BUBBLE_COLOURS
    for ((name, argb) in table) {
      assertEquals(
        "$name is 0x${argb.toString(16)} in the table and 0x${platformArgb(name).toString(16)} " +
          "from android.graphics.Color.parseColor",
        platformArgb(name),
        argb
      )
      assertEquals(
        "$name and ${name.uppercase()} are not the same colour",
        BubbleSecondaryText.bubbleColor(name),
        BubbleSecondaryText.bubbleColor(name.uppercase())
      )
    }
  }

  @Test
  fun `the table is the whole name table and holds nothing the platform rejects`() {
    val size = BubbleSecondaryText.NAMED_BUBBLE_COLOURS.size
    assertEquals(
      "the table holds $size names and the platform's name table holds 23: if the platform has " +
        "gained one, add it to BubbleSecondaryText.NAMED_BUBBLE_COLOURS; if the table has gained one " +
        "the platform does not accept, take it out",
      23,
      size
    )
    for (word in listOf("transparent", "none", "grey50", "")) {
      assertTrue(
        "\"$word\" is not a name the platform accepts, so the table must not carry it",
        word !in BubbleSecondaryText.NAMED_BUBBLE_COLOURS
      )
    }
  }

  @Test
  fun `a name the platform refuses is drawn as the default bubble, not as a colour`() {
    assertEquals(BubbleSecondaryText.DEFAULT_BUBBLE, BubbleSecondaryText.bubbleColor("transparent"))
    assertNotEquals(
      "transparent must not resolve to a colour of its own",
      Color(0x00000000),
      BubbleSecondaryText.bubbleColor("transparent")
    )
  }
}
