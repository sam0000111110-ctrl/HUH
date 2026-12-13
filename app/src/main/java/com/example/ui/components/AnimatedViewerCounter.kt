package com.example.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccessTime
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Timer
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import java.util.Locale
import kotlinx.coroutines.delay
import kotlin.math.roundToInt
import kotlin.random.Random

/** How long the "+N" viewer-delta popup stays on screen. */
private const val DELTA_POPUP_HOLD_MS = 1200L

/**
 * Format timestamp duration elapsed into human readable format (e.g., "14:20" or "01:25:30").
 *
 * ASCII digits and the ASCII colon whatever language the device is set to. A duration is a clock
 * readout, not a quantity in the reader's language, and this one is printed in four places: the
 * live badge here, the call overlay, the private-chat call log and the admin call table. The badge
 * next to it (BroadcastBadgeWidget) and the admin table (AdminLiveHostsScreen) already format with
 * Locale.US, so a device set to Arabic was showing two renderings of one duration.
 */
fun formatStreamDuration(elapsedMillis: Long): String {
    val totalSeconds = (elapsedMillis / 1000).coerceAtLeast(0)
    val hours = totalSeconds / 3600
    val minutes = (totalSeconds % 3600) / 60
    val seconds = totalSeconds % 60
    return if (hours > 0) {
        String.format(Locale.US, "%02d:%02d:%02d", hours, minutes, seconds)
    } else {
        String.format(Locale.US, "%02d:%02d", minutes, seconds)
    }
}

/**
 * Real-time Stream Broadcast Duration Indicator Badge.
 * Automatically ticks every second to show how long the live broadcast has been running.
 *
 * [startedAt] is null when the server never said when the stream started. In that case the badge
 * draws nothing: a timer counting from the moment the card appeared, or a "00:00", would be a
 * duration this device invented, and the viewer would read it as the broadcast's real age.
 */
@Composable
fun StreamLiveDurationBadge(
    startedAt: Long?,
    modifier: Modifier = Modifier,
    fontSize: TextUnit = 8.sp,
    iconSize: Dp = 10.dp,
    containerColor: Color = Color.Black.copy(alpha = 0.65f),
    contentColor: Color = Color(0xFFE2E8F0)
) {
    if (startedAt == null) return
    var elapsedMillis by remember(startedAt) {
        mutableLongStateOf(System.currentTimeMillis() - startedAt)
    }

    LaunchedEffect(startedAt) {
        while (true) {
            elapsedMillis = System.currentTimeMillis() - startedAt
            delay(1000L)
        }
    }

    Surface(
        color = containerColor,
        shape = RoundedCornerShape(6.dp),
        modifier = modifier
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center
        ) {
            Icon(
                imageVector = Icons.Default.Schedule,
                contentDescription = "مدة البث",
                tint = AyerCyan,
                modifier = Modifier.size(iconSize)
            )
            Spacer(modifier = Modifier.width(3.dp))
            Text(
                text = formatStreamDuration(elapsedMillis),
                fontSize = fontSize,
                fontWeight = FontWeight.SemiBold,
                color = contentColor,
                letterSpacing = 0.3.sp
            )
        }
    }
}

/**
 * Format count with comma or k-format if over 10,000.
 *
 * Locale.US in both branches, and they have to agree: the k-form is Latin by construction
 * ("12.3k"), and the same count is drawn by LiveStreamLayout and BroadcastBadgeWidget, which
 * already format with Locale.US. Formatting the plain branch with the device locale instead would
 * change digit set and grouping separator at the 10,000 threshold, inside one badge.
 */
fun formatViewerCount(count: Int): String {
    return when {
        count >= 100_000 -> String.format(Locale.US, "%.1fk", count / 1000.0)
        count >= 10_000 -> String.format(Locale.US, "%.1fk", count / 1000.0)
        else -> String.format(Locale.US, "%,d", count)
    }
}

/**
 * CountUpText Component:
 * Uses a LaunchedEffect and Animatable to smoothly interpolate and count up/down to the target value
 * whenever the targetCount changes, giving an organic live increment/decrement feeling.
 */
@Composable
fun CountUpText(
    targetCount: Int,
    modifier: Modifier = Modifier,
    fontSize: TextUnit = 9.sp,
    fontWeight: FontWeight = FontWeight.SemiBold,
    color: Color = Color.White,
    durationMillis: Int = 600,
    formatAsViewerString: Boolean = true
) {
    val countAnim = remember { Animatable(targetCount.toFloat()) }

    LaunchedEffect(targetCount) {
        countAnim.animateTo(
            targetValue = targetCount.toFloat(),
            animationSpec = tween(durationMillis = durationMillis, easing = FastOutSlowInEasing)
        )
    }

    val displayedValue = countAnim.value.roundToInt()
    val formattedText = if (formatAsViewerString) {
        formatViewerCount(displayedValue)
    } else {
        // Same convention as formatViewerCount: this text sits in the viewer badge, which switches
        // to the Latin k-form above 10,000, so the plain count cannot use the device's digits.
        String.format(Locale.US, "%,d", displayedValue)
    }

    Text(
        text = formattedText,
        fontSize = fontSize,
        fontWeight = fontWeight,
        color = color,
        modifier = modifier
    )
}

