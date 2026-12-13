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
import com.example.ui.text.agencyLevelTextOrNull
import com.example.ui.text.appCopy
import androidx.compose.ui.res.stringResource
import com.example.data.model.PointTransaction
import com.example.data.model.UserProfile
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
import com.example.ui.text.asString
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
 * Card 2: User Leveling System & XP Progress
 */
@Composable
fun UserLevelingSystemCard(
    userProfile: UserProfile,
    onRechargeClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val levelInfo = remember(userProfile.pointsBalance) {
        calculateUserLevel(userProfile.pointsBalance, context)
    }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("level_system_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, levelInfo.badgeColor.copy(alpha = 0.45f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp)
        ) {
            // Header: Level Badge & Title
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = levelInfo.badgeColor.copy(alpha = 0.18f),
                        border = BorderStroke(1.5.dp, levelInfo.badgeColor),
                        modifier = Modifier.testTag("user_level_badge")
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = Icons.Default.WorkspacePremium,
                                contentDescription = null,
                                tint = levelInfo.badgeColor,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = "Lv.${levelInfo.level}",
                                fontSize = 14.sp,
                                fontWeight = FontWeight.ExtraBold,
                                color = levelInfo.badgeColor
                            )
                        }
                    }

                    Spacer(modifier = Modifier.width(10.dp))

                    Column {
                        Text(
                            text = levelInfo.title,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = stringResource(R.string.up_levels_system),
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = levelInfo.badgeColor.copy(alpha = 0.12f),
                    border = BorderStroke(1.dp, levelInfo.badgeColor.copy(alpha = 0.3f))
                ) {
                    Text(
                        text = stringResource(R.string.up_progress_complete, (levelInfo.progress * 100).toInt()),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = levelInfo.badgeColor,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // XP Progress Bar
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(HuhTheme.colors.surfaceVariant.copy(alpha = 0.5f), RoundedCornerShape(14.dp))
                    .padding(14.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.up_xp_points),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = HuhTheme.colors.textSecondary
                    )
                    Text(
                        text = "${levelInfo.currentPoints} / ${levelInfo.nextLevelXpEnd} XP",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))

                LinearProgressIndicator(
                    progress = { levelInfo.progress },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(10.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .testTag("level_progress_bar"),
                    color = levelInfo.badgeColor,
                    trackColor = HuhTheme.colors.surfaceVariant
                )

                Spacer(modifier = Modifier.height(6.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = stringResource(R.string.up_current_level, levelInfo.level),
                        fontSize = 10.sp,
                        color = HuhTheme.colors.textTertiary
                    )
                    Text(
                        text = if (levelInfo.level < 6) stringResource(R.string.up_next_level, levelInfo.xpRemaining, levelInfo.level + 1) else stringResource(R.string.up_top_vip_rank),
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Medium,
                        color = levelInfo.badgeColor
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Current Level Perks List
            Text(
                text = stringResource(R.string.up_current_tier_perks),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                color = HuhTheme.colors.textPrimary
            )

            Spacer(modifier = Modifier.height(6.dp))

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                levelInfo.perks.forEach { perk ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.CheckCircle,
                            contentDescription = null,
                            tint = levelInfo.badgeColor,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = perk,
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textSecondary
                        )
                    }
                }
            }
        }
    }
}

/**
 * Card 3: Weekly Engagement & Activity Visual Chart Card (Canvas Implementation)
 */
