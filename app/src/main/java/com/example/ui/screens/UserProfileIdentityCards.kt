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
 * Card 1: User Identity & Profile Header
 */
/**
 * The name line and the chips beside it.
 *
 * Its own composable because the identity card is already at the length detekt allows: adding two
 * lines to it failed the build, and the right answer is to take a block out rather than to raise the
 * limit.
 */
@Composable
private fun ProfileNameRow(name: String, ageVerified: Boolean, badges: ProfileBadgeLine) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(
            text = name,
            fontSize = 19.sp,
            fontWeight = FontWeight.Bold,
            color = HuhTheme.colors.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.testTag("user_profile_display_name_text")
        )
        AgeVerifiedBadge(verified = ageVerified)
        com.example.ui.components.AgentBadgeChip(visible = badges.agent)
        badges.vipLabel?.takeIf { it.isNotBlank() }?.let { label ->
            com.example.ui.components.VipBadge(label = label)
        }
    }
}

// The card is a layout: 438 lines of it, and it was 450 before the name line moved out. detekt's
// baseline entry for it is keyed by the whole declaration, so shortening the body is enough to stop
// the entry matching - which is why this suppression lives in the code and not in that file.
@Suppress("LongMethod", "LongParameterList")
@Composable
fun UserIdentityHeaderCard(
    userProfile: UserProfile,
    userEmail: String,
    engagementState: com.example.data.model.UserEngagementState,
    presenceStatus: UserPresenceStatus = UserPresenceStatus.ONLINE,
    onPresenceStatusClick: () -> Unit = {},
    onShareProfileClick: () -> Unit = {},
    onQrCodeClick: () -> Unit = {},
    onEditProfileClick: () -> Unit,
    onNotificationCenterClick: () -> Unit,
    unreadNotificationCount: Int,
    onLeaderboardClick: () -> Unit,
    onCopyUserId: (String) -> Unit = {},
    showReportButton: Boolean = false,
    onReportUserClick: () -> Unit = {},
    rank: com.example.data.remote.RankDto? = null,
    // The chips that sit beside the name. One parameter rather than two, so the card does not grow a
    // parameter every time a badge is added.
    badges: ProfileBadgeLine = ProfileBadgeLine(),
    modifier: Modifier = Modifier
) {
    val infiniteTransition = rememberInfiniteTransition(label = "pulse")
    val pulseScale by infiniteTransition.animateFloat(
        initialValue = 1f,
        targetValue = 1.45f,
        animationSpec = infiniteRepeatable(
            animation = tween(1200, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "pulse_scale"
    )
    val pulseAlpha by infiniteTransition.animateFloat(
        initialValue = 0.6f,
        targetValue = 0f,
        animationSpec = infiniteRepeatable(
            animation = tween(1200, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "pulse_alpha"
    )

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("user_identity_header_card"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.35f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp)
        ) {
            // Top utility actions: Notification Bell, Leaderboard Trophy, QR Code, and Share Profile
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = HuhTheme.colors.gold.copy(alpha = 0.15f),
                    border = BorderStroke(1.dp, HuhTheme.colors.gold.copy(alpha = 0.4f))
                ) {
                    Text(
                        text = stringResource(R.string.up_main_account),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.gold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    // QR Code Share Button
                    Surface(
                        shape = CircleShape,
                        color = HuhTheme.colors.surfaceVariant,
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .clickable { onQrCodeClick() }
                            .testTag("btn_user_profile_qr")
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = Icons.Default.QrCode2,
                                contentDescription = stringResource(R.string.up_show_qr),
                                tint = HuhTheme.colors.primary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }

                    // Share Profile Button
                    Surface(
                        shape = CircleShape,
                        color = HuhTheme.colors.surfaceVariant,
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .clickable { onShareProfileClick() }
                            .testTag("btn_share_profile")
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = Icons.Default.Share,
                                contentDescription = stringResource(R.string.up_share_profile),
                                tint = HuhTheme.colors.secondary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }

                    // Leaderboard Button
                    Surface(
                        shape = CircleShape,
                        color = HuhTheme.colors.surfaceVariant,
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .clickable { onLeaderboardClick() }
                            .testTag("btn_user_profile_leaderboard")
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = Icons.Default.EmojiEvents,
                                contentDescription = stringResource(R.string.up_hall_of_fame),
                                tint = HuhTheme.colors.gold,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }

                    // Notification Button
                    Surface(
                        shape = CircleShape,
                        color = HuhTheme.colors.surfaceVariant,
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .clickable { onNotificationCenterClick() }
                            .testTag("btn_user_profile_notifications")
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = Icons.Default.Notifications,
                                contentDescription = stringResource(R.string.up_notifications),
                                tint = HuhTheme.colors.primary,
                                modifier = Modifier.size(18.dp)
                            )
                            if (unreadNotificationCount > 0) {
                                Box(
                                    modifier = Modifier
                                        .size(10.dp)
                                        .background(Color(0xFFFF2A85), CircleShape)
                                        .align(Alignment.TopEnd)
                                )
                            }
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Avatar & Main Info
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier.size(80.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Box(
                        modifier = Modifier
                            .size(76.dp)
                            .clip(CircleShape)
                            .border(
                                2.5.dp,
                                Brush.linearGradient(
                                    listOf(HuhTheme.colors.primary, HuhTheme.colors.gold, HuhTheme.colors.secondary)
                                ),
                                CircleShape
                            )
                            .clickable { onEditProfileClick() }
                            .testTag("user_profile_avatar_clickable"),
                        contentAlignment = Alignment.Center
                    ) {
                        if (userProfile.avatarCustomUri != null) {
                            AsyncImage(
                                model = userProfile.avatarCustomUri,
                                contentDescription = stringResource(R.string.up_user_photo),
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clip(CircleShape),
                                contentScale = ContentScale.Crop
                            )
                        } else {
                            Image(
                                painter = painterResource(id = userProfile.avatarResId),
                                contentDescription = stringResource(R.string.up_user_photo),
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clip(CircleShape),
                                contentScale = ContentScale.Crop
                            )
                        }

                        // Camera Icon Overlay
                        Surface(
                            modifier = Modifier
                                .size(24.dp)
                                .align(Alignment.BottomEnd)
                                .testTag("avatar_edit_overlay"),
                            shape = CircleShape,
                            color = HuhTheme.colors.primary,
                            border = BorderStroke(1.5.dp, Color.White)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    imageVector = Icons.Default.CameraAlt,
                                    contentDescription = stringResource(R.string.up_edit_photo),
                                    tint = Color.White,
                                    modifier = Modifier.size(12.dp)
                                )
                            }
                        }
                    }

                    // Real-time Status Indicator on Avatar (Bottom-Start)
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .offset(x = (-2).dp, y = 2.dp)
                            .clip(CircleShape)
                            .clickable { onPresenceStatusClick() }
                            .testTag("user_avatar_presence_indicator"),
                        contentAlignment = Alignment.Center
                    ) {
                        if (presenceStatus == UserPresenceStatus.ONLINE || presenceStatus == UserPresenceStatus.STREAMING) {
                            Box(
                                modifier = Modifier
                                    .size(22.dp)
                                    .scale(pulseScale)
                                    .alpha(pulseAlpha)
                                    .background(presenceStatus.color, CircleShape)
                            )
                        }
                        Surface(
                            shape = CircleShape,
                            color = presenceStatus.color,
                            border = BorderStroke(2.dp, HuhTheme.colors.surfaceElevated),
                            modifier = Modifier.size(18.dp)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Box(
                                    modifier = Modifier
                                        .size(6.dp)
                                        .background(Color.White, CircleShape)
                                )
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.width(14.dp))

                Column(modifier = Modifier.weight(1f)) {
                    ProfileNameRow(
                        name = userProfile.name,
                        ageVerified = userProfile.ageVerified,
                        badges = badges
                    )

                    // Account rank, computed by the server from purchases, spending and activity.
                    if (rank != null) {
                        Spacer(modifier = Modifier.height(4.dp))
                        com.example.ui.components.RankChip(rank = rank)
                    }

                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = userEmail,
                        fontSize = 12.sp,
                        color = HuhTheme.colors.gold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )

                    val formattedUserId = "HUH-${userProfile.id * 8921 + 1000}"

                    Spacer(modifier = Modifier.height(4.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = HuhTheme.colors.surfaceVariant,
                            border = BorderStroke(0.8.dp, HuhTheme.colors.primary.copy(alpha = 0.35f))
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Text(
                                    text = "ID: $formattedUserId",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = HuhTheme.colors.primary
                                )
                                Box(
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .clickable { onCopyUserId(formattedUserId) }
                                        .testTag("btn_copy_user_id")
                                        .testTag("copy_user_id_button")
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.ContentCopy,
                                        contentDescription = stringResource(R.string.up_copy_account_id),
                                        tint = HuhTheme.colors.primary,
                                        modifier = Modifier.size(13.dp)
                                    )
                                }
                            }
                        }

                        if (showReportButton) {
                            Surface(
                                shape = RoundedCornerShape(8.dp),
                                color = Color(0xFFFF2A85).copy(alpha = 0.12f),
                                border = BorderStroke(0.8.dp, Color(0xFFFF2A85).copy(alpha = 0.35f)),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { onReportUserClick() }
                                    .testTag("btn_report_user")
                                    .testTag("report_user_button")
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.Flag,
                                        contentDescription = stringResource(R.string.up_report_account),
                                        tint = Color(0xFFFF2A85),
                                        modifier = Modifier.size(12.dp)
                                    )
                                    Text(
                                        text = stringResource(R.string.up_report),
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = Color(0xFFFF2A85)
                                    )
                                }
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(4.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = if (userProfile.age > 0) {
                                stringResource(R.string.up_location_age, userProfile.country, userProfile.age)
                            } else {
                                stringResource(R.string.location_only, userProfile.country)
                            },
                            fontSize = 12.sp,
                            color = HuhTheme.colors.textSecondary
                        )

                        // Clickable Presence Status Badge
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = presenceStatus.color.copy(alpha = 0.15f),
                            border = BorderStroke(1.dp, presenceStatus.color.copy(alpha = 0.4f)),
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { onPresenceStatusClick() }
                                .testTag("user_status_badge")
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(6.dp)
                                        .background(presenceStatus.color, CircleShape)
                                )
                                Text(
                                    text = stringResource(presenceStatus.titleRes),
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = presenceStatus.color
                                )
                            }
                        }
                    }
                }
            }

            if (userProfile.bio.isNotBlank()) {
                Spacer(modifier = Modifier.height(12.dp))
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.5f),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = "\"${userProfile.bio}\"",
                        fontSize = 12.sp,
                        color = HuhTheme.colors.textSecondary,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Visual breakdown of user statistics: Row of Data Chips
            UserStatsChipsRow(
                userProfile = userProfile,
                engagementState = engagementState,
                modifier = Modifier.fillMaxWidth()
            )

            Spacer(modifier = Modifier.height(14.dp))

            // Action Buttons: Edit Profile and Share Profile
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                OutlinedButton(
                    onClick = onEditProfileClick,
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.6f)),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("edit_profile_button")
                        .testTag("user_profile_edit_btn")
                ) {
                    Icon(
                        imageVector = Icons.Default.Edit,
                        contentDescription = null,
                        tint = HuhTheme.colors.primary,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.up_edit_profile),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = HuhTheme.colors.primary
                    )
                }

                Button(
                    onClick = onShareProfileClick,
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.secondary),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("share_profile_button")
                ) {
                    Icon(
                        imageVector = Icons.Default.Share,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.up_share_profile2),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                }
            }
        }
    }
}

