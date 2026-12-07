package com.example.ui.components

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.remote.BadgeLevelDto
import com.example.data.remote.MyBadgeStatusDto
import com.example.ui.text.badgeDisplayName
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.HuhTheme
import java.util.Locale

/**
 * Pure badge math shared by the widget and unit tests. Mirrors the backend
 * computeBadgeLevel/badgeProgress rules (backend stays the source of truth).
 */
object BadgeProgressMath {
    fun computeLevel(totalBroadcastSeconds: Long, totalViews: Long, levels: List<BadgeLevelDto>): Int {
        var current = 0
        levels.forEach { cfg ->
            if (totalBroadcastSeconds >= cfg.minBroadcastSeconds && totalViews >= cfg.minTotalViews) {
                if (cfg.level > current) current = cfg.level
            }
        }
        return current
    }

    fun progressFraction(current: Long, currentLevelMin: Long, nextLevelMin: Long): Float {
        if (nextLevelMin <= currentLevelMin) return 1f
        val span = (nextLevelMin - currentLevelMin).toFloat()
        val done = (current - currentLevelMin).toFloat()
        return (done / span).coerceIn(0f, 1f)
    }

    fun formatBroadcastHours(totalBroadcastSeconds: Long): String {
        val hours = totalBroadcastSeconds / 3600
        val minutes = (totalBroadcastSeconds % 3600) / 60
        return String.format(Locale.US, "%d:%02d", hours, minutes)
    }

    fun formatViews(totalViews: Long): String {
        return when {
            totalViews >= 1_000_000 -> String.format(Locale.US, "%.1fM", totalViews / 1_000_000.0)
            totalViews >= 1_000 -> String.format(Locale.US, "%.1fK", totalViews / 1_000.0)
            else -> totalViews.toString()
        }
    }
}

/**
 * Animated broadcast-badge card: current level chip, animated counters for
 * broadcast hours and total views, and animated progress toward the next level.
 */