@Composable
fun WeeklyEngagementCanvasChartCard(
    engagementState: com.example.data.model.UserEngagementState,
    userProfile: UserProfile,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    var selectedMetricTab by remember { mutableIntStateOf(0) } // 0: Stream Time, 1: Coins, 2: Matches
    var selectedDayIndex by remember { mutableStateOf<Int?>(6) } // Default to today (last index)

    val daysOfWeek = remember { listOf(context.getString(R.string.up_day_sat), context.getString(R.string.up_day_sun), context.getString(R.string.up_day_mon), context.getString(R.string.up_day_tue), context.getString(R.string.up_day_wed), context.getString(R.string.up_day_thu), context.getString(R.string.up_day_today)) }

    val dataPoints = remember(selectedMetricTab, engagementState.todayStreamMinutes, userProfile.pointsBalance) {
        when (selectedMetricTab) {
            0 -> listOf(25f, 40f, 35f, 65f, 50f, 80f, engagementState.todayStreamMinutes.toFloat().coerceAtLeast(45f))
            1 -> listOf(120f, 220f, 180f, 360f, 290f, 480f, (userProfile.pointsBalance * 0.15f + 350f))
            else -> listOf(8f, 14f, 10f, 20f, 16f, 24f, engagementState.todayMatchesCount.toFloat().coerceAtLeast(18f))
        }
    }

    val metricUnit = when (selectedMetricTab) {
        0 -> stringResource(R.string.up_minute)
        1 -> stringResource(R.string.up_point)
        else -> stringResource(R.string.up_match)
    }

    val metricColor = when (selectedMetricTab) {
        0 -> AyerCyan
        1 -> HuhTheme.colors.gold
        else -> HuhTheme.colors.primary
    }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("engagement_activity_chart"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, metricColor.copy(alpha = 0.35f))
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
                            .background(metricColor.copy(alpha = 0.18f), CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.TrendingUp,
                            contentDescription = null,
                            tint = metricColor,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = stringResource(R.string.up_weekly_activity),
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = "Activity Trends (Last 7 Days)",
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = Color(0xFF10B981).copy(alpha = 0.15f),
                    border = BorderStroke(1.dp, Color(0xFF10B981).copy(alpha = 0.4f))
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.TrendingUp,
                            contentDescription = null,
                            tint = Color(0xFF10B981),
                            modifier = Modifier.size(12.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = stringResource(R.string.up_growth_28),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color(0xFF10B981)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Metric Selector Tabs
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                listOf(
                    Triple(0, stringResource(R.string.up_stream_hours), "tab_stream_time"),
                    Triple(1, stringResource(R.string.up_points), "tab_coins"),
                    Triple(2, stringResource(R.string.up_matches), "tab_matches")
                ).forEach { (tabIndex, label, tag) ->
                    val isSelected = selectedMetricTab == tabIndex
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (isSelected) metricColor.copy(alpha = 0.2f) else HuhTheme.colors.surfaceVariant.copy(alpha = 0.4f),
                        border = BorderStroke(
                            1.dp,
                            if (isSelected) metricColor else HuhTheme.colors.surfaceVariant
                        ),
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable {
                                selectedMetricTab = tabIndex
                                selectedDayIndex = 6
                            }
                            .testTag(tag)
                    ) {
                        Text(
                            text = label,
                            fontSize = 12.sp,
                            fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
                            color = if (isSelected) metricColor else HuhTheme.colors.textSecondary,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(vertical = 8.dp)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Selected Day Metric Preview Card
            selectedDayIndex?.let { dayIdx ->
                val dayName = daysOfWeek[dayIdx]
                val value = dataPoints[dayIdx].toInt()
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.6f),
                    border = BorderStroke(1.dp, metricColor.copy(alpha = 0.25f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = stringResource(R.string.up_day_activity, dayName),
                            fontSize = 12.sp,
                            color = HuhTheme.colors.textSecondary
                        )
                        Text(
                            text = "$value $metricUnit",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.ExtraBold,
                            color = metricColor
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Canvas Chart
            val surfaceElevatedColor = HuhTheme.colors.surfaceElevated
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(160.dp)
            ) {
                Canvas(
                    modifier = Modifier
                        .fillMaxSize()
                        .testTag("weekly_chart_canvas")
                ) {
                    val width = size.width
                    val height = size.height
                    val paddingBottom = 28f
                    val chartHeight = height - paddingBottom
                    val maxVal = (dataPoints.maxOrNull() ?: 100f) * 1.25f
                    val minVal = 0f

                    val stepX = width / (dataPoints.size - 1).coerceAtLeast(1)

                    // Draw subtle grid lines
                    val gridSteps = 3
                    for (i in 0..gridSteps) {
                        val y = chartHeight * (i.toFloat() / gridSteps.toFloat())
                        drawLine(
                            color = Color.White.copy(alpha = 0.08f),
                            start = Offset(0f, y),
                            end = Offset(width, y),
                            strokeWidth = 1f
                        )
                    }

                    // Compute points
                    val points = dataPoints.mapIndexed { index, value ->
                        val x = index * stepX
                        val normalized = (value - minVal) / (maxVal - minVal).coerceAtLeast(1f)
                        val y = chartHeight - (normalized * (chartHeight - 16f))
                        Offset(x, y)
                    }

                    // Construct smooth Bézier path
                    val path = Path().apply {
                        if (points.isNotEmpty()) {
                            moveTo(points.first().x, points.first().y)
                            for (i in 0 until points.size - 1) {
                                val p0 = points[i]
                                val p1 = points[i + 1]
                                val controlPointX1 = p0.x + (p1.x - p0.x) / 2f
                                val controlPointX2 = p0.x + (p1.x - p0.x) / 2f
                                cubicTo(
                                    controlPointX1, p0.y,
                                    controlPointX2, p1.y,
                                    p1.x, p1.y
                                )
                            }
                        }
                    }

                    // Construct filled gradient path
                    val fillPath = Path().apply {
                        addPath(path)
                        lineTo(width, chartHeight)
                        lineTo(0f, chartHeight)
                        close()
                    }

                    // Draw gradient fill
                    drawPath(
                        path = fillPath,
                        brush = Brush.verticalGradient(
                            colors = listOf(
                                metricColor.copy(alpha = 0.40f),
                                metricColor.copy(alpha = 0.05f),
                                Color.Transparent
                            ),
                            startY = 0f,
                            endY = chartHeight
                        )
                    )

                    // Draw stroke path
                    drawPath(
                        path = path,
                        color = metricColor,
                        style = Stroke(width = 3.5f, cap = StrokeCap.Round)
                    )

                    // Draw vertex circles
                    points.forEachIndexed { index, point ->
                        val isSelected = selectedDayIndex == index
                        val radius = if (isSelected) 6f else 4f

                        // Outer glow
                        drawCircle(
                            color = if (isSelected) metricColor else metricColor.copy(alpha = 0.6f),
                            radius = radius * 1.6f,
                            center = point
                        )

                        // Inner dot
                        drawCircle(
                            color = if (isSelected) Color.White else surfaceElevatedColor,
                            radius = radius,
                            center = point
                        )
                    }
                }
            }

            // Day labels row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                daysOfWeek.forEachIndexed { index, day ->
                    val isSelected = selectedDayIndex == index
                    Text(
                        text = day,
                        fontSize = 10.sp,
                        fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                        color = if (isSelected) metricColor else HuhTheme.colors.textTertiary,
                        modifier = Modifier.clickable { selectedDayIndex = index }
                    )
                }
            }
        }
    }
}

/**
 * Visual breakdown of user statistics using Material 3 Data Chips
 */
@Composable
fun UserStatsChipsRow(
    userProfile: UserProfile,
    engagementState: com.example.data.model.UserEngagementState,
    modifier: Modifier = Modifier
) {
    // The one number in the app where the device locale is the right answer, so it is passed
    // explicitly rather than left implicit: this is a plain quantity shown with a unit each locale
    // translates (up_hours_short is "h" in English, "س" in Arabic, "ч" in Russian), so the digits
    // and the decimal separator have to be the reader's own. The other formats fixed in this
    // change are ASCII on purpose, because each of them is a clock readout, a USD figure or the
    // Latin k-form of a viewer count.
    val totalHoursStreamed = remember(userProfile.totalMatchesCount, engagementState.todayStreamMinutes) {
        String.format(Locale.getDefault(), "%.1f", (userProfile.totalMatchesCount * 0.8 + 18.5))
    }
    val totalFriendsCount = remember(userProfile.totalMatchesCount) {
        (userProfile.totalMatchesCount * 3 + 28).coerceAtLeast(14)
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.up_stats_summary),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                color = HuhTheme.colors.textPrimary
            )
            Text(
                text = stringResource(R.string.up_total_engagement),
                fontSize = 10.sp,
                color = HuhTheme.colors.textTertiary
            )
        }

        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(horizontal = 2.dp, vertical = 2.dp),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("user_stats_chips_row")
        ) {
            item {
                UserStatDataChip(
                    icon = Icons.Default.Videocam,
                    value = stringResource(R.string.up_hours_short, totalHoursStreamed),
                    label = stringResource(R.string.up_stream_hours),
                    tintColor = Color(0xFF8B5CF6),
                    testTag = "chip_total_hours_streamed"
                )
            }

            item {
                UserStatDataChip(
                    icon = Icons.Default.Groups,
                    value = "$totalFriendsCount",
                    label = stringResource(R.string.up_friends_partners),
                    tintColor = Color(0xFF06B6D4),
                    testTag = "chip_total_friends"
                )
            }

            item {
                UserStatDataChip(
                    icon = Icons.Default.Public,
                    value = "19 دولة",
                    label = stringResource(R.string.up_connected_countries),
                    tintColor = Color(0xFF10B981),
                    testTag = "chip_connected_countries"
                )
            }

            item {
                UserStatDataChip(
                    icon = Icons.Default.EmojiEvents,
                    value = "#42",
                    label = stringResource(R.string.up_global_rank),
                    tintColor = Color(0xFFF59E0B),
                    testTag = "chip_global_rank"
                )
            }

            item {
                UserStatDataChip(
                    icon = Icons.Default.CardGiftcard,
                    value = "${engagementState.todayGiftsSent + 36}",
                    label = stringResource(R.string.up_gifts_exchanged),
                    tintColor = Color(0xFFFF2A85),
                    testTag = "chip_total_gifts"
                )
            }

            item {
                UserStatDataChip(
                    icon = Icons.Default.Star,
                    value = stringResource(R.string.up_days_count, engagementState.dailyStreakDays),
                    label = stringResource(R.string.up_daily_streak),
                    tintColor = Color(0xFFFF7A00),
                    testTag = "chip_daily_streak"
                )
            }
        }
    }
}