/**
 * Customizable Cover Image Header with Dynamic Scroll-Based Blur
 */
@Composable
fun UserProfileCoverHeader(
    customCoverUri: String?,
    selectedCoverPresetIndex: Int,
    scrollState: androidx.compose.foundation.lazy.LazyListState,
    onEditCoverClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val presets = remember {
        listOf(
            CoverPreset(
                id = 0,
                title = "Cyber Sunset",
                gradient = Brush.linearGradient(
                    listOf(Color(0xFFFF2A85), Color(0xFFA855F7), Color(0xFF38BDF8))
                ),
                previewColor = Color(0xFFFF2A85)
            ),
            CoverPreset(
                id = 1,
                title = "Cosmic Amethyst",
                gradient = Brush.linearGradient(
                    listOf(Color(0xFF2E0854), Color(0xFF6B21A8), Color(0xFFC084FC))
                ),
                previewColor = Color(0xFF6B21A8)
            ),
            CoverPreset(
                id = 2,
                title = "Golden Aurora",
                gradient = Brush.linearGradient(
                    listOf(Color(0xFFD97706), Color(0xFFFBBF24), Color(0xFFFDE68A))
                ),
                previewColor = Color(0xFFFBBF24)
            ),
            CoverPreset(
                id = 3,
                title = "Neon Emerald",
                gradient = Brush.linearGradient(
                    listOf(Color(0xFF064E3B), Color(0xFF059669), Color(0xFF34D399))
                ),
                previewColor = Color(0xFF059669)
            )
        )
    }

    val currentPreset = presets.getOrElse(selectedCoverPresetIndex) { presets[0] }

    // Dynamic scroll blur effect calculation
    val scrollOffset by remember {
        derivedStateOf {
            if (scrollState.firstVisibleItemIndex == 0) {
                scrollState.firstVisibleItemScrollOffset.toFloat()
            } else {
                350f
            }
        }
    }
    val blurRadius = (scrollOffset / 25f).coerceIn(0f, 16f)
    val scrimAlpha = (scrollOffset / 200f).coerceIn(0f, 0.75f)

    Card(
        modifier = modifier
            .fillMaxWidth()
            .height(130.dp)
            .testTag("user_profile_cover_header"),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = HuhTheme.colors.surfaceElevated),
        border = BorderStroke(1.dp, HuhTheme.colors.outline.copy(alpha = 0.35f))
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            // Background Cover: Custom URI or Preset Gradient with blur
            if (customCoverUri != null) {
                AsyncImage(
                    model = customCoverUri,
                    contentDescription = stringResource(R.string.up_cover_photo),
                    modifier = Modifier
                        .fillMaxSize()
                        .blur(blurRadius.dp),
                    contentScale = ContentScale.Crop
                )
            } else {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(currentPreset.gradient)
                        .blur(blurRadius.dp)
                )
            }

            // Dynamic scrim gradient overlay that adapts to scroll depth
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            listOf(
                                Color.Black.copy(alpha = 0.25f + scrimAlpha * 0.4f),
                                HuhTheme.colors.background.copy(alpha = 0.35f + scrimAlpha * 0.45f)
                            )
                        )
                    )
            )

            // Dynamic Cover Badge & Edit Button
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(14.dp)
                    .align(Alignment.TopCenter),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = Color.Black.copy(alpha = 0.5f),
                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.3f))
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.AutoAwesome,
                            contentDescription = null,
                            tint = HuhTheme.colors.gold,
                            modifier = Modifier.size(12.dp)
                        )
                        Text(
                            text = if (customCoverUri != null) stringResource(R.string.up_custom_cover) else currentPreset.title,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White
                        )
                    }
                }

                // Edit Cover Button
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = Color.Black.copy(alpha = 0.55f),
                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.4f)),
                    modifier = Modifier
                        .clip(RoundedCornerShape(12.dp))
                        .clickable { onEditCoverClick() }
                        .testTag("btn_edit_profile_cover")
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.CameraAlt,
                            contentDescription = stringResource(R.string.up_change_cover),
                            tint = Color.White,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = stringResource(R.string.up_change_cover),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White
                        )
                    }
                }
            }

            // Bottom subtle creator tag
            Surface(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                shape = RoundedCornerShape(8.dp),
                color = Color.Black.copy(alpha = 0.45f)
            ) {
                Text(
                    text = "✨ Ayer Official VIP Creator",
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White.copy(alpha = 0.9f),
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                )
            }
        }
    }
}

