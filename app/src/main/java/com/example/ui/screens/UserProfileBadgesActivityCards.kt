package com.example.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForwardIos
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.automirrored.filled.TrendingUp
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Badge
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Business
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.CardGiftcard
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.DeleteForever
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.LightMode
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.MilitaryTech
import androidx.compose.material.icons.filled.MonetizationOn
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.ReceiptLong
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.SwitchAccount
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VpnKey
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.FloatingActionButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import com.example.R
import com.example.ui.text.AppCopyKeys
import com.example.ui.text.appCopy
import androidx.compose.ui.res.stringResource
import com.example.data.model.PointTransaction
import com.example.data.model.UserProfile
import com.example.data.model.currentAgencyLevel
import com.example.data.remote.FeatureFlagsDto
import com.example.ui.AyerViewModel
import com.example.ui.components.ReceivedGiftsStrip
import com.example.ui.components.AgeVerifiedBadge
import com.example.ui.components.BroadcastBadgeWidget
import com.example.ui.components.DailyMissionsCard
import com.example.ui.components.LeaderboardComponent
import com.example.ui.components.LanguageSelectionBottomSheet
import com.example.ui.components.LanguageSelectionSettingRow
import com.example.ui.locale.AppLanguage
import com.example.ui.locale.AppStrings
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.HuhTheme
import com.example.util.QrMatrixGenerator
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
/**
 * Badges & Achievements Section (Horizontal Scrollable Row of Milestone Icons)
 */
@Composable
fun BadgesAndAchievementsCard(
    onMilestoneClick: (UserMilestoneBadge) -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val milestones = remember {
        listOf(
            UserMilestoneBadge(
                id = "star_host",
                title = context.getString(R.string.up_ms_week_star),
                subtitle = context.getString(R.string.up_ms_week_star_desc),
                category = context.getString(R.string.up_ms_live),
                icon = Icons.Default.Star,
                rarityColor = Color(0xFFFBBF24),
                rarityLabel = context.getString(R.string.up_gold),
                isUnlocked = true,
                progress = 50,
                maxProgress = 50,
                unlockedDate = "15 سبتمبر 2026",
                rewardPoints = 1200
            ),
            UserMilestoneBadge(
                id = "gift_hunter",
                title = context.getString(R.string.up_ms_gift_hunter),
                subtitle = context.getString(R.string.up_ms_gift_hunter_desc),
                category = context.getString(R.string.up_ms_gifts),
                icon = Icons.Default.CardGiftcard,
                rarityColor = Color(0xFFFF2A85),
                rarityLabel = context.getString(R.string.up_diamond),
                isUnlocked = true,
                progress = 10000,
                maxProgress = 10000,
                unlockedDate = "18 سبتمبر 2026",
                rewardPoints = 2500
            ),
            UserMilestoneBadge(
                id = "first_stream",
                title = context.getString(R.string.up_ms_first_stream),
                subtitle = context.getString(R.string.up_ms_first_stream_desc),
                category = context.getString(R.string.up_ms_stream),
                icon = Icons.Default.Videocam,
                rarityColor = Color(0xFFCD7F32),
                rarityLabel = context.getString(R.string.up_bronze),
                isUnlocked = true,
                progress = 1,
                maxProgress = 1,
                unlockedDate = "01 سبتمبر 2026",
                rewardPoints = 300
            ),
            UserMilestoneBadge(
                id = "global_connector",
                title = context.getString(R.string.up_ms_global),
                subtitle = context.getString(R.string.up_ms_global_desc),
                category = context.getString(R.string.up_ms_random_match),
                icon = Icons.Default.Public,
                rarityColor = Color(0xFF38BDF8),
                rarityLabel = context.getString(R.string.up_silver),
                isUnlocked = true,
                progress = 20,
                maxProgress = 20,
                unlockedDate = "10 سبتمبر 2026",
                rewardPoints = 800
            ),
            UserMilestoneBadge(
                id = "ayer_ambassador",
                title = context.getString(R.string.up_ms_ambassador),
                subtitle = context.getString(R.string.up_ms_ambassador_desc),
                category = context.getString(R.string.up_ms_invites),
                icon = Icons.Default.Groups,
                rarityColor = Color(0xFFA855F7),
                rarityLabel = context.getString(R.string.up_royal),
                isUnlocked = false,
                progress = 32,
                maxProgress = 50,
                rewardPoints = 3000
            ),
            UserMilestoneBadge(
                id = "challenge_king",
                title = context.getString(R.string.up_ms_challenge_king),
                subtitle = context.getString(R.string.up_ms_challenge_king_desc),
                category = context.getString(R.string.up_ms_pk),
                icon = Icons.Default.MilitaryTech,
                rarityColor = Color(0xFFEF4444),
                rarityLabel = context.getString(R.string.up_legendary),
                isUnlocked = false,
                progress = 9,
                maxProgress = 15,
                rewardPoints = 2000
            ),
            UserMilestoneBadge(
                id = "vip_elite",
                title = context.getString(R.string.up_ms_vip_elite),
                subtitle = context.getString(R.string.up_ms_vip_elite_desc),
                category = context.getString(R.string.up_ms_rank),
                icon = Icons.Default.WorkspacePremium,
                rarityColor = Color(0xFF10B981),
                rarityLabel = context.getString(R.string.up_master),
                isUnlocked = true,
                progress = 1,
                maxProgress = 1,
                unlockedDate = "12 سبتمبر 2026",
                rewardPoints = 5000
            )
        )
    }

    val unlockedCount = milestones.count { it.isUnlocked }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("badges_and_achievements_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.gold.copy(alpha = 0.35f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .background(HuhTheme.colors.gold.copy(alpha = 0.18f), CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.EmojiEvents,
                            contentDescription = null,
                            tint = HuhTheme.colors.gold,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = stringResource(R.string.up_badges_title),
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = stringResource(R.string.up_badges_unlocked, unlockedCount, milestones.size),
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = HuhTheme.colors.gold.copy(alpha = 0.15f),
                    border = BorderStroke(1.dp, HuhTheme.colors.gold.copy(alpha = 0.35f))
                ) {
                    Text(
                        text = "🏆 $unlockedCount/${milestones.size}",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.gold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Horizontal Scrollable Row
            LazyRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("badges_horizontal_row"),
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                items(milestones) { badge ->
                    MilestoneBadgeItem(
                        badge = badge,
                        onClick = { onMilestoneClick(badge) }
                    )
                }
            }
        }
    }
}

