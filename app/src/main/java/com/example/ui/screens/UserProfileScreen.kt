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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import com.example.R
import com.example.data.model.PointTransaction
import com.example.data.model.UserProfile
import com.example.data.remote.FeatureFlagsDto
import com.example.ui.AyerViewModel
import com.example.ui.components.AgeVerifiedBadge
import com.example.ui.components.BroadcastBadgeWidget
import com.example.ui.components.DailyMissionsCard
import com.example.ui.components.LanguageSelectionBottomSheet
import com.example.ui.components.MembershipBadge
import com.example.ui.components.LanguageSelectionSettingRow
import com.example.ui.components.LeaderboardComponent
import com.example.ui.components.ProfileGenderField
import com.example.ui.components.editAccountDraftFrom
import com.example.ui.components.editAccountPayload
import com.example.ui.components.ReceivedGiftsStrip
import com.example.ui.locale.AppLanguage
import com.example.ui.locale.AppStrings
import com.example.ui.refreshMyBadgeStatus
import com.example.ui.text.AppCopyKeys
import com.example.ui.text.agencyLevelTextOrNull
import com.example.ui.text.appCopy
import com.example.ui.text.asString
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.HuhTheme
import com.example.util.AccountDeletionReauth
import com.example.util.QrMatrixGenerator
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * User Milestone Badge Data Class
 */
data class UserMilestoneBadge(
    val id: String,
    val title: String,
    val subtitle: String,
    val category: String,
    val icon: ImageVector,
    val rarityColor: Color,
    val rarityLabel: String,
    val isUnlocked: Boolean,
    val progress: Int,
    val maxProgress: Int,
    val unlockedDate: String? = null,
    val rewardPoints: Int = 500
)

/**
 * Recent Activity Item Data Class
 */
data class RecentActivityItem(
    val id: String,
    val title: String,
    val subtitle: String,
    val timestamp: String,
    /**
     * H55. Null means the item has no such counter, and the row renders nothing for it. A point
     * transaction has no views and no likes on the server, and the feed used to fill both with a
     * zero - so every transaction claimed "0 views" beside an eye icon and offered a like button
     * whose count lived only in that composable.
     */
    val viewsCount: Int? = null,
    val likesCount: Int? = null,
    val pointsEarned: Int? = null,
    val tag: String,
    val isHighlight: Boolean = false,
    val icon: ImageVector = Icons.Default.LiveTv,
    val accentColor: Color = Color(0xFFFF2A85)
)

/**
 * Cover Preset Data Class
 */
data class CoverPreset(
    val id: Int,
    val title: String,
    val gradient: Brush,
    val previewColor: Color
)

/**
 * Real-time User Presence Status
 */
enum class UserPresenceStatus(
    val titleRes: Int,
    val descriptionRes: Int,
    val color: Color,
    val icon: ImageVector
) {
    ONLINE(R.string.up_status_online, R.string.up_status_online_desc, Color(0xFF10B981), Icons.Default.CheckCircle),
    STREAMING(R.string.up_status_live, R.string.up_status_live_desc, Color(0xFFFF2A85), Icons.Default.Videocam),
    BUSY(R.string.up_status_busy, R.string.up_status_busy_desc, Color(0xFFF59E0B), Icons.Default.Tune),
    OFFLINE(R.string.up_status_offline, R.string.up_status_offline_desc, Color(0xFF9CA3AF), Icons.Default.Close)
}

/**
 * Leveling system model and data
 */
data class UserLevelInfo(
    val level: Int,
    val title: String,
    val currentLevelXpStart: Int,
    val nextLevelXpEnd: Int,
    val currentPoints: Int,
    val badgeColor: Color,
    val perks: List<String>
) {
    val progress: Float
        get() {
            val range = (nextLevelXpEnd - currentLevelXpStart).coerceAtLeast(1)
            val currentInTier = (currentPoints - currentLevelXpStart).coerceAtLeast(0)
            return (currentInTier.toFloat() / range.toFloat()).coerceIn(0f, 1f)
        }

    val xpRemaining: Int
        get() = (nextLevelXpEnd - currentPoints).coerceAtLeast(0)
}

