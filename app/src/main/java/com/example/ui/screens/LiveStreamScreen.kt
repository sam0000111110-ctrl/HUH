package com.example.ui.screens

import android.Manifest
import android.util.Log
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Cameraswitch
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material.icons.filled.Mood
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Redeem
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.VideocamOff
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.data.model.AdminRoleScopes
import com.example.data.model.GiftItem
import com.example.data.model.LiveStreamRoom
import com.example.calls.LiveConnectionState
import com.example.calls.LiveConnectionRules
import com.example.data.model.StreamMessage
import com.example.data.model.StreamViewer
import com.example.data.model.effectiveAdminRole
import com.example.ui.AyerViewModel
import com.example.ui.addRestrictedKeyword
import com.example.ui.components.AnimatedViewerCountBadge
import com.example.ui.components.CachedLiveStreamVideoCard
import com.example.ui.components.CoinBalanceBadge
import com.example.ui.components.FloatingReactionItem
import com.example.ui.components.FloatingReactionsOverlay
import com.example.ui.components.GiftFeedStrip
import com.example.ui.components.LiveGiftAnimationOverlay
import com.example.ui.components.LiveStreamEmojiPickerSheet
import com.example.ui.components.LiveStreamGlobeBackground
import com.example.ui.components.LiveStreamModerationSheet
import com.example.ui.components.LiveStreamReportDialog
import com.example.ui.components.LiveStreamShareSheet
import com.example.ui.components.QuickEmojiBar
import com.example.ui.components.StandardStreamCategories
import com.example.ui.components.StreamCardSkeleton
import com.example.ui.components.StreamCategory
import com.example.ui.components.StreamCategoryFilterBar
import com.example.ui.components.StreamLiveDurationBadge
import com.example.ui.components.StreamSkeletonGrid
import com.example.ui.removeRestrictedKeyword
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.AyerSecondary
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.AyerSurfaceVariant
import com.example.ui.theme.HuhTheme
import kotlinx.coroutines.delay

private const val TAG = "LiveStreamScreen"

/** How long the report bridge may wait for the ViewModel's callback before it reads as not sent. */
private const val STREAM_REPORT_BRIDGE_TIMEOUT_MS = 15_000L