@Composable
fun MilestoneBadgeItem(
    badge: UserMilestoneBadge,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier
            .width(115.dp)
            .clip(RoundedCornerShape(16.dp))
            .clickable { onClick() }
            .testTag("badge_item_${badge.id}"),
        shape = RoundedCornerShape(16.dp),
        color = if (badge.isUnlocked) HuhTheme.colors.surfaceVariant.copy(alpha = 0.7f) else HuhTheme.colors.surfaceVariant.copy(alpha = 0.3f),
        border = BorderStroke(
            if (badge.isUnlocked) 1.5.dp else 1.dp,
            if (badge.isUnlocked) badge.rarityColor.copy(alpha = 0.6f) else HuhTheme.colors.outline.copy(alpha = 0.25f)
        )
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(10.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            // Icon Badge with Glowing Border
            Box(
                modifier = Modifier
                    .size(46.dp)
                    .background(
                        if (badge.isUnlocked) badge.rarityColor.copy(alpha = 0.18f)
                        else HuhTheme.colors.textTertiary.copy(alpha = 0.1f),
                        CircleShape
                    )
                    .border(
                        1.5.dp,
                        if (badge.isUnlocked) badge.rarityColor else HuhTheme.colors.textTertiary.copy(alpha = 0.3f),
                        CircleShape
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = badge.icon,
                    contentDescription = badge.title,
                    tint = if (badge.isUnlocked) badge.rarityColor else HuhTheme.colors.textTertiary,
                    modifier = Modifier.size(24.dp)
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            Text(
                text = badge.title,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                color = if (badge.isUnlocked) HuhTheme.colors.textPrimary else HuhTheme.colors.textTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(3.dp))

            // Rarity / Progress status pill
            Surface(
                shape = RoundedCornerShape(6.dp),
                color = if (badge.isUnlocked) badge.rarityColor.copy(alpha = 0.15f) else HuhTheme.colors.surfaceVariant
            ) {
                Text(
                    text = if (badge.isUnlocked) badge.rarityLabel else "${badge.progress}/${badge.maxProgress}",
                    fontSize = 9.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (badge.isUnlocked) badge.rarityColor else HuhTheme.colors.textTertiary,
                    modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp)
                )
            }

            if (!badge.isUnlocked) {
                Spacer(modifier = Modifier.height(6.dp))
                LinearProgressIndicator(
                    progress = { (badge.progress.toFloat() / badge.maxProgress.toFloat()).coerceIn(0f, 1f) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(3.dp)
                        .clip(RoundedCornerShape(2.dp)),
                    color = badge.rarityColor,
                    trackColor = HuhTheme.colors.surfaceVariant
                )
            }
        }
    }
}

/**
 * Milestone Detail Dialog
 */
@Composable
fun MilestoneDetailDialog(
    badge: UserMilestoneBadge,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .background(badge.rarityColor.copy(alpha = 0.2f), CircleShape)
                        .border(1.5.dp, badge.rarityColor, CircleShape),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = badge.icon,
                        contentDescription = null,
                        tint = badge.rarityColor,
                        modifier = Modifier.size(22.dp)
                    )
                }
                Column {
                    Text(
                        text = badge.title,
                        fontWeight = FontWeight.Bold,
                        fontSize = 17.sp,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = stringResource(R.string.up_badge_meta, badge.category, badge.rarityLabel),
                        fontSize = 11.sp,
                        color = badge.rarityColor
                    )
                }
            }
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text(
                    text = badge.subtitle,
                    fontSize = 13.sp,
                    color = HuhTheme.colors.textSecondary
                )

                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.5f),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = stringResource(R.string.up_badge_status),
                                fontSize = 12.sp,
                                color = HuhTheme.colors.textTertiary
                            )
                            Text(
                                text = if (badge.isUnlocked) stringResource(R.string.up_badge_complete) else stringResource(R.string.up_badge_in_progress),
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                color = if (badge.isUnlocked) HuhTheme.colors.success else HuhTheme.colors.gold
                            )
                        }

                        if (badge.isUnlocked && badge.unlockedDate != null) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = stringResource(R.string.up_badge_earned_on),
                                    fontSize = 12.sp,
                                    color = HuhTheme.colors.textTertiary
                                )
                                Text(
                                    text = badge.unlockedDate,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = HuhTheme.colors.textPrimary
                                )
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = stringResource(R.string.up_badge_reward),
                                fontSize = 12.sp,
                                color = HuhTheme.colors.textTertiary
                            )
                            Text(
                                text = stringResource(R.string.up_badge_reward_value, badge.rewardPoints),
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.gold
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = onDismiss,
                colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.primary)
            ) {
                Text(stringResource(R.string.up_ok), color = Color.White)
            }
        },
        containerColor = HuhTheme.colors.surfaceElevated
    )
}