/**
 * Smooth Rolling Number Display: Animates individual digits vertically like an odometer
 * when the count changes incrementally.
 */
@Composable
fun RollingNumberText(
    count: Int,
    modifier: Modifier = Modifier,
    fontSize: TextUnit = 9.sp,
    fontWeight: FontWeight = FontWeight.SemiBold,
    color: Color = Color.White
) {
    val formattedString = formatViewerCount(count)

    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center
    ) {
        formattedString.forEachIndexed { index, char ->
            if (char.isDigit()) {
                AnimatedContent(
                    targetState = char,
                    transitionSpec = {
                        if (targetState > initialState) {
                            (slideInVertically(animationSpec = tween(300, easing = FastOutSlowInEasing)) { height -> height } + fadeIn())
                                .togetherWith(slideOutVertically(animationSpec = tween(300, easing = FastOutSlowInEasing)) { height -> -height } + fadeOut())
                        } else {
                            (slideInVertically(animationSpec = tween(300, easing = FastOutSlowInEasing)) { height -> -height } + fadeIn())
                                .togetherWith(slideOutVertically(animationSpec = tween(300, easing = FastOutSlowInEasing)) { height -> height } + fadeOut())
                        }
                    },
                    label = "digit_roll_${index}_$char"
                ) { targetDigit ->
                    Text(
                        text = targetDigit.toString(),
                        fontSize = fontSize,
                        fontWeight = fontWeight,
                        color = color
                    )
                }
            } else {
                Text(
                    text = char.toString(),
                    fontSize = fontSize,
                    fontWeight = fontWeight,
                    color = color
                )
            }
        }
    }
}

/**
 * Real-time Viewer Badge reflecting authoritative server viewer count changes.
 */
@Composable
fun AnimatedViewerCountBadge(
    baseCount: Int,
    modifier: Modifier = Modifier,
    @Suppress("UNUSED_PARAMETER") enableLiveFluctuation: Boolean = false,
    fontSize: TextUnit = 9.sp,
    iconSize: Dp = 11.dp,
    showDeltaPopup: Boolean = true,
    useCountUpText: Boolean = true
) {
    var previousBaseCount by remember { mutableIntStateOf(baseCount) }
    var lastDelta by remember { mutableIntStateOf(0) }
    var showDeltaAnimation by remember { mutableStateOf(false) }

    LaunchedEffect(baseCount) {
        val diff = baseCount - previousBaseCount
        previousBaseCount = baseCount
        if (diff > 0 && showDeltaPopup) {
            lastDelta = diff
            showDeltaAnimation = true
            try {
                delay(DELTA_POPUP_HOLD_MS)
            } finally {
                // A new viewer count cancels this effect mid-hold. Without the finally the flag
                // stayed true, and the run that replaced it skipped the block entirely when the
                // count had gone down, so nothing ever cleared it: the badge stayed scaled up
                // with a stale "+N" on screen for the rest of the stream.
                showDeltaAnimation = false
            }
        }
    }

    val currentCount = baseCount.coerceAtLeast(0)

    val badgeScale by animateFloatAsState(
        targetValue = if (showDeltaAnimation) 1.08f else 1.0f,
        animationSpec = tween(200, easing = FastOutSlowInEasing),
        label = "viewer_badge_scale"
    )

    Box(
        modifier = modifier.scale(badgeScale),
        contentAlignment = Alignment.Center
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center
        ) {
            Icon(
                imageVector = Icons.Default.Visibility,
                contentDescription = "عدد المشاهدين",
                tint = if (showDeltaAnimation) AyerCyan else Color.White,
                modifier = Modifier.size(iconSize)
            )
            Spacer(modifier = Modifier.width(3.dp))
            if (useCountUpText) {
                CountUpText(
                    targetCount = currentCount,
                    fontSize = fontSize,
                    fontWeight = FontWeight.SemiBold,
                    color = if (showDeltaAnimation) AyerCyan else Color.White,
                    durationMillis = 500
                )
            } else {
                RollingNumberText(
                    count = currentCount,
                    fontSize = fontSize,
                    fontWeight = FontWeight.SemiBold,
                    color = if (showDeltaAnimation) AyerCyan else Color.White
                )
            }
        }

        // Floating Real-Time Engagement Indicator (+N)
        if (showDeltaPopup) {
            AnimatedVisibility(
                visible = showDeltaAnimation && lastDelta > 0,
                enter = fadeIn(tween(150)) + slideInVertically(tween(250)) { -it },
                exit = fadeOut(tween(300)) + slideOutVertically(tween(300)) { -it * 2 },
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .offset(x = 10.dp, y = (-12).dp)
            ) {
                Surface(
                    color = Color(0xFF00E676),
                    shape = RoundedCornerShape(4.dp)
                ) {
                    Text(
                        text = "+$lastDelta",
                        color = Color.Black,
                        fontSize = 7.sp,
                        fontWeight = FontWeight.ExtraBold,
                        modifier = Modifier.padding(horizontal = 3.dp, vertical = 1.dp)
                    )
                }
            }
        }
    }
}
