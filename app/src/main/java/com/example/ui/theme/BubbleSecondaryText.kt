package com.example.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance

/**
 * The small secondary lines inside a chat bubble: the report link, the refund request, and the
 * seller's delivery line. All three are 10.sp, so AA for normal text applies (4.5:1), and all three
 * were `Color.White.copy(alpha = 0.45f)`.
 *
 * That constant cannot be right, because `bgColorHex` is chosen per message by the client. Over the
 * default bubble #1E1B2E white at 45% composites to about #83838C, 4.41:1 - just under AA. Over a
 * light bubble such as #F2F2F2 the same white composites to about #F8F8F8, 1.05:1: the line is
 * invisible, and the person reading it cannot change the bubble, nor does the sender ever see it.
 *
 * The shape chosen here is a foreground computed against the bubble's actual background, rather than
 * a floor on the alpha with a scrim behind the text. An alpha floor cannot fix a light bubble at all
 * - white over #F2F2F2 is white on white at 1.05:1 whatever its alpha - and a scrim would paint a box
 * behind a 10.sp label and still have to choose a colour for the text over the scrim. Computing the
 * ink is the only shape that is correct for a colour the app does not control.
 *
 * Black or white always clears AA: for any background the better of the two is at least 4.58:1, the
 * worst case sitting where the background's luminance is sqrt(0.0525) - 0.05, so no bubble colour can
 * defeat this. The current look is kept wherever it already passes, and the alpha is raised in
 * [ALPHA_STEP] steps until it does, so the line stays secondary instead of becoming a second primary.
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
   * Reads `#RRGGBB` or `#AARRGGBB`, falling back to [DEFAULT_BUBBLE].
   *
   * Parsed here rather than with `android.graphics.Color.parseColor` because this is the function the
   * unit test exercises and the Android parser is not on the JVM test classpath. The bubble's own
   * container colour still uses the Android parser; both fall back to the same colour, and every
   * value the app writes is one of these two forms.
   */
  fun bubbleColor(bgColorHex: String?): Color {
    val hex = bgColorHex?.trim()?.removePrefix("#") ?: return DEFAULT_BUBBLE
    val value = hex.toLongOrNull(16) ?: return DEFAULT_BUBBLE
    return when (hex.length) {
      6 -> Color(0xFF000000L or value)
      8 -> Color(value)
      else -> DEFAULT_BUBBLE
    }
  }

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