/**
 * Mini 'Recent Activity' Feed within UserProfileScreen
 */
@Composable
fun RecentActivityFeedCard(
    transactions: List<PointTransaction> = emptyList(),
    onAddHighlightClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val dateFormatter = remember { SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault()) }
    val activities = remember(transactions) {
        transactions.take(5).map { tx ->
            val (tag, icon, color) = when (tx.type) {
                "PURCHASE" -> Triple("#شحن_نقاط", Icons.Default.AccountBalanceWallet, Color(0xFF10B981))
                "GIFT_SENT" -> Triple("#هدية_مرسلة", Icons.Default.CardGiftcard, Color(0xFFFF2A85))
                "AGENT_COMMISSION", "GIFT_RECEIVE" -> Triple("#أرباح_ووكالات", Icons.Default.WorkspacePremium, Color(0xFFFBBF24))
                "DAILY_FREE" -> Triple("#مكافأة_يومية", Icons.Default.Star, Color(0xFF38BDF8))
                "MATCH_SPEND", "CALL_SPEND" -> Triple("#مطابقة_ومكالمات", Icons.Default.Public, Color(0xFFA855F7))
                else -> Triple("#سجل_العمليات", Icons.Default.MonetizationOn, Color(0xFF10B981))
            }
            RecentActivityItem(
                id = "tx_${tx.id}",
                title = tx.description,
                subtitle = context.getString(R.string.up_tx_amount_line, tx.amount),
                timestamp = dateFormatter.format(Date(tx.timestamp)),
                viewsCount = 0,
                likesCount = 0,
                pointsEarned = if (tx.amount > 0) tx.amount else null,
                tag = tag,
                isHighlight = tx.type == "AGENT_COMMISSION" || tx.type == "GIFT_RECEIVE",
                icon = icon,
                accentColor = color
            )
        }
    }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("recent_activity_feed_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.35f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .background(HuhTheme.colors.primary.copy(alpha = 0.18f), CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.History,
                            contentDescription = null,
                            tint = HuhTheme.colors.primary,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = stringResource(R.string.up_recent_activity),
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = stringResource(R.string.up_recent_activity_desc),
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }
                }

                // Add Highlight Button
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = HuhTheme.colors.primary.copy(alpha = 0.15f),
                    border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.4f)),
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { onAddHighlightClick() }
                        .testTag("btn_add_highlight")
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Add,
                            contentDescription = null,
                            tint = HuhTheme.colors.primary,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = stringResource(R.string.up_add),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.primary
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Vertical list of real activity items
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("recent_activity_vertical_list"),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (activities.isEmpty()) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.4f),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = stringResource(R.string.up_no_activity),
                            fontSize = 12.sp,
                            color = HuhTheme.colors.textSecondary,
                            modifier = Modifier.padding(14.dp)
                        )
                    }
                } else {
                    activities.forEach { activity ->
                        RecentActivityRowItem(
                            activity = activity,
                            onLikeClick = {
                                Toast.makeText(context, context.getString(R.string.up_activity_logged), Toast.LENGTH_SHORT).show()
                            }
                        )
                    }
                }
            }
        }
    }
}