@Composable
fun LiveStreamScreen(
    viewModel: AyerViewModel,
    userBalance: Int,
    selectedStream: LiveStreamRoom?,
    streamMessages: List<StreamMessage>,
    activeGift: GiftItem?,
    onNavigateToStore: () -> Unit,
    /** The query the top-bar search submitted, so the browse list can filter on it (H50). */
    searchQuery: String? = null,
    onClearSearch: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    if (selectedStream != null) {
        val blockedViewers by viewModel.streamBlockedViewers.collectAsStateWithLifecycle()
        val restrictedKeywords by viewModel.streamRestrictedKeywords.collectAsStateWithLifecycle()
        val activeViewers by viewModel.activeStreamViewers.collectAsStateWithLifecycle()
        val flaggedStreamIds by viewModel.flaggedStreamIds.collectAsStateWithLifecycle()
        val livekitLocalTrack by viewModel.livekitLocalVideoTrack.collectAsStateWithLifecycle()
        val livekitRemoteTrack by viewModel.livekitRemoteVideoTrack.collectAsStateWithLifecycle()
        val isHost by viewModel.activeBroadcastIsHost.collectAsStateWithLifecycle()
        // The engine's own state, which is what the card renders: the screen's isStreaming flag
        // says a broadcast is meant to be up, not that the connection is.
        val connectionState by viewModel.streamConnectionState.collectAsStateWithLifecycle()
        val currentUserProfile by viewModel.userProfile.collectAsStateWithLifecycle()
        val giftFeed by viewModel.giftFeed.collectAsStateWithLifecycle()
        val giftFeedLoadFailed by viewModel.giftFeedLoadFailed.collectAsStateWithLifecycle()
        val myRank by viewModel.myRank.collectAsStateWithLifecycle()
        val isFlagged = flaggedStreamIds.contains(selectedStream.id)
        val canEmergencyStop = isHost || AdminRoleScopes.canModerateReports(
            currentUserProfile?.effectiveAdminRole ?: AdminRoleScopes.NONE
        )

        LiveRoomViewer(
            stream = selectedStream,
            messages = streamMessages,
            activeGift = activeGift,
            userBalance = userBalance,
            gifts = viewModel.getGifts(),
            giftFeed = giftFeed,
            giftFeedLoadFailed = giftFeedLoadFailed,
            onRetryGiftFeed = { viewModel.retryGiftFeed() },
            giftDiscountPercent = myRank?.giftDiscountPercent ?: 0,
            senderSubscription = viewModel.subscriptionStatus.collectAsStateWithLifecycle().value,
            blockedViewers = blockedViewers,
            restrictedKeywords = restrictedKeywords,
            activeViewers = activeViewers,
            isFlagged = isFlagged,
            isHost = isHost,
            showEmergencyStop = canEmergencyStop,
            localVideoTrack = livekitLocalTrack,
            remoteVideoTrack = livekitRemoteTrack,
            liveKitEngine = viewModel.callLiveKitEngine,
            connectionState = connectionState,
            onRetryConnection = { viewModel.retryStreamConnection() },
            onToggleMute = { muted -> viewModel.setBroadcastMuted(muted) },
            onToggleVideo = { enabled -> viewModel.setBroadcastVideoEnabled(enabled) },
            onSwitchCamera = { front -> viewModel.switchBroadcastCamera(front) },
            onSubmitReport = { reportedStreamId, reason, details ->
                // The dialog shows "report sent" only when the report was accepted, so the
                // ViewModel's own result has to travel back as the return value. It answers through
                // a callback inside viewModelScope, so the bridge needs a timeout: if that scope is
                // cancelled before the callback fires, nothing would resume this coroutine and the
                // dialog would sit on the spinner for ever. A timeout reads as "not sent".
                awaitStreamReport(
                    timeoutMs = STREAM_REPORT_BRIDGE_TIMEOUT_MS,
                    // The answer is the same false the dialog shows for a refusal, so the expiry
                    // has to leave a trace or a broken bridge looks like the server saying no.
                    onTimeout = {
                        Log.w(TAG, "stream_report_bridge_timeout stream=$reportedStreamId reason=$reason")
                    }
                ) { onResult ->
                    viewModel.submitStreamReport(
                        streamId = reportedStreamId,
                        streamTitle = selectedStream.title,
                        hostName = selectedStream.hostName,
                        reason = reason,
                        details = details,
                        // The dialog's bridge stays a Boolean: a report the queue received
                        // counts as sent even when the backend escalation failed, and the gap
                        // is recorded on the report itself rather than blamed on the user.
                        onResult = { outcome -> onResult(outcome.wasReceived) }
                    )
                }
            },
            onEmergencyStop = { reason ->
                viewModel.emergencyStopLiveStream(selectedStream.id, reason)
            },
            onBlockUser = { viewModel.blockStreamViewer(it) },
            onUnblockUser = { viewModel.unblockStreamViewer(it) },
            onBlockTypedName = { viewModel.blockStreamViewerByName(it) },
            onAddKeyword = { viewModel.addRestrictedKeyword(it) },
            onRemoveKeyword = { viewModel.removeRestrictedKeyword(it) },
            onClearChat = { viewModel.clearLiveStreamChat() },
            onClose = { viewModel.closeLiveStream() },
            onSendMessage = { text -> viewModel.sendStreamMessage(text) },
            onSendGift = { gift -> viewModel.sendGiftToStream(gift) },
            onNavigateToStore = onNavigateToStore,
            onStartPrivateCall = { host -> viewModel.startCallSession(host, isVideo = true) }
        )
    } else {
        LiveStreamBrowseList(
            viewModel = viewModel,
            userBalance = userBalance,
            onSelectStream = { stream -> viewModel.openLiveStream(stream) },
            onNavigateToStore = onNavigateToStore,
            searchQuery = searchQuery,
            onClearSearch = onClearSearch,
            modifier = modifier
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LiveRoomViewer(
    stream: LiveStreamRoom,
    messages: List<StreamMessage>,
    activeGift: GiftItem?,
    userBalance: Int,
    gifts: List<GiftItem>,
    giftFeed: List<com.example.data.repository.GiftFeedRow> = emptyList(),
    giftFeedLoadFailed: Boolean = false,
    onRetryGiftFeed: () -> Unit = {},
    /** Rank benefit: percent off every gift price, from the server. */
    giftDiscountPercent: Int = 0,
    /**
     * The sender's own subscription, exactly as the server reported it. The emoji picker offers the
     * VIP sticker set only on this value and hides it when it is null; nothing is derived on the
     * device to decide entitlement.
     */
    senderSubscription: com.example.data.remote.SubscriptionStatusDto? = null,
    blockedViewers: List<StreamViewer> = emptyList(),
    restrictedKeywords: Set<String> = emptySet(),
    activeViewers: List<StreamViewer> = emptyList(),
    isFlagged: Boolean = false,
    isHost: Boolean = false,
    showEmergencyStop: Boolean = false,
    localVideoTrack: io.livekit.android.room.track.VideoTrack? = null,
    remoteVideoTrack: io.livekit.android.room.track.VideoTrack? = null,
    liveKitEngine: com.example.calls.CallLiveKitEngine? = null,
    /**
     * The engine's connection state, passed in by the screen that reads it from the view model.
     *
     * Required rather than defaulted: a caller that forgets it would render "connecting" over a
     * dead room, which is the bug this whole card exists to remove. The viewer does not reach for
     * a view model of its own - it is given the state, and the card renders what it is given.
     */
    connectionState: LiveConnectionState,
    /** The way back, owned by the screen because the engine is reached through the view model. */
    onRetryConnection: () -> Unit,
    onToggleMute: (Boolean) -> Unit = {},
    onToggleVideo: (Boolean) -> Unit = {},
    onSwitchCamera: (Boolean) -> Unit = {},
    onSubmitReport: suspend (streamId: String, reason: String, details: String) -> Boolean = { _, _, _ -> false },
    onEmergencyStop: (reason: String) -> Unit = {},
    onBlockUser: (StreamViewer) -> Unit = {},
    onUnblockUser: (StreamViewer) -> Unit = {},
    onBlockTypedName: (String) -> Unit = {},
    onAddKeyword: (String) -> Unit = {},
    onRemoveKeyword: (String) -> Unit = {},
    onClearChat: () -> Unit = {},
    onClose: () -> Unit,
    onSendMessage: (String) -> Unit,
    onSendGift: (GiftItem) -> Unit,
    onNavigateToStore: () -> Unit,
    onStartPrivateCall: (com.example.data.model.MatchCandidate) -> Unit = {}
) {
    val context = LocalContext.current
    var messageInput by remember { mutableStateOf("") }
    var showGiftSheet by remember { mutableStateOf(false) }
    var showShareSheet by remember { mutableStateOf(false) }
    var showEmojiSheet by remember { mutableStateOf(false) }
    var showModerationSheet by remember { mutableStateOf(false) }
    var showReportDialog by remember { mutableStateOf(false) }
    var showEmergencyStopDialog by remember { mutableStateOf(false) }
    var emergencyStopReason by remember { mutableStateOf(context.getString(R.string.live_safety_violation)) }
    var likeCounter by remember { mutableStateOf(0) }

    // Floating reaction animations state
    var floatingReactions by remember { mutableStateOf<List<FloatingReactionItem>>(emptyList()) }

    fun triggerFloatingReaction(emoji: String) {
        val newItem = FloatingReactionItem(
            id = System.currentTimeMillis() + kotlin.random.Random.nextLong(1000),
            emoji = emoji,
            startOffsetX = kotlin.random.Random.nextFloat() * 180f - 90f,
            driftX = kotlin.random.Random.nextFloat() * 50f - 25f,
            rotation = kotlin.random.Random.nextFloat() * 30f - 15f,
            durationMs = 1900 + kotlin.random.Random.nextInt(400)
        )
        floatingReactions = floatingReactions + newItem
    }

    // Stream Broadcaster & Control States
    var isStreaming by remember { mutableStateOf(true) }
    var isMuted by remember { mutableStateOf(false) }
    var isFrontCamera by remember { mutableStateOf(true) }

    val activeVideoTrack = if (isHost) localVideoTrack ?: remoteVideoTrack else remoteVideoTrack ?: localVideoTrack
    // Whether the card covers the video area is a rule, not this screen's guess from the track: a
    // host whose room dropped still holds a local track, and that is exactly the case where the
    // card has to appear.
    val showConnectionCard = LiveConnectionRules.streamShowsConnectionCard(
        connectionState,
        activeVideoTrack != null,
        isStreaming
    )

    Box(modifier = Modifier.fillMaxSize()) {
        // Real LiveKit Broadcast Video Canvas
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.radialGradient(
                        listOf(Color(0xFF1F1135), Color(0xFF0A0614))
                    )
                )
        ) {
            if (showConnectionCard) {
                // Connecting, reconnecting and disconnected are three different things a person has
                // to be able to tell apart, and the reason comes from the engine rather than from
                // this screen's own idea of whether a stream should be up. This branch comes first
                // so a track that outlived its room cannot win the screen.
                StreamConnectionCard(
                    state = connectionState,
                    onRetry = onRetryConnection,
                    modifier = Modifier.align(Alignment.Center)
                )
            } else if (activeVideoTrack != null && liveKitEngine != null && isStreaming) {
                LiveKitVideoRenderer(
                    videoTrack = activeVideoTrack,
                    engine = liveKitEngine,
                    modifier = Modifier.fillMaxSize(),
                    isMirror = isHost && isFrontCamera
                )
            }

            // Paused / Stopped Stream Overlay
            if (!isStreaming) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color.Black.copy(alpha = 0.86f)),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.padding(32.dp)
                    ) {
                        Surface(
                            shape = CircleShape,
                            color = Color(0xFFD32F2F).copy(alpha = 0.25f),
                            border = androidx.compose.foundation.BorderStroke(2.dp, Color(0xFFE53935)),
                            modifier = Modifier.size(84.dp)
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    imageVector = Icons.Default.VideocamOff,
                                    contentDescription = null,
                                    tint = Color(0xFFEF5350),
                                    modifier = Modifier.size(44.dp)
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(18.dp))
                        Text(
                            text = stringResource(R.string.live_paused_title),
                            color = Color.White,
                            fontSize = 20.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        Text(
                            text = stringResource(R.string.live_paused_body),
                            color = Color.LightGray,
                            fontSize = 13.sp,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                            lineHeight = 20.sp
                        )
                        Spacer(modifier = Modifier.height(22.dp))
                        Button(
                            onClick = { isStreaming = true },
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF2E7D32)),
                            shape = RoundedCornerShape(24.dp),
                            contentPadding = PaddingValues(horizontal = 24.dp, vertical = 12.dp),
                            modifier = Modifier.testTag("resume_stream_center_button")
                        ) {
                            Icon(imageVector = Icons.Default.PlayArrow, contentDescription = null, tint = Color.White)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(stringResource(R.string.live_start_broadcast), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                        }
                    }
                }
            }
        }

        // Gradient for readability
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            Color.Black.copy(alpha = 0.65f),
                            Color.Transparent,
                            Color.Black.copy(alpha = 0.85f)
                        )
                    )
                )
        )

        // Top Stream Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 16.dp, start = 16.dp, end = 16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Host Pill
            Surface(
                color = Color.Black.copy(alpha = 0.5f),
                shape = RoundedCornerShape(20.dp),
                border = androidx.compose.foundation.BorderStroke(1.dp, AyerPrimary.copy(alpha = 0.5f))
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .size(32.dp)
                            .background(AyerPrimary, CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(text = "⭐", fontSize = 16.sp)
                    }
                    Spacer(modifier = Modifier.width(6.dp))
                    Column {
                        Text(
                            text = stream.hostName,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White
                        )
                        Text(
                            text = stringResource(R.string.live_diamonds_support, stream.diamondsReceived),
                            fontSize = 10.sp,
                            color = AyerGold
                        )
                    }
                }
            }

            // Viewers count, Live Badge, and Close button
            Row(verticalAlignment = Alignment.CenterVertically) {
                // LIVE Badge / STOPPED Badge
                Surface(
                    color = if (isStreaming) Color(0xFFD50000).copy(alpha = 0.85f) else Color(0xFFE65100).copy(alpha = 0.85f),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .background(Color.White, CircleShape)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = if (isStreaming) "LIVE" else stringResource(R.string.live_stopped),
                            color = Color.White,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Live Duration Badge
                StreamLiveDurationBadge(
                    startedAt = stream.startedAt,
                    fontSize = 11.sp,
                    iconSize = 13.dp
                )

                Spacer(modifier = Modifier.width(6.dp))

                // Viewers Count with smooth incremental animation & real-time feedback
                Surface(
                    color = Color.Black.copy(alpha = 0.5f),
                    shape = RoundedCornerShape(16.dp)
                ) {
                    Box(modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)) {
                        AnimatedViewerCountBadge(
                            baseCount = if (isStreaming) stream.viewersCount else 0,
                            enableLiveFluctuation = false,
                            fontSize = 12.sp,
                            iconSize = 14.dp,
                            showDeltaPopup = false
                        )
                    }
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Moderation Dashboard Button in Header
                IconButton(
                    onClick = { showModerationSheet = true },
                    modifier = Modifier
                        .size(36.dp)
                        .background(Color.Black.copy(alpha = 0.5f), CircleShape)
                        .testTag("stream_viewer_moderation_button")
                ) {
                    Icon(imageVector = Icons.Default.Shield, contentDescription = stringResource(R.string.live_mod_panel), tint = AyerGold, modifier = Modifier.size(18.dp))
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Share Stream Button in Header
                IconButton(
                    onClick = { showShareSheet = true },
                    modifier = Modifier
                        .size(36.dp)
                        .background(Color.Black.copy(alpha = 0.5f), CircleShape)
                        .testTag("stream_viewer_share_button")
                ) {
                    Icon(imageVector = Icons.Default.Share, contentDescription = stringResource(R.string.live_share_stream), tint = AyerCyan, modifier = Modifier.size(18.dp))
                }

                Spacer(modifier = Modifier.width(6.dp))

                // User-facing Inappropriate Content Report Button
                IconButton(
                    onClick = { showReportDialog = true },
                    modifier = Modifier
                        .size(36.dp)
                        .background(
                            if (isFlagged) Color(0xFFF43F5E) else Color.Black.copy(alpha = 0.5f),
                            CircleShape
                        )
                        .testTag("stream_viewer_report_button")
                ) {
                    Icon(
                        imageVector = Icons.Default.Flag,
                        contentDescription = stringResource(R.string.live_report_inappropriate),
                        tint = if (isFlagged) Color.White else Color(0xFFF43F5E),
                        modifier = Modifier.size(18.dp)
                    )
                }

                Spacer(modifier = Modifier.width(6.dp))

                IconButton(
                    onClick = onClose,
                    modifier = Modifier
                        .size(36.dp)
                        .background(Color.Black.copy(alpha = 0.5f), CircleShape)
                ) {
                    Icon(imageVector = Icons.Default.Close, contentDescription = stringResource(R.string.live_end_stream), tint = Color.White)
                }
            }
        }

        // Moderation Warning Banner if stream is flagged in Firestore
        if (isFlagged) {
            Surface(
                color = Color(0xFFF43F5E).copy(alpha = 0.92f),
                shape = RoundedCornerShape(10.dp),
                border = androidx.compose.foundation.BorderStroke(1.dp, Color.White.copy(alpha = 0.5f)),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 70.dp, start = 16.dp, end = 16.dp)
                    .testTag("stream_flagged_moderation_banner")
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Default.Flag,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.live_reported_notice),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                }
            }
        }

        // Broadcaster / Stream Controls Toolbar (Mute, Flip Camera, Start/Stop Stream Toggle)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 74.dp, start = 16.dp, end = 16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Status Badges (Mic & Camera indicators)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                // Mic Status Badge
                Surface(
                    color = if (isMuted) Color(0xFFD32F2F).copy(alpha = 0.85f) else Color.Black.copy(alpha = 0.55f),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = if (isMuted) Icons.Default.MicOff else Icons.Default.Mic,
                            contentDescription = null,
                            tint = if (isMuted) Color.White else AyerCyan,
                            modifier = Modifier.size(13.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = if (isMuted) stringResource(R.string.live_mic_muted) else stringResource(R.string.live_mic_live),
                            color = Color.White,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }

                // Camera Flip Status Badge
                Surface(
                    color = Color.Black.copy(alpha = 0.55f),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.Cameraswitch,
                            contentDescription = null,
                            tint = AyerGold,
                            modifier = Modifier.size(13.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = if (isFrontCamera) stringResource(R.string.live_front_cam) else stringResource(R.string.live_back_cam),
                            color = Color.White,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }

            // Quick Interactive Controls Group (Flip, Mute, Start/Stop Stream Toggle)
            Surface(
                color = Color.Black.copy(alpha = 0.70f),
                shape = RoundedCornerShape(24.dp),
                border = androidx.compose.foundation.BorderStroke(1.dp, AyerPrimary.copy(alpha = 0.4f)),
                modifier = Modifier.testTag("stream_control_panel")
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    // 1. Flip Camera Button (switch_camera_button / camera_switch_button)
                    IconButton(
                        onClick = {
                            isFrontCamera = !isFrontCamera
                            onSwitchCamera(isFrontCamera)
                        },
                        modifier = Modifier
                            .size(40.dp)
                            .background(Color.White.copy(alpha = 0.15f), CircleShape)
                            .testTag("switch_camera_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Cameraswitch,
                            contentDescription = stringResource(R.string.live_flip_camera),
                            tint = AyerGold,
                            modifier = Modifier
                                .size(20.dp)
                                .testTag("camera_switch_button")
                        )
                    }

                    // 2. Mute / Unmute Button
                    IconButton(
                        onClick = {
                            isMuted = !isMuted
                            onToggleMute(isMuted)
                        },
                        modifier = Modifier
                            .size(40.dp)
                            .background(
                                if (isMuted) Color(0xFFD32F2F) else Color.White.copy(alpha = 0.15f),
                                CircleShape
                            )
                            .testTag("stream_mute_button")
                    ) {
                        Icon(
                            imageVector = if (isMuted) Icons.Default.MicOff else Icons.Default.Mic,
                            contentDescription = if (isMuted) stringResource(R.string.live_unmute) else stringResource(R.string.live_mute),
                            tint = Color.White,
                            modifier = Modifier.size(20.dp)
                        )
                    }

                    // 3. Start Stream Button
                    Button(
                        onClick = {
                            isStreaming = true
                            onToggleVideo(true)
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (!isStreaming) Color(0xFF00E676) else Color.White.copy(alpha = 0.12f)
                        ),
                        shape = RoundedCornerShape(20.dp),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier
                            .height(38.dp)
                            .testTag("start_stream_button")
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Default.PlayArrow,
                                contentDescription = stringResource(R.string.live_go_live),
                                tint = if (!isStreaming) Color.Black else Color.White,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = stringResource(R.string.live_start),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                color = if (!isStreaming) Color.Black else Color.White
                            )
                        }
                    }

                    // 4. Stop Stream Button
                    Button(
                        onClick = {
                            isStreaming = false
                            onToggleVideo(false)
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (isStreaming) Color(0xFFFF1744) else Color.White.copy(alpha = 0.12f)
                        ),
                        shape = RoundedCornerShape(20.dp),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier
                            .height(38.dp)
                            .testTag("stop_stream_button")
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Default.Stop,
                                contentDescription = stringResource(R.string.live_stop),
                                tint = Color.White,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = stringResource(R.string.live_stop),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color.White
                            )
                        }
                    }
                }
            }
        }

        if (showEmergencyStop) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 122.dp, start = 16.dp, end = 16.dp),
                horizontalArrangement = Arrangement.End
            ) {
                Button(
                    onClick = { showEmergencyStopDialog = true },
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFB71C1C)),
                    shape = RoundedCornerShape(20.dp),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    modifier = Modifier
                        .height(36.dp)
                        .testTag("stream_emergency_stop_button")
                ) {
                    Icon(
                        imageVector = Icons.Default.Security,
                        contentDescription = stringResource(R.string.live_emergency_stop_desc),
                        tint = Color.White,
                        modifier = Modifier.size(15.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.live_emergency_stop),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                }
            }
        }

        // Live Chat & Controls at bottom
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 16.dp)
        ) {
            // Live Chat List
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(180.dp),
                reverseLayout = true
            ) {
                items(messages.reversed()) { msg ->
                    Surface(
                        modifier = Modifier
                            .padding(vertical = 2.dp)
                            .clip(RoundedCornerShape(12.dp)),
                        color = if (msg.isSystem) AyerPrimary.copy(alpha = 0.4f)
                        else if (msg.isGift) AyerSecondary.copy(alpha = 0.5f)
                        else Color.Black.copy(alpha = 0.5f)
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "${msg.senderName}: ",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                color = if (msg.isGift) AyerGold else AyerCyan
                            )
                            Text(
                                text = msg.originalText,
                                fontSize = 12.sp,
                                color = Color.White
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Quick Emoji Floating Bar above input
            QuickEmojiBar(
                onSelectEmoji = { emoji ->
                    messageInput += emoji
                },
                onTriggerReaction = { emoji ->
                    triggerFloatingReaction(emoji)
                },
                onOpenFullPicker = { showEmojiSheet = true },
                modifier = Modifier.padding(bottom = 6.dp)
            )

            // Bottom controls: Text input, Gift button, Like button
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = messageInput,
                    onValueChange = { messageInput = it },
                    placeholder = { Text(stringResource(R.string.live_comment_hint), fontSize = 12.sp, color = Color.LightGray) },
                    trailingIcon = {
                        IconButton(
                            onClick = { showEmojiSheet = true },
                            modifier = Modifier.size(32.dp).testTag("chat_input_emoji_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.Mood,
                                contentDescription = stringResource(R.string.live_emoji_stickers),
                                tint = AyerCyan,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                    },
                    modifier = Modifier
                        .weight(1f)
                        .height(48.dp),
                    shape = RoundedCornerShape(24.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = Color.Black.copy(alpha = 0.6f),
                        unfocusedContainerColor = Color.Black.copy(alpha = 0.6f),
                        focusedBorderColor = AyerPrimary,
                        unfocusedBorderColor = Color.Transparent,
                        focusedTextColor = Color.White,
                        unfocusedTextColor = Color.White
                    ),
                    singleLine = true
                )

                Spacer(modifier = Modifier.width(6.dp))

                IconButton(
                    onClick = {
                        if (messageInput.isNotBlank()) {
                            val text = messageInput
                            if (text.contains("🔥")) triggerFloatingReaction("🔥")
                            if (text.contains("❤️") || text.contains("💖")) triggerFloatingReaction("❤️")
                            if (text.contains("😂")) triggerFloatingReaction("😂")
                            if (text.contains("👏")) triggerFloatingReaction("👏")
                            if (text.contains("🎉")) triggerFloatingReaction("🎉")
                            if (text.contains("👑")) triggerFloatingReaction("👑")
                            if (text.contains("🚀")) triggerFloatingReaction("🚀")
                            if (text.contains("😍")) triggerFloatingReaction("😍")
                            if (text.contains("💯")) triggerFloatingReaction("💯")

                            onSendMessage(messageInput)
                            messageInput = ""
                        }
                    },
                    modifier = Modifier
                        .size(44.dp)
                        .background(AyerPrimary, CircleShape)
                ) {
                    Icon(imageVector = Icons.AutoMirrored.Filled.Send, contentDescription = stringResource(R.string.live_send), tint = Color.White, modifier = Modifier.size(18.dp))
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Video Call Button (Paid Call)
                IconButton(
                    onClick = {
                        val host = com.example.data.model.MatchCandidate(
                            id = stream.hostUid.ifBlank { "host_${stream.id}" },
                            name = stream.hostName,
                            // The stream model carries no host age, so none is shown.
                            age = null,
                            country = stream.hostCountry,
                            countryCode = stream.hostCountryCode,
                            gender = "ANY",
                            language = "ar",
                            bio = stream.hostBio,
                            interests = listOf(stream.category),
                            imageResId = stream.imageResId
                        )
                        onStartPrivateCall(host)
                    },
                    modifier = Modifier
                        .size(44.dp)
                        .background(Color(0xFF4CAF50), CircleShape)
                        .testTag("start_paid_call_button")
                ) {
                    Icon(imageVector = Icons.Default.Videocam, contentDescription = stringResource(R.string.live_private_call), tint = Color.White, modifier = Modifier.size(20.dp))
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Gift Button (🎁)
                IconButton(
                    onClick = { showGiftSheet = true },
                    modifier = Modifier
                        .size(44.dp)
                        .background(
                            brush = Brush.radialGradient(listOf(AyerSecondary, Color(0xFFC2185B))),
                            shape = CircleShape
                        )
                        .testTag("open_gifts_button")
                ) {
                    Icon(imageVector = Icons.Default.Redeem, contentDescription = stringResource(R.string.live_send_gift), tint = Color.White, modifier = Modifier.size(20.dp))
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Social Share Broadcast Button
                IconButton(
                    onClick = { showShareSheet = true },
                    modifier = Modifier
                        .size(44.dp)
                        .background(AyerCyan.copy(alpha = 0.25f), CircleShape)
                        .testTag("stream_room_share_button")
                ) {
                    Icon(imageVector = Icons.Default.Share, contentDescription = stringResource(R.string.live_share_stream), tint = AyerCyan, modifier = Modifier.size(20.dp))
                }

                Spacer(modifier = Modifier.width(6.dp))

                // Like Heart Button
                IconButton(
                    onClick = {
                        likeCounter++
                        triggerFloatingReaction("❤️")
                    },
                    modifier = Modifier
                        .size(44.dp)
                        .background(Color.White.copy(alpha = 0.2f), CircleShape)
                        .testTag("stream_room_like_button")
                ) {
                    Icon(imageVector = Icons.Default.Favorite, contentDescription = stringResource(R.string.live_like), tint = Color(0xFFFF4081), modifier = Modifier.size(22.dp))
                }
            }
        }

        // Floating dynamic animated reaction overlay
        FloatingReactionsOverlay(
            reactions = floatingReactions,
            onReactionFinished = { finishedId ->
                floatingReactions = floatingReactions.filter { it.id != finishedId }
            },
            modifier = Modifier.fillMaxSize()
        )

        // Floating Virtual Gift Animation Overlay on Video Player
        LiveGiftAnimationOverlay(
            activeGift = activeGift,
            senderName = stringResource(R.string.live_you),
            modifier = Modifier.fillMaxSize()
        )
    }

    // Social Sharing Bottom Sheet for active broadcast
    if (showShareSheet) {
        LiveStreamShareSheet(
            stream = stream,
            onDismiss = { showShareSheet = false }
        )
    }

    // Live Stream Creator Moderation Dashboard Bottom Sheet
    if (showModerationSheet) {
        LiveStreamModerationSheet(
            blockedViewers = blockedViewers,
            restrictedKeywords = restrictedKeywords,
            activeViewers = activeViewers,
            onBlockUser = onBlockUser,
            onUnblockUser = onUnblockUser,
            onBlockTypedName = onBlockTypedName,
            onAddKeyword = onAddKeyword,
            onRemoveKeyword = onRemoveKeyword,
            onClearChat = onClearChat,
            onDismiss = { showModerationSheet = false }
        )
    }

    // Emoji and Custom Emotes / Stickers Bottom Sheet Picker
    if (showEmojiSheet) {
        LiveStreamEmojiPickerSheet(
            onSendEmote = { emote ->
                val emojiToSend = emote.text.take(4).trim()
                triggerFloatingReaction(emojiToSend.ifBlank { "✨" })
                onSendMessage(emote.text)
            },
            onInsertTextEmoji = { emoji ->
                messageInput += emoji
                triggerFloatingReaction(emoji)
            },
            onDismiss = { showEmojiSheet = false },
            subscription = senderSubscription
        )
    }

    // Gift Selection Bottom Sheet
    if (showGiftSheet) {
        ModalBottomSheet(
            onDismissRequest = { showGiftSheet = false },
            containerColor = Color(0xFF160F29),
            sheetState = rememberModalBottomSheetState()
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.live_gift_store),
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                    CoinBalanceBadge(balance = userBalance, onClick = {
                        showGiftSheet = false
                        onNavigateToStore()
                    })
                }

                Spacer(modifier = Modifier.height(16.dp))

                // The public feed: a gift is visible to everyone, not only to the two people in it.
                GiftFeedStrip(
                    rows = giftFeed,
                    title = stringResource(R.string.gifts_feed_title),
                    loadFailed = giftFeedLoadFailed,
                    retryLabel = stringResource(R.string.live_retry),
                    onRetry = onRetryGiftFeed
                )
                if (giftFeed.isNotEmpty()) Spacer(modifier = Modifier.height(16.dp))

                if (giftDiscountPercent > 0) {
                    Text(
                        text = "خصم رتبتك $giftDiscountPercent% على كل هدية 🏅",
                        fontSize = 12.sp,
                        color = AyerGold,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(bottom = 8.dp)
                    )
                }

                // Gifts Grid
                LazyVerticalGrid(
                    columns = GridCells.Fixed(3),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.height(220.dp)
                ) {
                    items(gifts) { gift ->
                        Card(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .clickable {
                                    triggerFloatingReaction(gift.emoji)
                                    onSendGift(gift)
                                    showGiftSheet = false
                                }
                                .testTag("gift_${gift.id}"),
                            colors = CardDefaults.cardColors(containerColor = AyerSurfaceElevated),
                            shape = RoundedCornerShape(14.dp),
                            border = androidx.compose.foundation.BorderStroke(1.dp, AyerGold.copy(alpha = 0.2f))
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(8.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Text(text = gift.emoji, fontSize = 32.sp)
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = gift.nameRes?.let { stringResource(it) } ?: gift.name,
                                    fontSize = 11.sp,
                                    color = Color.White,
                                    fontWeight = FontWeight.SemiBold
                                )
                                Spacer(modifier = Modifier.height(2.dp))
                                // The server's own price for this user, not a second formula that
                                // happens to agree with the ledger today (H158). No published price
                                // means no figure at all.
                                gift.userCoinsCost?.takeIf { it > 0 }?.let { price ->
                                    Text(
                                        text = "$price🪙",
                                        fontSize = 12.sp,
                                        color = AyerGold,
                                        fontWeight = FontWeight.Bold
                                    )
                                    if (price < gift.pointsCost) {
                                        Text(
                                            text = "${gift.pointsCost}",
                                            fontSize = 10.sp,
                                            color = Color.White.copy(alpha = 0.45f),
                                            textDecoration = androidx.compose.ui.text.style.TextDecoration.LineThrough
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(16.dp))
            }
        }
    }

    // User-facing Moderation Reporting Dialog
    if (showReportDialog) {
        LiveStreamReportDialog(
            streamId = stream.id,
            streamTitle = stream.title,
            hostName = stream.hostName,
            onSubmitReport = onSubmitReport,
            onDismiss = { showReportDialog = false }
        )
    }

    if (showEmergencyStopDialog) {
        AlertDialog(
            onDismissRequest = { showEmergencyStopDialog = false },
            title = { Text(stringResource(R.string.live_confirm_emergency_title), fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = stringResource(R.string.live_confirm_emergency_body),
                        fontSize = 13.sp
                    )
                    OutlinedTextField(
                        value = emergencyStopReason,
                        onValueChange = { emergencyStopReason = it },
                        label = { Text(stringResource(R.string.live_emergency_reason)) },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("emergency_stop_reason_input")
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        showEmergencyStopDialog = false
                        isStreaming = false
                        onEmergencyStop(emergencyStopReason.trim().ifBlank { context.getString(R.string.live_emergency_safety) })
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD50000)),
                    modifier = Modifier.testTag("confirm_emergency_stop_button")
                ) {
                    Text(stringResource(R.string.live_stop_now), color = Color.White, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showEmergencyStopDialog = false }) {
                    Text(stringResource(R.string.live_cancel))
                }
            }
        )
    }
}