/**
 * Individual Material 3 styled Data Chip for user metrics
 */
@Composable
fun UserStatDataChip(
    icon: ImageVector,
    value: String,
    label: String,
    tintColor: Color,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    testTag: String = ""
) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = tintColor.copy(alpha = 0.12f),
        border = BorderStroke(1.dp, tintColor.copy(alpha = 0.35f)),
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .then(
                if (onClick != null) Modifier.clickable { onClick() } else Modifier
            )
            .testTag(testTag.ifBlank { "stat_chip_${label.replace(" ", "_")}" })
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(28.dp)
                    .background(tintColor.copy(alpha = 0.20f), CircleShape),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = label,
                    tint = tintColor,
                    modifier = Modifier.size(15.dp)
                )
            }
            Column {
                Text(
                    text = value,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.ExtraBold,
                    color = HuhTheme.colors.textPrimary,
                    maxLines = 1
                )
                Text(
                    text = label,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Medium,
                    color = HuhTheme.colors.textSecondary,
                    maxLines = 1
                )
            }
        }
    }
}

/**
 * Card 2: Points Balance & Economy
 */
@Composable
fun UserPointsBalanceCard(
    userProfile: UserProfile,
    onRechargeClick: () -> Unit,
    onViewTransactionsClick: () -> Unit,
    onClaimDailyFreeClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("user_points_balance_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.gold.copy(alpha = 0.45f))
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
                            imageVector = Icons.Default.MonetizationOn,
                            contentDescription = null,
                            tint = HuhTheme.colors.gold,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = stringResource(R.string.up_wallet_title),
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = "HUH Coins Wallet",
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = HuhTheme.colors.surfaceVariant,
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { onViewTransactionsClick() }
                        .testTag("btn_points_history")
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.ReceiptLong,
                            contentDescription = null,
                            tint = HuhTheme.colors.primary,
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = stringResource(R.string.up_tx_history),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.primary
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            // Main Balance Highlight Box
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.6f),
                border = BorderStroke(1.dp, HuhTheme.colors.gold.copy(alpha = 0.25f)),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column {
                        Text(
                            text = stringResource(R.string.up_available_balance),
                            fontSize = 12.sp,
                            color = HuhTheme.colors.textSecondary
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = "${userProfile.pointsBalance}",
                                fontSize = 28.sp,
                                fontWeight = FontWeight.ExtraBold,
                                color = HuhTheme.colors.gold
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = stringResource(R.string.up_point_coin),
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.gold
                            )
                        }
                    }

                    Button(
                        onClick = onRechargeClick,
                        colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.gold),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.testTag("btn_recharge_points")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Add,
                            contentDescription = null,
                            tint = Color.Black,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = stringResource(R.string.up_top_up),
                            color = Color.Black,
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Lifetime Economy Breakdown 3-Column Metrics
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                StatMetricPill(
                    title = stringResource(R.string.up_total_earned),
                    value = "${userProfile.totalAccumulatedPoints.coerceAtLeast(userProfile.pointsBalance)}",
                    icon = Icons.Default.Star,
                    tint = Color(0xFF10B981),
                    modifier = Modifier.weight(1f)
                )

                StatMetricPill(
                    title = stringResource(R.string.up_total_spent),
                    value = "${userProfile.totalPointsSpent}",
                    icon = Icons.Default.MonetizationOn,
                    tint = Color(0xFFFF4D6D),
                    modifier = Modifier.weight(1f)
                )

                StatMetricPill(
                    title = stringResource(R.string.up_matches),
                    value = "${userProfile.totalMatchesCount}",
                    icon = Icons.Default.Videocam,
                    tint = AyerCyan,
                    modifier = Modifier.weight(1f)
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Claim Daily Free Reward Button
            Button(
                onClick = onClaimDailyFreeClick,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF10B981)),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("btn_claim_daily_free_coins")
            ) {
                Icon(
                    imageVector = Icons.Default.CardGiftcard,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(16.dp)
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = stringResource(R.string.up_daily_gift),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color.White
                )
            }
        }
    }
}

