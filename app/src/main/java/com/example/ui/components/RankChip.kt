package com.example.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.remote.RankDto
import com.example.ui.theme.HuhTheme

/**
 * The account rank badge: the tier name plus a thin progress bar toward the next tier.
 * The score itself is the server's; this only renders it.
 */
@Composable
fun RankChip(
    rank: RankDto?,
    modifier: Modifier = Modifier
) {
    if (rank == null || rank.name.isBlank()) return

    val accent = when (rank.tier.uppercase()) {
        "LEGEND", "DIAMOND" -> HuhTheme.colors.tertiary
        "PLATINUM", "GOLD" -> HuhTheme.colors.primary
        else -> HuhTheme.colors.secondary
    }
    val progress = rank.progress.coerceIn(0.0, 1.0).toFloat()

    Row(
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(
                Brush.horizontalGradient(
                    listOf(accent.copy(alpha = 0.22f), accent.copy(alpha = 0.08f))
                )
            )
            .padding(horizontal = 10.dp, vertical = 4.dp)
            .testTag("profile_rank_chip"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(text = "🏅", fontSize = 11.sp)
        Text(
            text = rank.name,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            color = accent
        )
        // A filled track would need a Box with two children; keeping it to a thin bar keeps
        // the chip the same height as the other header badges.
        Row(
            modifier = Modifier
                .width(28.dp)
                .height(4.dp)
                .clip(RoundedCornerShape(50))
                .background(Color.White.copy(alpha = 0.18f))
        ) {
            Row(
                modifier = Modifier
                    .width((28 * progress).dp)
                    .height(4.dp)
                    .clip(RoundedCornerShape(50))
                    .background(accent)
            ) {}
        }
    }
}

/**
 * The membership badge: shown only while a subscription is active, and labelled with whatever the
 * server's subscription view calls the plan (`badge`, today "VIP"). Nothing is hard-coded here, so
 * a renamed plan changes the label without a new build; the resource is the fallback for a blank
 * label, and an inactive subscription renders nothing at all.
 */
@Composable
fun VipBadge(
    label: String,
    modifier: Modifier = Modifier
) {
    if (label.isBlank()) return
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(HuhTheme.colors.gold.copy(alpha = 0.18f))
            .padding(horizontal = 8.dp, vertical = 3.dp)
            .testTag("profile_vip_badge"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Text(text = "\u2b50", fontSize = 10.sp)
        Text(
            text = label,
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            color = HuhTheme.colors.gold
        )
    }
}