fun calculateUserLevel(pointsBalance: Int, context: Context): UserLevelInfo {
    return when {
        pointsBalance < 500 -> UserLevelInfo(
            level = 1,
            title = context.getString(R.string.up_tier_bronze1),
            currentLevelXpStart = 0,
            nextLevelXpEnd = 500,
            currentPoints = pointsBalance,
            badgeColor = Color(0xFFCD7F32),
            perks = listOf(context.getString(R.string.up_perk_public_rooms), context.getString(R.string.up_perk_basic_match), context.getString(R.string.up_perk_daily10))
        )
        pointsBalance < 1500 -> UserLevelInfo(
            level = 2,
            title = context.getString(R.string.up_tier_bronze2),
            currentLevelXpStart = 500,
            nextLevelXpEnd = 1500,
            currentPoints = pointsBalance,
            badgeColor = Color(0xFFB87333),
            perks = listOf(context.getString(R.string.up_perk_bronze_badge), context.getString(R.string.up_perk_private_gifts), context.getString(R.string.up_perk_speed12))
        )
        pointsBalance < 3500 -> UserLevelInfo(
            level = 3,
            title = context.getString(R.string.up_tier_silver),
            currentLevelXpStart = 1500,
            nextLevelXpEnd = 3500,
            currentPoints = pointsBalance,
            badgeColor = Color(0xFFC0C0C0),
            perks = listOf(context.getString(R.string.up_perk_queue_priority), context.getString(R.string.up_perk_silver_badge), context.getString(R.string.up_perk_discount5))
        )
        pointsBalance < 7000 -> UserLevelInfo(
            level = 4,
            title = context.getString(R.string.up_tier_gold),
            currentLevelXpStart = 3500,
            nextLevelXpEnd = 7000,
            currentPoints = pointsBalance,
            badgeColor = Color(0xFFFFD700),
            perks = listOf(context.getString(R.string.up_perk_vip_rooms), context.getString(R.string.up_perk_highlight_comments), context.getString(R.string.up_perk_double_daily))
        )
        pointsBalance < 15000 -> UserLevelInfo(
            level = 5,
            title = context.getString(R.string.up_tier_platinum),
            currentLevelXpStart = 7000,
            nextLevelXpEnd = 15000,
            currentPoints = pointsBalance,
            badgeColor = Color(0xFFE5E4E2),
            perks = listOf(context.getString(R.string.up_perk_royal_frame), context.getString(R.string.up_perk_direct_support), context.getString(R.string.up_perk_discount15))
        )
        pointsBalance < 30000 -> UserLevelInfo(
            level = 6,
            title = context.getString(R.string.up_tier_diamond),
            currentLevelXpStart = 15000,
            nextLevelXpEnd = 30000,
            currentPoints = pointsBalance,
            badgeColor = Color(0xFF00E5FF),
            perks = listOf(context.getString(R.string.up_perk_diamond_crown), context.getString(R.string.up_perk_create_vip_rooms), context.getString(R.string.up_perk_hd1080))
        )
        else -> UserLevelInfo(
            level = 7,
            title = context.getString(R.string.up_tier_legend),
            currentLevelXpStart = 30000,
            nextLevelXpEnd = 50000,
            currentPoints = pointsBalance,
            badgeColor = Color(0xFFFF2A85),
            perks = listOf(context.getString(R.string.up_perk_top_rank), context.getString(R.string.up_perk_hall_of_fame), context.getString(R.string.up_perk_entry_effects))
        )
    }
}

/**
 * Animated Entrance Wrapper for Cards (Fade-in + Slide-up)
 */
@Composable
fun AnimatedEntranceCard(
    index: Int,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit
) {
    val alphaAnim = remember { Animatable(0f) }
    val offsetYAnim = remember { Animatable(36f) }

    LaunchedEffect(Unit) {
        delay((index * 55L).coerceAtMost(350L))
        coroutineScope {
            launch {
                alphaAnim.animateTo(
                    targetValue = 1f,
                    animationSpec = tween(
                        durationMillis = 380,
                        easing = FastOutSlowInEasing
                    )
                )
            }
            launch {
                offsetYAnim.animateTo(
                    targetValue = 0f,
                    animationSpec = tween(
                        durationMillis = 420,
                        easing = FastOutSlowInEasing
                    )
                )
            }
        }
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .alpha(alphaAnim.value)
            .offset(y = offsetYAnim.value.dp)
    ) {
        content()
    }
}

/**
 * UserProfileScreen Component
 * Displays user identity & stats, points economy & balance breakdown, and official agency affiliation
 * structured with a modern, high-contrast Card-based layout.
 */