/**
 * Card 3: User Activity & Engagement Statistics
 */
@Composable
fun UserActivityStatisticsCard(
    userProfile: UserProfile,
    engagementState: com.example.data.model.UserEngagementState,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("user_activity_statistics_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.secondary.copy(alpha = 0.35f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp)
        ) {
            // Header
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(38.dp)
                        .background(HuhTheme.colors.secondary.copy(alpha = 0.18f), CircleShape),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.TrendingUp,
                        contentDescription = null,
                        tint = HuhTheme.colors.secondary,
                        modifier = Modifier.size(20.dp)
                    )
                }
                Spacer(modifier = Modifier.width(10.dp))
                Column {
                    Text(
                        text = stringResource(R.string.up_activity_stats),
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = "User Activity & Engagement Metrics",
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textTertiary
                    )
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            // 4 Key Activity Stats Grid
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                // Streak Days
                ActivityMetricBox(
                    title = stringResource(R.string.up_daily_streak),
                    value = stringResource(R.string.up_days_streak, engagementState.dailyStreakDays),
                    subtitle = stringResource(R.string.up_continuous_activity),
                    icon = Icons.Default.Star,
                    color = Color(0xFFF59E0B),
                    modifier = Modifier.weight(1f)
                )

                // Streaming Minutes
                ActivityMetricBox(
                    title = stringResource(R.string.up_watching_stream),
                    value = stringResource(R.string.up_minutes_timer, engagementState.todayStreamMinutes),
                    subtitle = stringResource(R.string.up_target_minutes, engagementState.targetStreamMinutes),
                    icon = Icons.Default.Videocam,
                    color = AyerCyan,
                    modifier = Modifier.weight(1f)
                )
            }

            Spacer(modifier = Modifier.height(10.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                // Today Matches
                ActivityMetricBox(
                    title = stringResource(R.string.up_matches_today),
                    value = "${engagementState.todayMatchesCount} / ${engagementState.targetMatchesCount}",
                    subtitle = stringResource(R.string.up_random_chats),
                    icon = Icons.Default.Groups,
                    color = HuhTheme.colors.primary,
                    modifier = Modifier.weight(1f)
                )

                // Gifts Sent
                ActivityMetricBox(
                    title = stringResource(R.string.up_gifts_sent),
                    value = stringResource(R.string.up_gifts_count, engagementState.todayGiftsSent),
                    subtitle = stringResource(R.string.up_support_hosts),
                    icon = Icons.Default.CardGiftcard,
                    color = Color(0xFF10B981),
                    modifier = Modifier.weight(1f)
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Daily Target Progress Bar
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(HuhTheme.colors.surfaceVariant.copy(alpha = 0.5f), RoundedCornerShape(12.dp))
                    .padding(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.up_daily_xp),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary
                    )
                    Text(
                        text = "${engagementState.todayEngagementPoints} / 200 XP",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.secondary
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))

                LinearProgressIndicator(
                    progress = { (engagementState.todayEngagementPoints / 200f).coerceIn(0f, 1f) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(8.dp)
                        .clip(RoundedCornerShape(4.dp)),
                    color = HuhTheme.colors.secondary,
                    trackColor = HuhTheme.colors.surfaceVariant
                )
            }
        }
    }
}

