package com.example.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance

/**
 * The small secondary lines inside a chat bubble: the report link, the refund request, and the
 * seller's delivery line. All three are 10.sp, so AA for normal text applies (4.5:1), and all three
 * were `Color.White.copy(alpha = 0.45f)`.
 *
 * That constant cannot be right, because `bgColorHex` is chosen per message by the client. Over the
 * default bubble #1E1B2E white at 45% composites to #83828C, 4.41:1 - just under AA. And it is not an
 * exotic colour: the light-mode default bubble is #F1F5F9 (`PrivateChatScreen.kt:137`), where the same
 * white composites to #F7FAFC, 1.04:1, so the line is invisible on the default bubble in light mode.
 * Over #F2F2F2 it is #F8F8F8, 1.05:1. The person reading the bubble cannot change it, and the sender
 * never sees it.
 *
 * One limit, stated rather than hidden: an `#AARRGGBB` bubble colour is drawn with its alpha over
 * whatever is behind the bubble, while [on] measures the ink against that value's own RGB, uncomposited.
 * A semi-transparent dark bubble would therefore get white ink while rendering grey. Closing that needs
 * the surface behind the bubble, which this function does not have; nothing in this app writes an
 * alpha-bearing bubble colour, and the palette is five 6-character hexes.
 *
 * The shape chosen here is a foreground computed against the bubble's actual background, rather than
 * a floor on the alpha with a scrim behind the text. An alpha floor cannot fix a light bubble at all
 * - white over #F2F2F2 is white on white at 1.05:1 whatever its alpha - and a scrim would paint a box
 * behind a 10.sp label and still have to choose a colour for the text over the scrim. Computing the
 * ink is the only shape that is correct for a colour the app does not control.
 *
 * Black or white always clears AA: for any background the better of the two is at least 4.58:1, the
 * worst case sitting where the background's luminance is sqrt(0.0525) - 0.05, so no bubble colour can
 * defeat this. The preferred alpha is tried first, so the change is only as large as AA needs, and it
 * survives on one band of near-black colours: white at the preferred alpha over #111111 composites to
 * about #7C7C7C while that background's own luminance is still almost nothing, which is 4.5:1 - just
 * over AA. Color packs an sRGB alpha into eight bits, so the alpha drawn for 0.45 is 0.45098, and the
 * composite it measures is packed too; as drawn the band is fifteen of the 256 greys between #090909
 * and #191919, plus other near-black colours such as rgb(10,17,12). None of them is a colour this app can
 * produce, so every bubble the app can produce moves at least one step - while a near-black bubble from
 * another writer keeps the look it had instead of being pushed brighter for nothing. From there the
 * alpha is raised in [ALPHA_STEP] steps so the line stays secondary rather than becoming a second
 * primary.
 *
 * Callers in `ui/screens` use the qualified name on purpose: `PrivateChatMessageBubble.kt` is cited by
 * line number in docs, and an import there would move every address below it.
 */
object BubbleSecondaryText {

  /** AA for normal text. 10.sp is normal text; large text starts at 18pt, or 14pt bold. */
  const val MIN_CONTRAST = 4.5f

  /** What the line looked like before this existed, kept wherever it already clears AA. */
  const val PREFERRED_ALPHA = 0.45f

  /** The bubble a message gets when its `bgColorHex` cannot be read - the bubble's own fallback. */
  val DEFAULT_BUBBLE = Color(0xFF1E1B2E)

  private const val ALPHA_STEP = 0.05f

  /**
   * 0.45 plus eleven steps of 0.05 is 1.00, so the loop always reaches an opaque ink - and an opaque
   * black or white is never below 4.58:1 on any background, so the fallback after the loop is
   * unreachable rather than a second way to be wrong.
   */
  private const val STEPS = 12

  /**
   * The secondary-line colour for a bubble drawn in [background].
   *
   * White or black, whichever has more contrast against the bubble, at the lowest alpha that still
   * clears [MIN_CONTRAST] once composited over it.
   */
  fun on(background: Color): Color {
    val ink = if (contrastRatio(Color.White, background) >= contrastRatio(Color.Black, background)) {
      Color.White
    } else {
      Color.Black
    }
    for (step in 0 until STEPS) {
      val candidate = ink.copy(alpha = PREFERRED_ALPHA + step * ALPHA_STEP)
      if (contrastRatio(over(candidate, background), background) >= MIN_CONTRAST) return candidate
    }
    return ink
  }