/**
 * Single Row Item in Recent Activity Feed
 */
@Composable
fun RecentActivityRowItem(
    activity: RecentActivityItem,
    onLikeClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    var liked by remember { mutableStateOf(false) }
    var likesCount by remember { mutableIntStateOf(activity.likesCount) }

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.45f),
        border = BorderStroke(1.dp, HuhTheme.colors.outline.copy(alpha = 0.25f)),
        modifier = modifier
            .fillMaxWidth()
            .testTag("activity_item_${activity.id}")
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(32.dp)
                            .background(activity.accentColor.copy(alpha = 0.18f), CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = activity.icon,
                            contentDescription = null,
                            tint = activity.accentColor,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                    Text(
                        text = activity.tag,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = activity.accentColor
                    )
                }

                Text(
                    text = activity.timestamp,
                    fontSize = 11.sp,
                    color = HuhTheme.colors.textTertiary
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            Text(
                text = activity.title,
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = HuhTheme.colors.textPrimary
            )

            Spacer(modifier = Modifier.height(3.dp))

            Text(
                text = activity.subtitle,
                fontSize = 11.sp,
                color = HuhTheme.colors.textSecondary,
                lineHeight = 16.sp
            )

            Spacer(modifier = Modifier.height(10.dp))

            // Footer statistics & like button
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Visibility,
                            contentDescription = null,
                            tint = HuhTheme.colors.textTertiary,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = "${activity.viewsCount}",
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }

                    if (activity.pointsEarned != null) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.MonetizationOn,
                                contentDescription = null,
                                tint = HuhTheme.colors.gold,
                                modifier = Modifier.size(14.dp)
                            )
                            Text(
                                text = "+${activity.pointsEarned}",
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.gold
                            )
                        }
                    }
                }

                // Like interactive button
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = if (liked) Color(0xFFFF2A85).copy(alpha = 0.15f) else Color.Transparent,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable {
                            liked = !liked
                            likesCount += if (liked) 1 else -1
                            if (liked) onLikeClick()
                        }
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(
                            imageVector = if (liked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                            contentDescription = stringResource(R.string.up_like),
                            tint = if (liked) Color(0xFFFF2A85) else HuhTheme.colors.textTertiary,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = "$likesCount",
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = if (liked) Color(0xFFFF2A85) else HuhTheme.colors.textTertiary
                        )
                    }
                }
            }
        }
    }
}

/**
 * Create New Highlight / Post Dialog
 */