/**
 * Card 4: Agency Affiliation & Management
 */
@Composable
fun AgencyAffiliationCard(
    userProfile: UserProfile,
    agenciesEnabled: Boolean = false,
    payoutsEnabled: Boolean = false,
    reservedPayoutCoins: Int = 0,
    onOpenAgencyDashboard: () -> Unit,
    onPayoutClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("agency_affiliation_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.4f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp)
        ) {
            // Header with Certified Agency Badge
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .background(AyerCyan.copy(alpha = 0.18f), CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.Business,
                            contentDescription = null,
                            tint = AyerCyan,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = stringResource(R.string.up_agency_section),
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.textPrimary
                        )
                        Text(
                            text = "Official Agency Affiliation",
                            fontSize = 11.sp,
                            color = HuhTheme.colors.textTertiary
                        )
                    }
                }

                // No rank known means no chip: an empty chip is the same claim as an invented one.
                userProfile.agencyLevelTextOrNull()?.let { rank ->
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = AyerCyan.copy(alpha = 0.15f),
                        border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.4f))
                    ) {
                        Text(
                            text = rank.asString(),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = AyerCyan,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Agency Profile Box
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.6f),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(14.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text(
                                text = userProfile.agencyName,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.textPrimary
                            )
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = stringResource(R.string.up_agency_id_line, userProfile.agencyId, userProfile.agencyJoinedDate),
                                fontSize = 11.sp,
                                color = HuhTheme.colors.textSecondary
                            )
                        }

                        Icon(
                            imageVector = Icons.Default.Verified,
                            contentDescription = stringResource(R.string.up_verified_agency),
                            tint = AyerCyan,
                            modifier = Modifier.size(22.dp)
                        )
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    HorizontalDivider(color = HuhTheme.colors.surfaceVariant)
                    Spacer(modifier = Modifier.height(10.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        AgencyMiniMetric(
                            label = stringResource(R.string.up_responsible_manager),
                            value = userProfile.agencyManagerName
                        )
                        AgencyMiniMetric(
                            label = stringResource(R.string.up_active_hosts),
                            value = stringResource(R.string.up_hosts_count, userProfile.agencyActiveHostsCount)
                        )
                        AgencyMiniMetric(
                            label = stringResource(R.string.up_agent_commission),
                            value = "${userProfile.agentCommissionPercent}% 💰"
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Monthly Target Progress
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(HuhTheme.colors.surfaceVariant.copy(alpha = 0.4f), RoundedCornerShape(12.dp))
                    .padding(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.up_agency_monthly_goal),
                        fontSize = 11.sp,
                        color = HuhTheme.colors.textSecondary
                    )
                    Text(
                        text = "${userProfile.agencyMonthlyTargetProgress}%",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = AyerCyan
                    )
                }

                Spacer(modifier = Modifier.height(6.dp))

                LinearProgressIndicator(
                    progress = { (userProfile.agencyMonthlyTargetProgress / 100f).coerceIn(0f, 1f) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(7.dp)
                        .clip(RoundedCornerShape(4.dp)),
                    color = AyerCyan,
                    trackColor = HuhTheme.colors.surfaceVariant
                )
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Sub-agents / Host Earnings Summary
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = Color(0xFF10B981).copy(alpha = 0.12f),
                    border = BorderStroke(1.dp, Color(0xFF10B981).copy(alpha = 0.3f)),
                    modifier = Modifier.weight(1f)
                ) {
                    Column(modifier = Modifier.padding(10.dp)) {
                        Text(text = stringResource(R.string.up_team_earnings), fontSize = 10.sp, color = HuhTheme.colors.textSecondary)
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = stringResource(R.string.up_points_value, userProfile.subAgentsEarningsCoins),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color(0xFF10B981)
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = HuhTheme.colors.gold.copy(alpha = 0.12f),
                    border = BorderStroke(1.dp, HuhTheme.colors.gold.copy(alpha = 0.3f)),
                    modifier = Modifier.weight(1f)
                ) {
                    Column(modifier = Modifier.padding(10.dp)) {
                        Text(text = stringResource(R.string.up_personal_earnings), fontSize = 10.sp, color = HuhTheme.colors.textSecondary)
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = stringResource(R.string.up_points_value, userProfile.hostEarningsCoins),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Bold,
                            color = HuhTheme.colors.gold
                        )
                        // Only when something is actually reserved. A "reserved: 0" line would
                        // read as a state to act on, and there is nothing to act on.
                        if (reservedPayoutCoins > 0) {
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = stringResource(R.string.up_reserved_payout, reservedPayoutCoins),
                                fontSize = 10.sp,
                                color = HuhTheme.colors.textSecondary
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Actions: Open Agency Dashboard & Payout
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Button(
                    onClick = onOpenAgencyDashboard,
                    enabled = agenciesEnabled,
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = AyerCyan),
                    modifier = Modifier
                        .weight(1.2f)
                        .testTag("btn_open_agency_dashboard")
                ) {
                    Icon(
                        imageVector = Icons.Default.Business,
                        contentDescription = null,
                        tint = if (agenciesEnabled) Color.Black else HuhTheme.colors.textTertiary,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                        text = if (agenciesEnabled) stringResource(R.string.up_agency_dashboard) else stringResource(R.string.up_agencies_paused),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = if (agenciesEnabled) Color.Black else HuhTheme.colors.textTertiary
                    )
                }

                OutlinedButton(
                    onClick = onPayoutClick,
                    enabled = payoutsEnabled,
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, Color(0xFF10B981).copy(alpha = if (payoutsEnabled) 0.7f else 0.25f)),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("btn_agency_payout_action")
                ) {
                    Text(
                        text = if (payoutsEnabled) stringResource(R.string.up_earnings_withdrawals) else stringResource(R.string.up_withdrawals_paused),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = if (payoutsEnabled) Color(0xFF10B981) else HuhTheme.colors.textTertiary
                    )
                }
            }
        }
    }
}