  /** The same decision, from the `bgColorHex` a message carries. */
  fun onBubble(bgColorHex: String?): Color = on(bubbleColor(bgColorHex))

  /**
   * Reads `bgColorHex` with the same grammar the bubble's own container uses.
   *
   * The container parses the value with `android.graphics.Color.parseColor` and falls back to
   * [DEFAULT_BUBBLE] when that throws. parseColor accepts `#RRGGBB`, `#AARRGGBB` and a fixed table of
   * 23 colour names, matched case-insensitively and not trimmed; it does not accept `#RGB` or `#ARGB`.
   * This reads the same grammar over the same table, so the ink is chosen for the colour that will
   * actually be drawn. Reading a different grammar would put the defect back in the other direction: a
   * value the container can draw but this could not read would get the ink for #1E1B2E, and `"white"`
   * would come back white on white.
   *
   * A value outside the grammar is drawn as [DEFAULT_BUBBLE] by the container and gets that bubble's
   * ink here, which is the same colour.
   *
   * This is a second implementation of the platform parser, because `android.graphics.Color` is not on
   * the JVM test classpath. The unit test holds every entry of the table against the value the platform
   * gives it, so a missing or wrong entry fails there rather than in a bubble.
   */
  fun bubbleColor(bgColorHex: String?): Color {
    val value = bgColorHex ?: return DEFAULT_BUBBLE
    if (value.startsWith("#")) {
      val hex = value.substring(1).toLongOrNull(16) ?: return DEFAULT_BUBBLE
      return when (value.length) {
        7 -> Color(0xFF000000L or hex) // #RRGGBB, opaque
        9 -> Color(hex) // #AARRGGBB, alpha kept, as the container draws it
        else -> DEFAULT_BUBBLE
      }
    }
    val named = NAMED_BUBBLE_COLOURS[value.lowercase()] ?: return DEFAULT_BUBBLE
    return Color(named)
  }

  /**
   * `android.graphics.Color`'s name table, `sColorNameMap` in AOSP
   * `graphics/java/android/graphics/Color.java`, with the constants it names. `transparent` is not in
   * it: parseColor throws for that word, and so does this.
   *
   * Internal, not private, because it is the one copy in the tree and the test reads it rather than
   * repeating it: `BubbleNamedColoursTest` walks this map and checks every value against the
   * platform's own `parseColor`. A second transcription in the test is what let a value wrong in
   * both places pass.
   */
  internal val NAMED_BUBBLE_COLOURS: Map<String, Long> = mapOf(
    "black" to 0xFF000000L,
    "darkgray" to 0xFF444444L,
    "darkgrey" to 0xFF444444L,
    "gray" to 0xFF888888L,
    "grey" to 0xFF888888L,
    "lightgray" to 0xFFCCCCCCL,
    "lightgrey" to 0xFFCCCCCCL,
    "white" to 0xFFFFFFFFL,
    "red" to 0xFFFF0000L,
    "green" to 0xFF008000L,
    "blue" to 0xFF0000FFL,
    "yellow" to 0xFFFFFF00L,
    "cyan" to 0xFF00FFFFL,
    "aqua" to 0xFF00FFFFL,
    "magenta" to 0xFFFF00FFL,
    "fuchsia" to 0xFFFF00FFL,
    "lime" to 0xFF00FF00L,
    "maroon" to 0xFF800000L,
    "navy" to 0xFF000080L,
    "olive" to 0xFF808000L,
    "purple" to 0xFF800080L,
    "silver" to 0xFFC0C0C0L,
    "teal" to 0xFF008080L
  )

  /** [foreground] drawn over [background] at its own alpha: what the eye actually sees. */
  fun over(foreground: Color, background: Color): Color {
    val a = foreground.alpha
    return Color(
      red = background.red * (1f - a) + foreground.red * a,
      green = background.green * (1f - a) + foreground.green * a,
      blue = background.blue * (1f - a) + foreground.blue * a,
      alpha = 1f
    )
  }

  /** WCAG 2.x contrast ratio, from 1.0 to 21.0. */
  fun contrastRatio(a: Color, b: Color): Float {
    val la = a.luminance()
    val lb = b.luminance()
    return (maxOf(la, lb) + 0.05f) / (minOf(la, lb) + 0.05f)
  }
}