@Composable
fun UserProfileScreen(
    viewModel: AyerViewModel,
    userProfile: UserProfile,
    onNavigateToStore: () -> Unit = {},
    onOpenNotificationCenter: () -> Unit = {},
    onOpenAgenciesScreen: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val isDarkThemePref by viewModel.isDarkTheme.collectAsStateWithLifecycle()
    val isDarkTheme = isDarkThemePref ?: androidx.compose.foundation.isSystemInDarkTheme()
    val appLanguage by viewModel.appLanguage.collectAsStateWithLifecycle()
    val unreadNotificationCount by viewModel.unreadNotificationCount.collectAsStateWithLifecycle()
    val myReceivedGifts by viewModel.myReceivedGifts.collectAsStateWithLifecycle()
    val myReceivedGiftCount by viewModel.myReceivedGiftCount.collectAsStateWithLifecycle()
    val featureFlags by viewModel.featureFlags.collectAsStateWithLifecycle()
    val reservedPayoutCoins by viewModel.reservedPayoutCoins.collectAsStateWithLifecycle()
    val engagementState by viewModel.engagementState.collectAsStateWithLifecycle()
    val myRank by viewModel.myRank.collectAsStateWithLifecycle()
    val subscriptionStatus by viewModel.subscriptionStatus.collectAsStateWithLifecycle()
    // The membership badge comes from the server's subscription view, never a local guess.
    val vipBadgeLabel = MembershipBadge.labelFor(subscriptionStatus, stringResource(R.string.profile_vip_badge))
    val dailyMissions by viewModel.dailyMissions.collectAsStateWithLifecycle()
    val lastLoginTimestamp by viewModel.lastLoginTimestamp.collectAsStateWithLifecycle()
    val lastLoginIpAndDevice by viewModel.lastLoginIpAndDevice.collectAsStateWithLifecycle()

    val profileVisibility by viewModel.profileVisibility.collectAsStateWithLifecycle()
    val directMessagePermission by viewModel.directMessagePermission.collectAsStateWithLifecycle()
    val showOnlineStatus by viewModel.showOnlineStatus.collectAsStateWithLifecycle()
    val hideLocationInMatch by viewModel.hideLocationInMatch.collectAsStateWithLifecycle()
    val analyticsSharingEnabled by viewModel.analyticsSharingEnabled.collectAsStateWithLifecycle()
    val transactions by viewModel.transactions.collectAsStateWithLifecycle()
    val blockedUserIds by viewModel.blockedUserIds.collectAsStateWithLifecycle()
    val uiNotice by viewModel.uiNotice.collectAsStateWithLifecycle()
    val boostedUntilMs by viewModel.boostedUntilMs.collectAsStateWithLifecycle()
    val boostPriceCoins by viewModel.boostPriceCoins.collectAsStateWithLifecycle()
    val myBadgeStatus by viewModel.myBadgeStatus.collectAsStateWithLifecycle()
    val myAgentBadge by viewModel.myAgentBadge.collectAsStateWithLifecycle()
    val agentRewards by viewModel.agentRewards.collectAsStateWithLifecycle()
    val agentFreeCoins by viewModel.freeCoinsRemaining.collectAsStateWithLifecycle()
    val agentFriends by viewModel.friendsList.collectAsStateWithLifecycle()
    var showAgentTransfer by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        viewModel.refreshMyBadgeStatus()
    }

    val snackbarHostState = remember { SnackbarHostState() }
    val clipboardManager = LocalClipboardManager.current
    val coroutineScope = rememberCoroutineScope()

    val lazyListState = rememberLazyListState()

    var showTransactionHistoryScreen by remember { mutableStateOf(false) }
    var showLeaderboardDialog by remember { mutableStateOf(false) }
    var showLanguageBottomSheet by remember { mutableStateOf(false) }
    var showEditAccountDialog by remember { mutableStateOf(false) }
    var showPresenceDialog by remember { mutableStateOf(false) }
    var showQrCodeDialog by remember { mutableStateOf(false) }
    // The server's own link for this profile. Null means the profile offers no QR code and no share
    // link at all: the client used to build https://ayer.app/u/<id> itself, a domain this product
    // does not run, so every shared link was dead (H57).
    val profileShareUrl by viewModel.profileShareUrl.collectAsStateWithLifecycle()
    var showCoverPickerBottomSheet by remember { mutableStateOf(false) }
    var showReportUserBottomSheet by remember { mutableStateOf(false) }

    LaunchedEffect(uiNotice) {
        uiNotice?.let { notice ->
            snackbarHostState.showSnackbar(notice)
            viewModel.clearUiNotice()
        }
    }
    var selectedCoverPresetIndex by remember { mutableIntStateOf(0) }
    var customCoverUri by remember { mutableStateOf<String?>(null) }
    var selectedMilestoneDetail by remember { mutableStateOf<UserMilestoneBadge?>(null) }
    var showNewHighlightDialog by remember { mutableStateOf(false) }
    var userPresenceStatus by remember { mutableStateOf(UserPresenceStatus.ONLINE) }

    // One draft rather than five separate fields, so the values the dialog opens with and the
    // values it saves come from the same place. Keyed on the dialog being open, so it is built
    // when the dialog opens and a sync cannot wipe what the person has typed while it is. Keying
    // it on the five stored fields looked safer and was worse: a sync that moved any one of them
    // rebuilt the whole draft, so a change to the bio threw away a half-typed name, where the old
    // per-field keys reset only the field that moved.
    var editDraft by remember(showEditAccountDialog) { mutableStateOf(editAccountDraftFrom(userProfile)) }
    var selectedAvatarResId by remember(userProfile.avatarResId) { mutableStateOf(userProfile.avatarResId) }
    var selectedCustomUri by remember(userProfile.avatarCustomUri) { mutableStateOf(userProfile.avatarCustomUri) }

    val photoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) {
            selectedCustomUri = uri.toString()
        }
    }

    val coverPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) {
            customCoverUri = uri.toString()
            showCoverPickerBottomSheet = false
            Toast.makeText(context, context.getString(R.string.up_cover_updated), Toast.LENGTH_SHORT).show()
        }
    }

    val presetAvatars = remember {
        listOf(
            Pair(R.drawable.img_user_avatar, context.getString(R.string.up_default)),
            Pair(R.drawable.ic_ayer_logo, context.getString(R.string.up_ayer_logo))
        )
    }

    // The rank line follows the device language like the in-app badges. A profile with no
    // agency level gets the variant without the line rather than a line with nothing in it.
    val agencyLevelLabel = userProfile.agencyLevelTextOrNull()?.asString()

    // Share Profile function opening native Android share sheet
    val onShareProfile: () -> Unit = share@{
        val levelInfo = calculateUserLevel(userProfile.pointsBalance, context)
        val inviteCode = "HUH-${userProfile.id * 8921 + 1000}"
        val profileLink = profileShareUrl
        if (profileLink.isNullOrBlank()) {
            // No server link: say so rather than hand out an address nothing serves.
            Toast.makeText(
                context,
                context.getString(R.string.profile_link_unavailable),
                Toast.LENGTH_SHORT
            ).show()
            return@share
        }
        val shareText = if (agencyLevelLabel != null) {
            context.getString(
                R.string.profile_share_text,
                userProfile.name,
                levelInfo.level,
                levelInfo.title,
                agencyLevelLabel,
                userProfile.country,
                userProfile.pointsBalance,
                engagementState.dailyStreakDays,
                inviteCode,
                profileLink
            )
        } else {
            context.getString(
                R.string.profile_share_text_no_rank,
                userProfile.name,
                levelInfo.level,
                levelInfo.title,
                userProfile.country,
                userProfile.pointsBalance,
                engagementState.dailyStreakDays,
                inviteCode,
                profileLink
            )
        }

        val sendIntent = Intent().apply {
            action = Intent.ACTION_SEND
            putExtra(Intent.EXTRA_TEXT, shareText)
            type = "text/plain"
        }
        val shareChooser = Intent.createChooser(sendIntent, context.getString(R.string.up_share_profile_of, userProfile.name))
        context.startActivity(shareChooser)
    }

    if (showTransactionHistoryScreen) {
        TransactionHistoryScreen(
            viewModel = viewModel,
            onBack = { showTransactionHistoryScreen = false }
        )
        return
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(HuhTheme.colors.background)
    ) {
        LazyColumn(
            state = lazyListState,
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            contentPadding = PaddingValues(bottom = 90.dp)
        ) {
            // ==========================================
            // 0. Customizable Cover Header with Dynamic Scroll Blur
            // ==========================================
            item {
                AnimatedEntranceCard(index = 0) {
                    UserProfileCoverHeader(
                        customCoverUri = customCoverUri,
                        selectedCoverPresetIndex = selectedCoverPresetIndex,
                        scrollState = lazyListState,
                        onEditCoverClick = { showCoverPickerBottomSheet = true }
                    )
                }
            }

            // ==========================================
            // 0.5 Profile Completion Progress & Suggestions Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 1) {
                    ProfileCompletionCard(
                        userProfile = userProfile,
                        onCompleteFieldClick = { showEditAccountDialog = true }
                    )
                }
            }

            // ==========================================
            // 1. User Profile & Identity Header Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 2) {
                    UserIdentityHeaderCard(
                        userProfile = userProfile,
                        rank = myRank,
                        badges = com.example.ui.screens.ProfileBadgeLine(
                            vipLabel = vipBadgeLabel,
                            agent = com.example.ui.components.AgentBadge.visibleFor(myAgentBadge)
                        ),
                        userEmail = viewModel.getCurrentUserEmail() ?: "",
                        engagementState = engagementState,
                        presenceStatus = userPresenceStatus,
                        onPresenceStatusClick = { showPresenceDialog = true },
                        onShareProfileClick = onShareProfile,
                        onQrCodeClick = { showQrCodeDialog = true },
                        onEditProfileClick = { showEditAccountDialog = true },
                        onNotificationCenterClick = onOpenNotificationCenter,
                        unreadNotificationCount = unreadNotificationCount,
                        onLeaderboardClick = { showLeaderboardDialog = true },
                        onCopyUserId = { userIdStr ->
                            clipboardManager.setText(AnnotatedString(userIdStr))
                            coroutineScope.launch {
                                snackbarHostState.showSnackbar(context.getString(R.string.up_id_copied, userIdStr))
                            }
                        },
                        onReportUserClick = {
                            showReportUserBottomSheet = true
                        }
                    )
                }
            }

            // The agent program's own surface: reachable only for an account the server calls an
            // agent, and only while it says this account may pass things on. Nothing here prices a
            // coin or a gift; the agent distributes what it holds.
            if (com.example.ui.components.AgentBadge.visibleFor(myAgentBadge) && agentRewards?.canTransfer == true) {
                item {
                    AgentTransferEntryCard(
                        onClick = { showAgentTransfer = true },
                        modifier = Modifier.padding(horizontal = 16.dp)
                    )
                }
            }

            // ==========================================
            // 1.5 Gifts received (public data: what other people sent this account)
            // ==========================================
            if (myReceivedGiftCount > 0 || myReceivedGifts.isNotEmpty()) {
                item {
                    AnimatedEntranceCard(index = 2) {
                        ReceivedGiftsStrip(
                            rows = myReceivedGifts,
                            count = myReceivedGiftCount,
                            title = stringResource(R.string.gifts_received_title),
                            countLabel = { n -> context.getString(R.string.gifts_received_count, n) },
                            fromLabel = { name -> context.getString(R.string.gifts_from_sender, name) },
                            modifier = Modifier.padding(horizontal = 16.dp)
                        )
                    }
                }
            }

            // ==========================================
            // 2. Badges & Achievements Section (Horizontal Scrollable Row)
            // ==========================================
            item {
                AnimatedEntranceCard(index = 2) {
                    BadgesAndAchievementsCard(
                        onMilestoneClick = { selectedMilestoneDetail = it }
                    )
                }
            }

            // ==========================================
            // 2.5 Broadcast Badge (Live Hours & Views) Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 2) {
                    BroadcastBadgeWidget(status = myBadgeStatus)
                }
            }

            // ==========================================
            // 3. User Leveling & XP Progress Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 3) {
                    UserLevelingSystemCard(
                        userProfile = userProfile,
                        onRechargeClick = onNavigateToStore
                    )
                }
            }

            // ==========================================
            // 4. Weekly Engagement & Activity Visual Chart Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 4) {
                    WeeklyEngagementCanvasChartCard(
                        engagementState = engagementState,
                        userProfile = userProfile
                    )
                }
            }

            // ==========================================
            // 5. Mini 'Recent Activity' Feed (Vertical List)
            // ==========================================
            item {
                AnimatedEntranceCard(index = 5) {
                    RecentActivityFeedCard(
                        transactions = transactions,
                        onAddHighlightClick = { showNewHighlightDialog = true }
                    )
                }
            }

            // ==========================================
            // 6. Points Balance & Economy Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 6) {
                    UserPointsBalanceCard(
                        userProfile = userProfile,
                        onRechargeClick = onNavigateToStore,
                        onViewTransactionsClick = { showTransactionHistoryScreen = true },
                        onClaimDailyFreeClick = { viewModel.claimDailyBonus() }
                    )
                }
            }

            // ==========================================
            // 6b. Profile Boost (a paid product: attention, not gifts)
            // ==========================================
            item {
                com.example.ui.components.ProfileBoostCard(
                    boostedUntilMs = boostedUntilMs,
                    priceCoins = boostPriceCoins,
                    onBuy = { viewModel.buyProfileBoost() }
                )
            }

            // ==========================================
            // 7. User Activity & Engagement Statistics Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 7) {
                    UserActivityStatisticsCard(
                        userProfile = userProfile,
                        engagementState = engagementState
                    )
                }
            }

            // ==========================================
            // 8. Agency Affiliation & Host/Agent Status Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 8) {
                    AgencyAffiliationCard(
                        userProfile = userProfile,
                        agenciesEnabled = featureFlags.agenciesEnabled,
                        payoutsEnabled = featureFlags.payoutsEnabled,
                        reservedPayoutCoins = reservedPayoutCoins,
                        onOpenAgencyDashboard = onOpenAgenciesScreen,
                        onPayoutClick = onOpenAgenciesScreen
                    )
                }
            }

            // ==========================================
            // 9. Daily Missions & Tasks Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 9) {
                    DailyMissionsCard(
                        missions = dailyMissions,
                        missionRewardsEnabled = featureFlags.missionRewardsEnabled,
                        onClaimReward = { missionId ->
                            viewModel.claimDailyMissionReward(missionId)
                        }
                    )
                }
            }

            // ==========================================
            // 10. Privacy & Visibility Settings Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 10) {
                    PrivacySettingsCard(
                        state = PrivacySettingsState(
                            profileVisibility = profileVisibility,
                            directMessagePermission = directMessagePermission,
                            showOnlineStatus = showOnlineStatus,
                            hideLocationInMatch = hideLocationInMatch,
                            analyticsSharingEnabled = analyticsSharingEnabled
                        ),
                        actions = PrivacySettingsActions(
                            onSelectVisibility = { viewModel.setProfileVisibility(it) },
                            onSelectMessagePermission = { viewModel.setDirectMessagePermission(it) },
                            onToggleOnlineStatus = { viewModel.setShowOnlineStatus(it) },
                            onToggleHideLocation = { viewModel.setHideLocationInMatch(it) },
                            onToggleAnalyticsSharing = { viewModel.setAnalyticsSharing(it) }
                        )
                    )
                }
            }

            // ==========================================
            // 11. Security & Transparency Card (2FA & Last Login)
            // ==========================================
            item {
                AnimatedEntranceCard(index = 11) {
                    AccountSecurityCard(
                        lastLoginTimestamp = lastLoginTimestamp,
                        lastLoginIpAndDevice = lastLoginIpAndDevice
                    )
                }
            }

            // ==========================================
            // 12. Account Preferences & Quick Settings Card
            // ==========================================
            item {
                AnimatedEntranceCard(index = 12) {
                    AccountPreferencesCard(
                        isDarkTheme = isDarkTheme,
                        onToggleTheme = { viewModel.setDarkMode(!isDarkTheme) },
                        appLanguage = appLanguage,
                        onOpenLanguageSelection = { showLanguageBottomSheet = true },
                        blockedUserIds = blockedUserIds,
                        onUnblockUser = { viewModel.unblockUser(it) },
                        onLogout = { viewModel.logoutUser() },
                        onDeleteAccount = {
                            viewModel.deleteAccountPermanently(
                                reauthenticate = { AccountDeletionReauth.reauthenticate(context) }
                            )
                        }
                    )
                }
            }
        }

        if (showReportUserBottomSheet) {
            val reportTargetUid = userProfile.uid.ifBlank { "HUH-${userProfile.id * 8921 + 1000}" }
            ReportUserBottomSheet(
                targetUserId = reportTargetUid,
                targetUserName = userProfile.name,
                onDismiss = { showReportUserBottomSheet = false },
                onSubmitReport = { reason, details ->
                    showReportUserBottomSheet = false
                    viewModel.submitUserReport(
                        targetUserId = reportTargetUid,
                        targetUserName = userProfile.name,
                        reason = reason,
                        details = details
                    )
                }
            )
        }

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 80.dp)
        )

        // ==========================================
        // Floating Action Button for Unique QR Code Profile Sharing
        // ==========================================
        FloatingActionButton(
            onClick = { showQrCodeDialog = true },
            containerColor = HuhTheme.colors.primary,
            contentColor = Color.White,
            elevation = FloatingActionButtonDefaults.elevation(defaultElevation = 6.dp, pressedElevation = 10.dp),
            shape = RoundedCornerShape(18.dp),
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(20.dp)
                .testTag("fab_share_qr_code")
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.QrCode2,
                    contentDescription = stringResource(R.string.up_share_qr_desc),
                    tint = Color.White,
                    modifier = Modifier.size(22.dp)
                )
                Text(
                    text = stringResource(R.string.up_qr_code),
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    color = Color.White
                )
            }
        }
    }

    // Presence Status Selection Dialog
    if (showPresenceDialog) {
        AlertDialog(
            onDismissRequest = { showPresenceDialog = false },
            title = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Tune,
                        contentDescription = null,
                        tint = HuhTheme.colors.primary,
                        modifier = Modifier.size(22.dp)
                    )
                    Text(
                        text = stringResource(R.string.up_status_dialog_title),
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary,
                        fontSize = 17.sp
                    )
                }
            },
            text = {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        text = stringResource(R.string.up_status_dialog_body),
                        fontSize = 13.sp,
                        color = HuhTheme.colors.textSecondary
                    )

                    UserPresenceStatus.values().forEach { status ->
                        val isSelected = userPresenceStatus == status
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = if (isSelected) status.color.copy(alpha = 0.15f) else HuhTheme.colors.surfaceVariant.copy(alpha = 0.4f),
                            border = BorderStroke(
                                if (isSelected) 2.dp else 1.dp,
                                if (isSelected) status.color else HuhTheme.colors.surfaceVariant
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .clickable {
                                    userPresenceStatus = status
                                    showPresenceDialog = false
                                }
                                .testTag("presence_status_option_${status.name.lowercase()}")
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(34.dp)
                                            .background(status.color.copy(alpha = 0.2f), CircleShape),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Icon(
                                            imageVector = status.icon,
                                            contentDescription = null,
                                            tint = status.color,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    }

                                    Column {
                                        Text(
                                            text = stringResource(status.titleRes),
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = HuhTheme.colors.textPrimary
                                        )
                                        Text(
                                            text = stringResource(status.descriptionRes),
                                            fontSize = 11.sp,
                                            color = HuhTheme.colors.textTertiary
                                        )
                                    }
                                }

                                if (isSelected) {
                                    Icon(
                                        imageVector = Icons.Default.CheckCircle,
                                        contentDescription = stringResource(R.string.up_selected),
                                        tint = status.color,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showPresenceDialog = false }) {
                    Text(stringResource(R.string.up_close), color = HuhTheme.colors.primary, fontWeight = FontWeight.Bold)
                }
            },
            containerColor = HuhTheme.colors.surfaceElevated
        )
    }

    // Edit Profile Dialog (Updates Name & Profile Picture)
    if (showEditAccountDialog) {
        AlertDialog(
            onDismissRequest = { showEditAccountDialog = false },
            title = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Edit,
                        contentDescription = null,
                        tint = HuhTheme.colors.primary,
                        modifier = Modifier.size(22.dp)
                    )
                    Text(
                        text = stringResource(R.string.up_edit_profile_title),
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary,
                        fontSize = 17.sp
                    )
                }
            },
            text = {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    // Profile Picture Live Preview & Picker
                    Box(
                        modifier = Modifier
                            .size(88.dp)
                            .clip(CircleShape)
                            .border(
                                3.dp,
                                Brush.linearGradient(
                                    listOf(
                                        HuhTheme.colors.primary,
                                        HuhTheme.colors.gold,
                                        HuhTheme.colors.secondary
                                    )
                                ),
                                CircleShape
                            )
                            .clickable {
                                photoPickerLauncher.launch(
                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                )
                            }
                            .testTag("edit_profile_avatar_preview"),
                        contentAlignment = Alignment.Center
                    ) {
                        if (selectedCustomUri != null) {
                            AsyncImage(
                                model = selectedCustomUri,
                                contentDescription = stringResource(R.string.up_selected_avatar),
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clip(CircleShape),
                                contentScale = ContentScale.Crop
                            )
                        } else {
                            Image(
                                painter = painterResource(id = selectedAvatarResId),
                                contentDescription = stringResource(R.string.up_selected_avatar),
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clip(CircleShape),
                                contentScale = ContentScale.Crop
                            )
                        }

                        // Camera Icon Overlay
                        Surface(
                            modifier = Modifier
                                .size(28.dp)
                                .align(Alignment.BottomEnd),
                            shape = CircleShape,
                            color = HuhTheme.colors.primary,
                            border = BorderStroke(1.5.dp, Color.White)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    imageVector = Icons.Default.CameraAlt,
                                    contentDescription = stringResource(R.string.up_change_photo),
                                    tint = Color.White,
                                    modifier = Modifier.size(14.dp)
                                )
                            }
                        }
                    }

                    // Gallery Photo Picker Button
                    OutlinedButton(
                        onClick = {
                            photoPickerLauncher.launch(
                                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                            )
                        },
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.5f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("btn_pick_photo_from_gallery")
                    ) {
                        Icon(
                            imageVector = Icons.Default.PhotoLibrary,
                            contentDescription = null,
                            tint = HuhTheme.colors.primary,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = stringResource(R.string.up_pick_from_studio),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = HuhTheme.colors.primary
                        )
                    }

                    // Preset Avatars Selector
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = stringResource(R.string.up_pick_emoji_avatar),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = HuhTheme.colors.textSecondary
                        )

                        LazyRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            items(presetAvatars) { (drawableRes, name) ->
                                val isSelected = selectedCustomUri == null && selectedAvatarResId == drawableRes
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(10.dp))
                                        .clickable {
                                            selectedCustomUri = null
                                            selectedAvatarResId = drawableRes
                                        }
                                        .padding(4.dp)
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(46.dp)
                                            .clip(CircleShape)
                                            .border(
                                                width = if (isSelected) 2.5.dp else 1.dp,
                                                color = if (isSelected) HuhTheme.colors.primary else Color.Gray.copy(alpha = 0.3f),
                                                shape = CircleShape
                                            ),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Image(
                                            painter = painterResource(id = drawableRes),
                                            contentDescription = name,
                                            modifier = Modifier
                                                .fillMaxSize()
                                                .clip(CircleShape),
                                            contentScale = ContentScale.Crop
                                        )

                                        if (isSelected) {
                                            Surface(
                                                shape = CircleShape,
                                                color = HuhTheme.colors.primary,
                                                modifier = Modifier
                                                    .size(16.dp)
                                                    .align(Alignment.BottomEnd)
                                            ) {
                                                Icon(
                                                    imageVector = Icons.Default.Check,
                                                    contentDescription = null,
                                                    tint = Color.White,
                                                    modifier = Modifier.padding(2.dp)
                                                )
                                            }
                                        }
                                    }
                                    Spacer(modifier = Modifier.height(2.dp))
                                    Text(
                                        text = name,
                                        fontSize = 9.sp,
                                        color = if (isSelected) HuhTheme.colors.primary else HuhTheme.colors.textSecondary,
                                        maxLines = 1
                                    )
                                }
                            }
                        }
                    }

                    HorizontalDivider(
                        color = Color.Gray.copy(alpha = 0.2f),
                        thickness = 0.8.dp,
                        modifier = Modifier.padding(vertical = 2.dp)
                    )

                    // Form Fields: Display Name, Bio, Country, Phone
                    OutlinedTextField(
                        value = editDraft.name,
                        onValueChange = { editDraft = editDraft.copy(name = it) },
                        label = { Text(stringResource(R.string.up_full_name_label)) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Person,
                                contentDescription = null,
                                tint = HuhTheme.colors.primary
                            )
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("edit_profile_display_name_input")
                            .testTag("edit_name_text_field"),
                        singleLine = true
                    )

                    OutlinedTextField(
                        value = editDraft.country,
                        onValueChange = { editDraft = editDraft.copy(country = it) },
                        label = { Text(stringResource(R.string.up_country_city_label)) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Public,
                                contentDescription = null,
                                tint = HuhTheme.colors.primary
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )

                    OutlinedTextField(
                        value = editDraft.phoneNumber,
                        onValueChange = { editDraft = editDraft.copy(phoneNumber = it) },
                        label = { Text(stringResource(R.string.up_phone_label)) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Phone,
                                contentDescription = null,
                                tint = HuhTheme.colors.primary
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )

                    OutlinedTextField(
                        value = editDraft.bio,
                        onValueChange = { editDraft = editDraft.copy(bio = it) },
                        label = { Text(stringResource(R.string.up_bio_label)) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Info,
                                contentDescription = null,
                                tint = HuhTheme.colors.primary
                            )
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("edit_bio_text_field"),
                        maxLines = 3
                    )

                    // Optional and self-declared, behind the server flag. With the flag off this
                    // block is absent and the save call carries the stored value unchanged.
                    if (featureFlags.genderFieldEnabled) {
                        ProfileGenderField(
                            value = editDraft.gender,
                            femaleLabel = stringResource(R.string.match_gender_female),
                            maleLabel = stringResource(R.string.match_gender_male),
                            onValueChange = { editDraft = editDraft.withGender(it) }
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val payload = editAccountPayload(editDraft, userProfile)
                        viewModel.updateAccountSettings(
                            name = payload.name,
                            bio = payload.bio,
                            country = payload.country,
                            phoneNumber = payload.phoneNumber,
                            avatarResId = selectedAvatarResId,
                            avatarCustomUri = selectedCustomUri,
                            gender = payload.gender
                        )
                        showEditAccountDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.primary),
                    modifier = Modifier
                        .testTag("save_profile_button")
                        .testTag("save_account_settings_button")
                ) {
                    Text(stringResource(R.string.up_save_changes), color = Color.White, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { showEditAccountDialog = false },
                    modifier = Modifier.testTag("cancel_edit_profile_button")
                ) {
                    Text(stringResource(R.string.up_cancel), color = HuhTheme.colors.textSecondary)
                }
            },
            containerColor = HuhTheme.colors.surfaceElevated
        )
    }

    // Leaderboard Dialog
    if (showLeaderboardDialog) {
        AlertDialog(
            onDismissRequest = { showLeaderboardDialog = false },
            title = {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.up_hall_of_fame_title),
                        fontWeight = FontWeight.Bold,
                        color = HuhTheme.colors.textPrimary,
                        fontSize = 17.sp
                    )
                    IconButton(onClick = { showLeaderboardDialog = false }) {
                        Icon(imageVector = Icons.Default.Close, contentDescription = stringResource(R.string.up_close), tint = HuhTheme.colors.textSecondary)
                    }
                }
            },
            text = {
                LeaderboardComponent(viewModel = viewModel)
            },
            confirmButton = {},
            containerColor = HuhTheme.colors.surfaceElevated
        )
    }

    // Language Selection Bottom Sheet
    if (showLanguageBottomSheet) {
        LanguageSelectionBottomSheet(
            currentLanguage = appLanguage,
            onLanguageSelected = { lang ->
                viewModel.setAppLanguage(lang)
                showLanguageBottomSheet = false
            },
            onDismiss = { showLanguageBottomSheet = false }
        )
    }

    // QR Code Sharing Dialog
    if (showQrCodeDialog) {
        UserProfileQrCodeDialog(
            userProfile = userProfile,
            profileShareUrl = profileShareUrl,
            onDismiss = { showQrCodeDialog = false },
            onShareSheet = onShareProfile
        )
    }

    // Cover Image Picker Bottom Sheet / Dialog
    if (showCoverPickerBottomSheet) {
        CoverPresetSelectionDialog(
            selectedIndex = selectedCoverPresetIndex,
            onSelectPreset = { idx ->
                selectedCoverPresetIndex = idx
                customCoverUri = null
                showCoverPickerBottomSheet = false
                Toast.makeText(context, context.getString(R.string.up_cover_applied), Toast.LENGTH_SHORT).show()
            },
            onPickCustomImage = {
                photoPickerLauncher.launch(
                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                )
            },
            onDismiss = { showCoverPickerBottomSheet = false }
        )
    }

    // Milestone Detail Dialog
    selectedMilestoneDetail?.let { badge ->
        MilestoneDetailDialog(
            badge = badge,
            onDismiss = { selectedMilestoneDetail = null }
        )
    }

    // Create New Highlight Dialog
    if (showNewHighlightDialog) {
        // H153: no onSave. The dialog used to report "published" for text nothing stored.
        CreateNewHighlightDialog(
            onDismiss = { showNewHighlightDialog = false }
        )
    }

    // The agent transfer sheet. It is only reachable from the card above, which is itself only
    // rendered for an account the server calls an agent.
    if (showAgentTransfer) {
        AgentTransferSheet(
            viewModel = viewModel,
            wallet = AgentTransferWallet(
                balanceCoins = userProfile.pointsBalance,
                freeCoinsRemaining = agentFreeCoins,
                heldGifts = agentRewards?.heldGifts.orEmpty()
            ),
            friends = agentFriends,
            onDismiss = { showAgentTransfer = false }
        )
    }
}

// =========================================================================
// SUB-COMPONENTS (Card-Based Layouts)
// =========================================================================