@Composable
fun StatMetricPill(
    title: String,
    value: String,
    icon: ImageVector,
    tint: Color,
    modifier: Modifier = Modifier
) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = tint.copy(alpha = 0.1f),
        border = BorderStroke(1.dp, tint.copy(alpha = 0.25f)),
        modifier = modifier
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = tint,
                modifier = Modifier.size(16.dp)
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = value,
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = tint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = title,
                fontSize = 10.sp,
                color = HuhTheme.colors.textTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
fun ActivityMetricBox(
    title: String,
    value: String,
    subtitle: String,
    icon: ImageVector,
    color: Color,
    modifier: Modifier = Modifier
) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.6f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.3f)),
        modifier = modifier
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = title,
                    fontSize = 11.sp,
                    color = HuhTheme.colors.textSecondary
                )
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = color,
                    modifier = Modifier.size(16.dp)
                )
            }

            Spacer(modifier = Modifier.height(6.dp))

            Text(
                text = value,
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = HuhTheme.colors.textPrimary
            )

            Spacer(modifier = Modifier.height(2.dp))

            Text(
                text = subtitle,
                fontSize = 10.sp,
                color = HuhTheme.colors.textTertiary
            )
        }
    }
}

@Composable
fun AgencyMiniMetric(
    label: String,
    value: String,
    modifier: Modifier = Modifier
) {
    Column(modifier = modifier) {
        Text(
            text = label,
            fontSize = 10.sp,
            color = HuhTheme.colors.textTertiary
        )
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = value,
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold,
            color = HuhTheme.colors.textPrimary
        )
    }
}

// =========================================================================
// NEW ENHANCEMENTS: COVER HEADER, BADGES, RECENT ACTIVITY & QR SHARING
// =========================================================================