@Composable
fun BroadcastBadgeWidget(
    status: MyBadgeStatusDto?,
    modifier: Modifier = Modifier
) {
    if (status == null) {
        // H94: a badge that has not loaded is not a creator who has never broadcast. This used to
        // draw level "—" with 0:00, 0 views and empty bars, which reads as real data. Nothing is
        // claimed until the server's status arrives.
        BroadcastBadgeSkeleton(modifier)
        return
    }
    val stats = status.stats
    val totalSeconds = stats?.totalBroadcastSeconds ?: 0L
    val totalViews = stats?.totalViews ?: 0L
    val currentLevel = status?.currentLevel ?: 0
    val currentBadge = status?.currentBadge
    val nextBadge = status?.nextBadge

    val pulseTransition = rememberInfiniteTransition(label = "badgePulse")
    val pulseScale by pulseTransition.animateFloat(
        initialValue = 1f,
        targetValue = 1.08f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1400, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "badgePulseScale"
    )

    val currentMinSeconds = currentBadge?.minBroadcastSeconds ?: 0L
    val currentMinViews = currentBadge?.minTotalViews ?: 0L
    val nextMinSeconds = nextBadge?.minBroadcastSeconds ?: totalSeconds
    val nextMinViews = nextBadge?.minTotalViews ?: totalViews

    val hoursTarget = BadgeProgressMath.progressFraction(totalSeconds, currentMinSeconds, nextMinSeconds)
    val viewsTarget = BadgeProgressMath.progressFraction(totalViews, currentMinViews, nextMinViews)
    val hoursProgress by animateFloatAsState(
        targetValue = hoursTarget,
        animationSpec = tween(durationMillis = 1200, easing = FastOutSlowInEasing),
        label = "badgeHoursProgress"
    )
    val viewsProgress by animateFloatAsState(
        targetValue = viewsTarget,
        animationSpec = tween(durationMillis = 1200, easing = FastOutSlowInEasing),
        label = "badgeViewsProgress"
    )

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("broadcast_badge_widget"),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.45f))
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .graphicsLayer {
                            scaleX = if (currentLevel > 0) pulseScale else 1f
                            scaleY = if (currentLevel > 0) pulseScale else 1f
                        }
                        .clip(CircleShape)
                        .background(
                            Brush.radialGradient(
                                colors = listOf(AyerGold.copy(alpha = 0.85f), AyerGold.copy(alpha = 0.25f))
                            )
                        )
                        .testTag("broadcast_badge_level_chip"),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Icon(
                            Icons.Default.EmojiEvents,
                            contentDescription = null,
                            tint = Color.White,
                            modifier = Modifier.size(18.dp)
                        )
                        Text(
                            text = if (currentLevel > 0) "Lv.$currentLevel" else "—",
                            color = Color.White,
                            fontWeight = FontWeight.Black,
                            fontSize = 13.sp,
                            modifier = Modifier.testTag("broadcast_badge_level_number")
                        )
                    }
                }
                Spacer(modifier = Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.badge_live_card_title),
                        color = AyerGold,
                        fontWeight = FontWeight.Black,
                        fontSize = 15.sp
                    )
                    Text(
                        text = currentBadge?.badgeDisplayName() ?: stringResource(R.string.badge_live_empty),
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                        fontSize = 13.sp,
                        modifier = Modifier.testTag("broadcast_badge_name")
                    )
                    if (nextBadge != null) {
                        Text(
                            text = stringResource(
                                R.string.badge_live_next_level,
                                nextBadge.badgeDisplayName(),
                                nextBadge.level
                            ),
                            color = AyerCyan,
                            fontSize = 11.sp
                        )
                    } else if (currentLevel > 0) {
                        Text(
                            text = stringResource(R.string.badge_live_max_level),
                            color = AyerCyan,
                            fontSize = 11.sp
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            BadgeProgressRow(
                icon = {
                    Icon(Icons.Default.LiveTv, contentDescription = null, tint = AyerCyan, modifier = Modifier.size(16.dp))
                },
                label = stringResource(R.string.badge_live_hours_label),
                valueText = stringResource(
                    R.string.badge_live_hours_value,
                    BadgeProgressMath.formatBroadcastHours(totalSeconds)
                ),
                progress = hoursProgress,
                progressTag = "broadcast_badge_hours_progress",
                valueTag = "broadcast_badge_hours_value"
            )
            Spacer(modifier = Modifier.height(10.dp))
            BadgeProgressRow(
                icon = {
                    Icon(Icons.Default.Visibility, contentDescription = null, tint = AyerGold, modifier = Modifier.size(16.dp))
                },
                label = stringResource(R.string.badge_live_views_label),
                valueText = BadgeProgressMath.formatViews(totalViews),
                progress = viewsProgress,
                progressTag = "broadcast_badge_views_progress",
                valueTag = "broadcast_badge_views_value"
            )
        }
    }
}

/**
 * What the badge card shows while its status is unknown: the same footprint, no numbers.
 */
@Composable
private fun BroadcastBadgeSkeleton(modifier: Modifier = Modifier) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("broadcast_badge_skeleton"),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.25f))
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ShimmerBox(modifier = Modifier.size(56.dp), shape = CircleShape)
                Spacer(modifier = Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    ShimmerBox(modifier = Modifier.fillMaxWidth(0.55f), height = 15.dp)
                    Spacer(modifier = Modifier.height(8.dp))
                    ShimmerBox(modifier = Modifier.fillMaxWidth(0.75f), height = 12.dp)
                }
            }
            Spacer(modifier = Modifier.height(14.dp))
            ShimmerBox(modifier = Modifier.fillMaxWidth(), height = 14.dp)
            Spacer(modifier = Modifier.height(10.dp))
            ShimmerBox(modifier = Modifier.fillMaxWidth(), height = 14.dp)
        }
    }
}

@Composable
private fun BadgeProgressRow(
    icon: @Composable () -> Unit,
    label: String,
    valueText: String,
    progress: Float,
    progressTag: String,
    valueTag: String
) {
    Column {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                icon()
                Spacer(modifier = Modifier.width(6.dp))
                Text(label, color = HuhTheme.colors.textSecondary, fontSize = 12.sp)
            }
            Text(
                valueText,
                color = Color.White,
                fontWeight = FontWeight.Bold,
                fontSize = 12.sp,
                modifier = Modifier.testTag(valueTag)
            )
        }
        Spacer(modifier = Modifier.height(4.dp))
        LinearProgressIndicator(
            progress = { progress },
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp)
                .clip(RoundedCornerShape(3.dp))
                .testTag(progressTag),
            color = AyerGold,
            trackColor = AyerGold.copy(alpha = 0.15f)
        )
    }
}