@Composable
fun CreateNewHighlightDialog(
    onDismiss: () -> Unit,
    onSave: (title: String, description: String, tag: String) -> Unit
) {
    var title by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var selectedTag by remember { mutableStateOf("#بث_مباشر") }

    val tags = listOf("#بث_مباشر", "#تواصل_عالمي", "#هايلايت", "#إنجاز_الوكالة", "#هدايا_VIP")

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Add,
                    contentDescription = null,
                    tint = HuhTheme.colors.primary,
                    modifier = Modifier.size(22.dp)
                )
                Text(
                    text = stringResource(R.string.up_new_highlight),
                    fontWeight = FontWeight.Bold,
                    fontSize = 17.sp,
                    color = HuhTheme.colors.textPrimary
                )
            }
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    label = { Text(stringResource(R.string.up_highlight_title_label)) },
                    placeholder = { Text(stringResource(R.string.up_highlight_title_hint)) },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp)
                )

                OutlinedTextField(
                    value = description,
                    onValueChange = { description = it },
                    label = { Text(stringResource(R.string.up_details_label)) },
                    placeholder = { Text(stringResource(R.string.up_details_hint)) },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 2,
                    shape = RoundedCornerShape(12.dp)
                )

                Text(
                    text = stringResource(R.string.up_tag_label),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    color = HuhTheme.colors.textSecondary
                )

                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    items(tags) { tag ->
                        val isSelected = tag == selectedTag
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = if (isSelected) HuhTheme.colors.primary.copy(alpha = 0.18f) else HuhTheme.colors.surfaceVariant,
                            border = BorderStroke(
                                1.dp,
                                if (isSelected) HuhTheme.colors.primary else HuhTheme.colors.outline.copy(alpha = 0.3f)
                            ),
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { selectedTag = tag }
                        ) {
                            Text(
                                text = tag,
                                fontSize = 11.sp,
                                fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                color = if (isSelected) HuhTheme.colors.primary else HuhTheme.colors.textSecondary,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    if (title.isNotBlank()) {
                        onSave(title, description, selectedTag)
                    }
                },
                enabled = title.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.primary)
            ) {
                Text(stringResource(R.string.up_publish), color = Color.White)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.up_cancel), color = HuhTheme.colors.textSecondary)
            }
        },
        containerColor = HuhTheme.colors.surfaceElevated
    )
}

/**
 * QR Code Profile Sharing Dialog
 */
@Composable
fun UserProfileQrCodeDialog(
    userProfile: UserProfile,
    onDismiss: () -> Unit,
    onShareSheet: () -> Unit
) {
    val profileUrl = "https://ayer.app/u/${userProfile.id}"

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.QrCode2,
                        contentDescription = null,
                        tint = HuhTheme.colors.primary,
                        modifier = Modifier.size(24.dp)
                    )
                    Text(
                        text = stringResource(R.string.up_qr_title),
                        fontWeight = FontWeight.Bold,
                        fontSize = 17.sp,
                        color = HuhTheme.colors.textPrimary
                    )
                }
                IconButton(onClick = onDismiss) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = stringResource(R.string.up_close),
                        tint = HuhTheme.colors.textSecondary
                    )
                }
            }
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Text(
                    text = stringResource(R.string.up_qr_scan_hint, userProfile.name),
                    fontSize = 12.sp,
                    color = HuhTheme.colors.textSecondary,
                    textAlign = TextAlign.Center
                )

                // White Card for crisp QR contrast in both light and dark modes
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = Color.White,
                    shadowElevation = 6.dp,
                    border = BorderStroke(2.dp, HuhTheme.colors.primary.copy(alpha = 0.35f)),
                    modifier = Modifier
                        .size(220.dp)
                        .testTag("user_qr_code_card")
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(14.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        QrCodeCanvas(
                            content = profileUrl,
                            modifier = Modifier.fillMaxSize(),
                            darkColor = Color(0xFF1E1E2E),
                            lightColor = Color.White
                        )
                    }
                }

                // Profile URL pill
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = HuhTheme.colors.surfaceVariant,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = profileUrl,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HuhTheme.colors.primary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Icon(
                            imageVector = Icons.Default.ContentCopy,
                            contentDescription = null,
                            tint = HuhTheme.colors.primary,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    onDismiss()
                    onShareSheet()
                },
                colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.primary),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.testTag("btn_share_sheet_from_qr")
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Share,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(16.dp)
                    )
                    Text(stringResource(R.string.up_share_link), color = Color.White)
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.up_close), color = HuhTheme.colors.textSecondary)
            }
        },
        containerColor = HuhTheme.colors.surfaceElevated
    )
}

/**
 * Genuine ISO-18004 Scannable QR Code Canvas Drawing Composable backed by ZXing.
 */
@Composable
fun QrCodeCanvas(
    content: String,
    modifier: Modifier = Modifier,
    darkColor: Color = Color.Black,
    lightColor: Color = Color.White
) {
    val matrix = remember(content) { QrMatrixGenerator.encode(content) }
    Canvas(modifier = modifier) {
        val sizePx = size.minDimension
        val moduleSize = sizePx / matrix.size.coerceAtLeast(1)

        drawRect(color = lightColor, size = Size(sizePx, sizePx))

        for (r in 0 until matrix.size) {
            for (c in 0 until matrix.size) {
                if (matrix.get(r, c)) {
                    drawRect(
                        color = darkColor,
                        topLeft = Offset(c * moduleSize, r * moduleSize),
                        size = Size(moduleSize + 0.5f, moduleSize + 0.5f)
                    )
                }
            }
        }
    }
}
