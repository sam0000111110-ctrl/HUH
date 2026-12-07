package com.example.ui.components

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
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.data.model.CreatorLeaderboardItem
import com.example.ui.AyerViewModel
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerGoldGlow
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.HuhTheme

/**
 * The creator leaderboard.
 *
 * Every number on this card comes from the server's rank score, and every position is the
 * server's: the card used to be filled from the account's own balance, which showed whoever
 * opened it at rank 1 with a figure nothing had computed. There are four honest states now -
 * loading, a failed read with a retry, a ranking the server says is too small to show, and the
 * page itself with the reader's own position underneath when it falls off the page.
 */
@Composable
fun LeaderboardComponent(
    viewModel: AyerViewModel,
    modifier: Modifier = Modifier
) {
    val state by viewModel.leaderboard.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { viewModel.refreshLeaderboard() }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("leaderboard_component"),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.4f))
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .background(
                                Brush.radialGradient(listOf(AyerGold, AyerGoldGlow)),
                                CircleShape
                            ),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.EmojiEvents,
                            contentDescription = null,
                            tint = Color.Black,
                            modifier = Modifier.size(24.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = stringResource(R.string.lb_title),
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = stringResource(R.string.lb_subtitle),
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textSecondary
                        )
                    }
                }
                IconButton(
                    onClick = { viewModel.refreshLeaderboard() },
                    enabled = !state.loading,
                    modifier = Modifier.testTag("leaderboard_refresh")
                ) {
                    Icon(
                        imageVector = Icons.Default.Refresh,
                        contentDescription = stringResource(R.string.lb_refresh),
                        tint = AyerGold
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            when {
                state.loading && state.rows.isEmpty() -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(96.dp)
                            .testTag("leaderboard_loading"),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(color = AyerGold, strokeWidth = 2.dp)
                    }
                }

                state.failed -> LeaderboardNotice(
                    title = stringResource(R.string.lb_error),
                    body = null,
                    actionLabel = stringResource(R.string.lb_retry),
                    onAction = { viewModel.refreshLeaderboard() },
                    testTag = "leaderboard_error"
                )

                !state.rankable -> LeaderboardNotice(
                    title = stringResource(R.string.lb_empty_title),
                    body = stringResource(R.string.lb_empty_body, state.minimumRequired),
                    actionLabel = null,
                    onAction = null,
                    testTag = "leaderboard_empty"
                )

                else -> {
                    state.rows.forEach { creator ->
                        LeaderboardRowItem(creator)
                        Spacer(modifier = Modifier.height(8.dp))
                    }
                    val me = state.me
                    if (me != null) {
                        Spacer(modifier = Modifier.height(4.dp))
                        MyPositionCard(me)
                    }
                }
            }
        }
    }
}

/** One ranked account: position, name, and the server's score for it. */
@Composable
fun LeaderboardRowItem(creator: CreatorLeaderboardItem) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("leaderboard_row_${creator.rank}"),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(28.dp)
                .background(
                    if (creator.rank <= 3) AyerGold.copy(alpha = 0.25f) else HuhTheme.colors.textSecondary.copy(alpha = 0.12f),
                    CircleShape
                ),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = "${creator.rank}",
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                color = if (creator.rank <= 3) AyerGold else HuhTheme.colors.textSecondary
            )
        }
        Spacer(modifier = Modifier.width(10.dp))
        Text(
            text = creator.name.ifBlank { stringResource(R.string.lb_unknown_creator) },
            fontSize = 13.sp,
            fontWeight = if (creator.isCurrentUser) FontWeight.Bold else FontWeight.SemiBold,
            color = HuhTheme.colors.textPrimary,
            modifier = Modifier.weight(1f)
        )
        if (creator.isCurrentUser) {
            Text(
                text = stringResource(R.string.lb_you),
                fontSize = 10.sp,
                color = AyerGold,
                modifier = Modifier.padding(end = 6.dp)
            )
        }
        Text(
            text = "🪙 ${creator.pointsAccumulated}",
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold,
            color = AyerGold
        )
    }
}

/** Where the reader stands, including when that is far outside the page above. */
@Composable
fun MyPositionCard(creator: CreatorLeaderboardItem) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("leaderboard_me"),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = AyerGold.copy(alpha = 0.12f)),
        border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.35f))
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.lb_your_rank_title),
                    fontSize = 11.sp,
                    color = HuhTheme.colors.textSecondary
                )
                Text(
                    text = stringResource(R.string.lb_you_are, creator.rank),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    color = HuhTheme.colors.textPrimary
                )
            }
            Text(
                text = "🪙 ${creator.pointsAccumulated}",
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = AyerGold
            )
        }
    }
}

/** The two states that are not a page: a read that failed, and a ranking too small to show. */
@Composable
private fun LeaderboardNotice(
    title: String,
    body: String?,
    actionLabel: String?,
    onAction: (() -> Unit)?,
    testTag: String
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp)
            .testTag(testTag),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = title,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = HuhTheme.colors.textPrimary
        )
        if (body != null) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = body,
                fontSize = 11.sp,
                color = HuhTheme.colors.textSecondary
            )
        }
        if (actionLabel != null && onAction != null) {
            Spacer(modifier = Modifier.height(6.dp))
            TextButton(onClick = onAction) {
                Text(text = actionLabel, color = AyerGold, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
        }
    }
}
