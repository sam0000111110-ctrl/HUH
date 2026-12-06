package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.repository.GiftFeedRow
import com.example.data.repository.GiftReceivedRow
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerSurfaceElevated

/**
 * The public gift feed: what makes a gift visible to everyone, not only to the two people in it.
 * Rows arrive already resolved against the catalog, so an unknown gift shows the generic emoji
 * instead of an empty tile.
 */
@Composable
fun GiftFeedStrip(
    rows: List<GiftFeedRow>,
    title: String,
    modifier: Modifier = Modifier,
    loadFailed: Boolean = false,
    retryLabel: String = "",
    onRetry: () -> Unit = {}
) {
    if (rows.isEmpty() && loadFailed) {
        // A quiet feed stays hidden, but a feed we could not read says so: otherwise the section
        // simply disappears and looks like nobody ever sent a gift.
        Column(modifier = modifier.fillMaxWidth().testTag("gift_feed_load_failed")) {
            Text(
                text = title,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White.copy(alpha = 0.85f)
            )
            Spacer(modifier = Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.gifts_feed_load_failed),
                    fontSize = 12.sp,
                    color = Color.White.copy(alpha = 0.7f),
                    modifier = Modifier.weight(1f, fill = false)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = retryLabel,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    color = AyerGold,
                    modifier = Modifier
                        .testTag("retry_gift_feed_button")
                        .clickable { onRetry() }
                        .padding(vertical = 4.dp)
                )
            }
        }
        return
    }
    if (rows.isEmpty()) return
    Column(modifier = modifier.fillMaxWidth().testTag("gift_feed_strip")) {
        Text(
            text = title,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = Color.White.copy(alpha = 0.85f)
        )
        Spacer(modifier = Modifier.height(8.dp))
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(end = 4.dp)
        ) {
            items(rows, key = { it.key }) { row ->
                GiftFeedChip(
                    emoji = row.emoji,
                    giftName = row.giftName,
                    detail = if (row.recipientName.isBlank()) row.senderName else "${row.senderName} → ${row.recipientName}",
                    coinsCost = row.coinsCost
                )
            }
        }
    }
}

/** The gifts this account received, shown on the profile above the badges. */
@Composable
fun ReceivedGiftsStrip(
    rows: List<GiftReceivedRow>,
    count: Int,
    title: String,
    countLabel: (Int) -> String,
    fromLabel: (String) -> String,
    modifier: Modifier = Modifier
) {
    if (rows.isEmpty() && count <= 0) return
    Column(modifier = modifier.fillMaxWidth().testTag("received_gifts_strip")) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = title,
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White
            )
            Text(
                text = countLabel(count),
                fontSize = 12.sp,
                color = AyerGold,
                fontWeight = FontWeight.SemiBold
            )
        }
        Spacer(modifier = Modifier.height(8.dp))
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(end = 4.dp)
        ) {
            items(rows, key = { it.key }) { row ->
                GiftFeedChip(
                    emoji = row.emoji,
                    giftName = row.giftName,
                    detail = if (row.senderName.isBlank()) "" else fromLabel(row.senderName),
                    coinsCost = row.coinsCost
                )
            }
        }
    }
}

@Composable
private fun GiftFeedChip(
    emoji: String,
    giftName: String,
    detail: String,
    coinsCost: Int
) {
    Card(
        colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.18f))
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(text = emoji, fontSize = 22.sp)
            Column {
                Text(
                    text = if (giftName.isBlank()) emoji else giftName,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White
                )
                if (detail.isNotBlank()) {
                    Text(
                        text = detail,
                        fontSize = 10.sp,
                        color = Color.White.copy(alpha = 0.6f)
                    )
                }
                Text(
                    text = "$coinsCost 🪙",
                    fontSize = 10.sp,
                    color = AyerGold,
                    fontWeight = FontWeight.Bold
                )
            }
        }
    }
}