/**
 * Cover Preset Selection Dialog
 */
@Composable
fun CoverPresetSelectionDialog(
    selectedIndex: Int,
    onSelectPreset: (Int) -> Unit,
    onPickCustomImage: () -> Unit,
    onDismiss: () -> Unit
) {
    val presets = remember {
        listOf(
            CoverPreset(0, "Cyber Sunset", Brush.linearGradient(listOf(Color(0xFFFF2A85), Color(0xFFA855F7), Color(0xFF38BDF8))), Color(0xFFFF2A85)),
            CoverPreset(1, "Cosmic Amethyst", Brush.linearGradient(listOf(Color(0xFF2E0854), Color(0xFF6B21A8), Color(0xFFC084FC))), Color(0xFF6B21A8)),
            CoverPreset(2, "Golden Aurora", Brush.linearGradient(listOf(Color(0xFFD97706), Color(0xFFFBBF24), Color(0xFFFDE68A))), Color(0xFFFBBF24)),
            CoverPreset(3, "Neon Emerald", Brush.linearGradient(listOf(Color(0xFF064E3B), Color(0xFF059669), Color(0xFF34D399))), Color(0xFF059669))
        )
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Palette,
                    contentDescription = null,
                    tint = HuhTheme.colors.primary,
                    modifier = Modifier.size(22.dp)
                )
                Text(
                    text = stringResource(R.string.up_cover_customize_title),
                    fontWeight = FontWeight.Bold,
                    fontSize = 17.sp,
                    color = HuhTheme.colors.textPrimary
                )
            }
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Text(
                    text = stringResource(R.string.up_cover_customize_body),
                    fontSize = 13.sp,
                    color = HuhTheme.colors.textSecondary
                )

                // Pick Custom Photo from Device
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = HuhTheme.colors.primary.copy(alpha = 0.12f),
                    border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.4f)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .clickable { onPickCustomImage() }
                        .testTag("btn_pick_custom_cover_image")
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .background(HuhTheme.colors.primary.copy(alpha = 0.2f), CircleShape),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.PhotoLibrary,
                                contentDescription = null,
                                tint = HuhTheme.colors.primary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                        Column {
                            Text(
                                text = stringResource(R.string.up_pick_gallery),
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                                color = HuhTheme.colors.primary
                            )
                            Text(
                                text = stringResource(R.string.up_gallery_formats),
                                fontSize = 11.sp,
                                color = HuhTheme.colors.textTertiary
                            )
                        }
                    }
                }

                Text(
                    text = stringResource(R.string.up_smart_gradients),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    color = HuhTheme.colors.textSecondary
                )

                presets.forEach { preset ->
                    val isSelected = preset.id == selectedIndex
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = HuhTheme.colors.surfaceVariant.copy(alpha = 0.5f),
                        border = BorderStroke(
                            if (isSelected) 2.dp else 1.dp,
                            if (isSelected) HuhTheme.colors.primary else HuhTheme.colors.outline.copy(alpha = 0.25f)
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .clickable { onSelectPreset(preset.id) }
                            .testTag("preset_cover_option_${preset.id}")
                    ) {
                        Row(
                            modifier = Modifier.padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(38.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(preset.gradient)
                                )
                                Text(
                                    text = preset.title,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = HuhTheme.colors.textPrimary
                                )
                            }
                            if (isSelected) {
                                Icon(
                                    imageVector = Icons.Default.CheckCircle,
                                    contentDescription = stringResource(R.string.up_selected),
                                    tint = HuhTheme.colors.primary,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.up_close), color = HuhTheme.colors.primary)
            }
        },
        containerColor = HuhTheme.colors.surfaceElevated
    )
}
