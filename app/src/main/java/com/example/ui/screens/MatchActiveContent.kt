package com.example.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import com.example.ui.components.Real3DGlobe
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AirplanemodeActive
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.CallEnd
import androidx.compose.material.icons.filled.Cameraswitch
import androidx.compose.material.icons.filled.Diamond
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.FlightLand
import androidx.compose.material.icons.filled.FlightTakeoff
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.LocationOn
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.Translate
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material.icons.filled.VolumeOff
import androidx.compose.material.icons.filled.Chat
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.res.stringResource
import com.example.R
import com.example.data.model.LiveStreamRoom
import com.example.data.model.MatchCandidate
import com.example.data.model.MatchChatType
import com.example.data.model.StreamMessage
import com.example.ui.AyerViewModel
import com.example.ui.MatchingStatus
import com.example.ui.components.AgeVerifiedBadge
import com.example.ui.components.CoinBalanceBadge
import com.example.ui.components.ConnectingRippleAnimation
import com.example.ui.components.ConnectingStatusBanner
import com.example.ui.components.ConnectingStatusBeacon
import com.example.ui.components.ConnectingWaveformFeedback
import com.example.ui.components.SmoothDropdownMenu
import com.example.ui.components.SmoothDropdownMenuItem
import com.example.ui.components.StreamRoomAmbientBackdrop
import com.example.ui.components.UserInitialAvatar
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.ui.draw.rotate
import com.example.ui.text.candidateHeadline
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerOutline
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.AyerSecondary
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.AyerSurfaceVariant
import com.example.ui.theme.HuhTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

/**
 * The translation switch does not say what it does, and it starts switched on. This is the shared
 * notice, compact for the overlays, and it appears without being asked for.
 */
@Composable
private fun TranslationDisclosureLine() {
    TranslationNoticeRow(compact = true, modifier = Modifier.padding(top = 4.dp))
}

@Composable
fun ActiveMatchVideoContent(
    candidate: MatchCandidate,
    chatMessages: List<StreamMessage>,
    isTranslationEnabled: Boolean,
    localVideoTrack: io.livekit.android.room.track.VideoTrack? = null,
    remoteVideoTrack: io.livekit.android.room.track.VideoTrack? = null,
    liveKitEngine: com.example.calls.CallLiveKitEngine? = null,
    onToggleMute: (Boolean) -> Unit = {},
    onSwitchCamera: (Boolean) -> Unit = {},
    onReportPartner: (String) -> Unit = {},
    onToggleTranslation: () -> Unit,
    onSkip: () -> Unit,
    onEnd: () -> Unit,
    onSendMessage: (String) -> Unit,
    onStartPrivateCall: (() -> Unit)? = null
) {
    var messageInput by remember { mutableStateOf("") }
    var isMuted by remember { mutableStateOf(false) }
    var isFrontCamera by remember { mutableStateOf(true) }

    val videoChatListState = rememberLazyListState()
    val coroutineScope = rememberCoroutineScope()

    val isVideoChatScrolledUp by remember {
        derivedStateOf {
            val total = videoChatListState.layoutInfo.totalItemsCount
            if (total <= 1) {
                false
            } else {
                val lastIdx = videoChatListState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                lastIdx < total - 1
            }
        }
    }

    var isFirstLoad by remember { mutableStateOf(true) }
    LaunchedEffect(chatMessages.size) {
        if (chatMessages.isNotEmpty()) {
            if (isFirstLoad) {
                videoChatListState.scrollToItem(chatMessages.size - 1)
                isFirstLoad = false
            } else if (!isVideoChatScrolledUp) {
                videoChatListState.animateScrollToItem(chatMessages.size - 1)
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize().background(Color(0xFF0A0614))) {
        // Real LiveKit Remote Partner Video Stream
        if (remoteVideoTrack != null && liveKitEngine != null) {
            LiveKitVideoRenderer(
                videoTrack = remoteVideoTrack,
                engine = liveKitEngine,
                modifier = Modifier.fillMaxSize(),
                isMirror = false
            )
        } else {
            Column(
                modifier = Modifier.align(Alignment.Center),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(text = "🎥", fontSize = 42.sp)
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = stringResource(R.string.match_waiting_stream, candidate.name),
                    color = Color.LightGray,
                    fontSize = 13.sp
                )
            }
        }

        // Gradient scrim for text readability
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            Color.Black.copy(alpha = 0.7f),
                            Color.Transparent,
                            Color.Black.copy(alpha = 0.85f)
                        ),
                        startY = 0f,
                        endY = 1800f
                    )
                )
        )

        // Top Info Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 16.dp, start = 16.dp, end = 16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = candidateHeadline(candidate.name, candidate.age),
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    // The match payload carries no verification state for the partner, so no
                    // badge: the chip is a claim, and there is nothing to base it on.
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = stringResource(R.string.match_video_meta, candidate.country, candidate.language),
                    fontSize = 12.sp,
                    color = Color(0xFFDDDDDD)
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                // WebRTC 1-on-1 Private Call Button
                if (onStartPrivateCall != null) {
                    Surface(
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .clickable { onStartPrivateCall() }
                            .testTag("match_private_webrtc_call_btn"),
                        color = AyerGold
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = Icons.Default.Videocam,
                                contentDescription = stringResource(R.string.match_private_call_webrtc),
                                tint = Color.Black,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = stringResource(R.string.match_private_call),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color.Black
                            )
                        }
                    }
                }

                // Translation Toggle Button
                Column(horizontalAlignment = Alignment.End) {
                    Surface(
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .clickable(onClick = onToggleTranslation),
                        color = if (isTranslationEnabled) AyerPrimary else AyerSurfaceElevated
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = Icons.Default.Translate,
                                contentDescription = stringResource(R.string.match_live_translation),
                                tint = Color.White,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = if (isTranslationEnabled) stringResource(R.string.match_translation_on) else stringResource(R.string.match_translation_off),
                                fontSize = 11.sp,
                                color = Color.White
                            )
                        }
                    }
                    TranslationDisclosureLine()
                }

                // Report & Block Partner button
                val reportPartnerLabel = stringResource(R.string.match_inappropriate_behavior)
                IconButton(
                    onClick = { onReportPartner(reportPartnerLabel) },
                    modifier = Modifier
                        .size(36.dp)
                        .background(Color.Red.copy(alpha = 0.3f), CircleShape)
                        .testTag("match_report_partner_button")
                ) {
                    Icon(
                        imageVector = Icons.Default.Flag,
                        contentDescription = stringResource(R.string.match_report_and_block),
                        tint = Color.White,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        }

        // Self-view PiP (Picture in Picture) in top right corner
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(top = 80.dp, end = 16.dp)
                .size(width = 100.dp, height = 140.dp)
                .clip(RoundedCornerShape(16.dp))
                .border(1.5.dp, AyerPrimary, RoundedCornerShape(16.dp))
                .background(Color(0xFF1E1035))
        ) {
            if (localVideoTrack != null && liveKitEngine != null) {
                LiveKitVideoRenderer(
                    videoTrack = localVideoTrack,
                    engine = liveKitEngine,
                    modifier = Modifier.fillMaxSize(),
                    isMirror = isFrontCamera
                )
            }
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = stringResource(R.string.match_your_camera),
                    fontSize = 10.sp,
                    color = Color.LightGray
                )
                if (localVideoTrack == null) {
                    Icon(
                        imageVector = Icons.Default.Videocam,
                        contentDescription = null,
                        tint = AyerCyan,
                        modifier = Modifier.size(32.dp)
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceEvenly
                ) {
                    Icon(
                        imageVector = Icons.Default.Cameraswitch,
                        contentDescription = stringResource(R.string.match_switch_camera),
                        tint = Color.White,
                        modifier = Modifier
                            .size(18.dp)
                            .clickable {
                                isFrontCamera = !isFrontCamera
                                onSwitchCamera(isFrontCamera)
                            }
                    )
                    Icon(
                        imageVector = if (isMuted) Icons.Default.MicOff else Icons.Default.Mic,
                        contentDescription = stringResource(R.string.match_mute_audio),
                        tint = if (isMuted) Color.Red else Color.White,
                        modifier = Modifier
                            .size(18.dp)
                            .clickable {
                                isMuted = !isMuted
                                onToggleMute(isMuted)
                            }
                    )
                }
            }
        }

        // Chat & Subtitles Overlay (bottom half)
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 20.dp)
        ) {
            // Live Chat Messages with instant translation, auto-scroll and jump-to-bottom
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(130.dp)
            ) {
                LazyColumn(
                    state = videoChatListState,
                    modifier = Modifier
                        .fillMaxSize()
                        .testTag("match_video_chat_list")
                ) {
                    items(chatMessages) { msg ->
                        Surface(
                            modifier = Modifier
                                .padding(vertical = 3.dp)
                                .clip(RoundedCornerShape(12.dp)),
                            color = Color.Black.copy(alpha = 0.55f)
                        ) {
                            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
                                Text(
                                    text = "${msg.senderName}: ${msg.originalText}",
                                    fontSize = 13.sp,
                                    color = Color.White,
                                    fontWeight = FontWeight.Medium
                                )
                                if (isTranslationEnabled && msg.translatedText != null) {
                                    Spacer(modifier = Modifier.height(2.dp))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            imageVector = Icons.Default.Translate,
                                            contentDescription = null,
                                            tint = AyerCyan,
                                            modifier = Modifier.size(12.dp)
                                        )
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text(
                                            text = msg.translatedText,
                                            fontSize = 12.sp,
                                            color = AyerCyan,
                                            fontWeight = FontWeight.SemiBold
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // 'Jump to bottom' button that appears when user scrolls up
                MatchChatJumpToBottomButton(
                    visible = isVideoChatScrolledUp,
                    onClick = {
                        coroutineScope.launch {
                            if (chatMessages.isNotEmpty()) {
                                videoChatListState.animateScrollToItem(chatMessages.size - 1)
                            }
                        }
                    },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 4.dp)
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Quick message input row
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = messageInput,
                    onValueChange = { messageInput = it },
                    placeholder = { Text(stringResource(R.string.match_type_translated_msg), fontSize = 12.sp, color = Color.Gray) },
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
                            onSendMessage(messageInput)
                            messageInput = ""
                        }
                    },
                    modifier = Modifier
                        .size(44.dp)
                        .background(AyerPrimary, CircleShape)
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.Send,
                        contentDescription = stringResource(R.string.match_send),
                        tint = Color.White,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Action Buttons Bar: End Call vs. Skip (تخطي ⏩)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                // End Call Button
                Button(
                    onClick = onEnd,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD32F2F)),
                    shape = RoundedCornerShape(24.dp),
                    modifier = Modifier.height(48.dp)
                ) {
                    Icon(imageVector = Icons.Default.CallEnd, contentDescription = stringResource(R.string.match_end_call))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.match_end))
                }

                // Skip to Next Match (تخطي)
                Button(
                    onClick = onSkip,
                    colors = ButtonDefaults.buttonColors(containerColor = AyerSecondary),
                    shape = RoundedCornerShape(24.dp),
                    modifier = Modifier
                        .height(48.dp)
                        .testTag("skip_match_button")
                ) {
                    Text(
                        text = stringResource(R.string.match_skip_new),
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp
                    )
                }
            }
        }
    }
}

/**
 * Dedicated Voice Match UI with pulsing sound waves around partner avatar,
 * microphone mute/unmute, loudspeaker toggle, and live voice translation overlay.
 */
@Composable
fun ActiveMatchVoiceContent(
    candidate: MatchCandidate,
    chatMessages: List<StreamMessage>,
    isTranslationEnabled: Boolean,
    onToggleTranslation: () -> Unit,
    onSkip: () -> Unit,
    onEnd: () -> Unit,
    onSendMessage: (String) -> Unit
) {
    var isMuted by remember { mutableStateOf(false) }
    var isSpeakerOn by remember { mutableStateOf(true) }
    var messageInput by remember { mutableStateOf("") }

    val voiceChatListState = rememberLazyListState()
    val voiceCoroutineScope = rememberCoroutineScope()

    val isVoiceChatScrolledUp by remember {
        derivedStateOf {
            val total = voiceChatListState.layoutInfo.totalItemsCount
            if (total <= 1) {
                false
            } else {
                val lastIdx = voiceChatListState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                lastIdx < total - 1
            }
        }
    }

    var isVoiceFirstLoad by remember { mutableStateOf(true) }
    LaunchedEffect(chatMessages.size) {
        if (chatMessages.isNotEmpty()) {
            if (isVoiceFirstLoad) {
                voiceChatListState.scrollToItem(chatMessages.size - 1)
                isVoiceFirstLoad = false
            } else if (!isVoiceChatScrolledUp) {
                voiceChatListState.animateScrollToItem(chatMessages.size - 1)
            }
        }
    }

    val infiniteTransition = rememberInfiniteTransition(label = "voice_waves")
    val waveScale1 by infiniteTransition.animateFloat(
        initialValue = 1f,
        targetValue = 1.35f,
        animationSpec = infiniteRepeatable(
            animation = tween(1200, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "wave1"
    )
    val waveScale2 by infiniteTransition.animateFloat(
        initialValue = 1.15f,
        targetValue = 1.6f,
        animationSpec = infiniteRepeatable(
            animation = tween(1500, delayMillis = 200, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "wave2"
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        Color(0xFF130A2B),
                        Color(0xFF0C071C),
                        Color(0xFF06030F)
                    )
                )
            )
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            // Top Bar
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = candidateHeadline(candidate.name, candidate.age),
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        // The match payload carries no verification state for the partner, so no
                    // badge: the chip is a claim, and there is nothing to base it on.
                    }
                    Text(
                        text = stringResource(R.string.match_voice_meta, candidate.country),
                        fontSize = 12.sp,
                        color = AyerCyan
                    )
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Column {
                        Surface(
                            modifier = Modifier
                                .clip(RoundedCornerShape(12.dp))
                                .clickable(onClick = onToggleTranslation),
                            color = if (isTranslationEnabled) AyerPrimary else AyerSurfaceElevated
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Translate,
                                    contentDescription = stringResource(R.string.match_voice_translation),
                                    tint = Color.White,
                                    modifier = Modifier.size(16.dp)
                                )
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(
                                    text = if (isTranslationEnabled) stringResource(R.string.match_translation_on) else stringResource(R.string.match_translation_off),
                                    fontSize = 11.sp,
                                    color = Color.White
                                )
                            }
                        }
                        TranslationDisclosureLine()
                    }

                    IconButton(
                        onClick = { /* Report */ },
                        modifier = Modifier
                            .size(36.dp)
                            .background(Color.Red.copy(alpha = 0.3f), CircleShape)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Flag,
                            contentDescription = stringResource(R.string.match_report),
                            tint = Color.White,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.weight(0.6f))

            // Center Stage: Pulsing Sound Waves Around Candidate Avatar
            Box(
                modifier = Modifier.size(220.dp),
                contentAlignment = Alignment.Center
            ) {
                // Outer Pulse Ring 2
                Box(
                    modifier = Modifier
                        .size(130.dp)
                        .graphicsLayer {
                            scaleX = waveScale2
                            scaleY = waveScale2
                            alpha = 0.25f
                        }
                        .background(AyerCyan, CircleShape)
                )
                // Outer Pulse Ring 1
                Box(
                    modifier = Modifier
                        .size(130.dp)
                        .graphicsLayer {
                            scaleX = waveScale1
                            scaleY = waveScale1
                            alpha = 0.45f
                        }
                        .background(AyerPrimary, CircleShape)
                )

                UserInitialAvatar(
                    name = candidate.name,
                    avatarResId = candidate.imageResId,
                    size = 120.dp,
                    borderWidth = 3.dp,
                    borderColor = AyerCyan,
                    fontSize = 38.sp
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            Surface(
                shape = RoundedCornerShape(16.dp),
                color = Color(0x991E1338),
                border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.4f))
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .background(Color(0xFF00E676), CircleShape)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = if (isMuted) stringResource(R.string.match_your_mic_muted) else stringResource(R.string.match_mic_active),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (isMuted) Color(0xFFFF5252) else Color.White
                    )
                }
            }

            // Audio Controls (Mute, Speaker)
            Spacer(modifier = Modifier.height(16.dp))
            Row(
                horizontalArrangement = Arrangement.spacedBy(20.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Mic Mute Button
                Surface(
                    shape = CircleShape,
                    color = if (isMuted) Color(0xFFD32F2F) else AyerSurfaceElevated,
                    border = BorderStroke(1.dp, if (isMuted) Color.Red else AyerCyan.copy(alpha = 0.5f)),
                    modifier = Modifier
                        .size(54.dp)
                        .clip(CircleShape)
                        .clickable { isMuted = !isMuted }
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = if (isMuted) Icons.Default.MicOff else Icons.Default.Mic,
                            contentDescription = stringResource(R.string.match_mute_mic),
                            tint = Color.White,
                            modifier = Modifier.size(24.dp)
                        )
                    }
                }

                // Speaker Button
                Surface(
                    shape = CircleShape,
                    color = if (isSpeakerOn) AyerPrimary else AyerSurfaceElevated,
                    border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.5f)),
                    modifier = Modifier
                        .size(54.dp)
                        .clip(CircleShape)
                        .clickable { isSpeakerOn = !isSpeakerOn }
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = if (isSpeakerOn) Icons.Default.VolumeUp else Icons.Default.VolumeOff,
                            contentDescription = stringResource(R.string.match_speaker),
                            tint = Color.White,
                            modifier = Modifier.size(24.dp)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.weight(1f))

            // Subtitle / text messages during call with Auto-Scroll & Jump to Bottom
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(95.dp)
            ) {
                LazyColumn(
                    state = voiceChatListState,
                    modifier = Modifier
                        .fillMaxSize()
                        .testTag("match_voice_chat_list")
                ) {
                    items(chatMessages) { msg ->
                        Surface(
                            modifier = Modifier
                                .padding(vertical = 2.dp)
                                .clip(RoundedCornerShape(10.dp)),
                            color = Color.Black.copy(alpha = 0.45f)
                        ) {
                            Text(
                                text = "${msg.senderName}: ${msg.originalText}",
                                fontSize = 12.sp,
                                color = Color.LightGray,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                            )
                        }
                    }
                }

                // 'Jump to bottom' button for voice call
                MatchChatJumpToBottomButton(
                    visible = isVoiceChatScrolledUp,
                    onClick = {
                        voiceCoroutineScope.launch {
                            if (chatMessages.isNotEmpty()) {
                                voiceChatListState.animateScrollToItem(chatMessages.size - 1)
                            }
                        }
                    },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 2.dp)
                )
            }

            Spacer(modifier = Modifier.height(6.dp))

            // Quick message input row
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = messageInput,
                    onValueChange = { messageInput = it },
                    placeholder = { Text(stringResource(R.string.match_type_msg_in_call), fontSize = 12.sp, color = Color.Gray) },
                    modifier = Modifier
                        .weight(1f)
                        .height(48.dp),
                    shape = RoundedCornerShape(24.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = Color(0x801A0E32),
                        unfocusedContainerColor = Color(0x801A0E32),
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
                            onSendMessage(messageInput)
                            messageInput = ""
                        }
                    },
                    modifier = Modifier
                        .size(44.dp)
                        .background(AyerPrimary, CircleShape)
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.Send,
                        contentDescription = stringResource(R.string.match_send),
                        tint = Color.White,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Action Buttons Bar: End Call vs. Skip (تخطي ⏩)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Button(
                    onClick = onEnd,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD32F2F)),
                    shape = RoundedCornerShape(24.dp),
                    modifier = Modifier.height(48.dp)
                ) {
                    Icon(imageVector = Icons.Default.CallEnd, contentDescription = stringResource(R.string.match_end_call))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.match_end_call))
                }

                Button(
                    onClick = onSkip,
                    colors = ButtonDefaults.buttonColors(containerColor = AyerSecondary),
                    shape = RoundedCornerShape(24.dp),
                    modifier = Modifier
                        .height(48.dp)
                        .testTag("skip_match_button")
                ) {
                    Text(
                        text = stringResource(R.string.match_skip_new),
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp
                    )
                }
            }
        }
    }
}

/**
 * Dedicated Text Match UI with full conversation chat stream, instant translations,
 * quick emoji reaction bar, and smooth navigation.
 */
@Composable
fun ActiveMatchTextContent(
    candidate: MatchCandidate,
    chatMessages: List<StreamMessage>,
    isTranslationEnabled: Boolean,
    onToggleTranslation: () -> Unit,
    onSkip: () -> Unit,
    onEnd: () -> Unit,
    onSendMessage: (String) -> Unit
) {
    var messageInput by remember { mutableStateOf("") }
    val quickEmojis = listOf("👋", "❤️", "😊", "🌹", "🔥", "✨")

    val chatListState = rememberLazyListState()
    val coroutineScope = rememberCoroutineScope()

    val isChatScrolledUp by remember {
        derivedStateOf {
            val total = chatListState.layoutInfo.totalItemsCount
            if (total <= 1) {
                false
            } else {
                val lastIdx = chatListState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                lastIdx < total - 1
            }
        }
    }

    var isFirstLoad by remember { mutableStateOf(true) }
    LaunchedEffect(chatMessages.size) {
        if (chatMessages.isNotEmpty()) {
            if (isFirstLoad) {
                chatListState.scrollToItem(chatMessages.size - 1)
                isFirstLoad = false
            } else if (!isChatScrolledUp) {
                chatListState.animateScrollToItem(chatMessages.size - 1)
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0A0518))
            .padding(16.dp)
    ) {
        // Top Bar
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = Color(0xFF160D2D),
            border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.3f)),
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    UserInitialAvatar(
                        name = candidate.name,
                        avatarResId = candidate.imageResId,
                        size = 44.dp,
                        borderWidth = 1.5.dp,
                        borderColor = AyerCyan,
                        fontSize = 16.sp
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = candidateHeadline(candidate.name, candidate.age),
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color.White
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            // The match payload carries no verification state for the partner, so no
                    // badge: the chip is a claim, and there is nothing to base it on.
                        }
                        Text(
                            text = stringResource(R.string.match_text_meta, candidate.country),
                            fontSize = 11.sp,
                            color = AyerCyan
                        )
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Column {
                        Surface(
                            modifier = Modifier
                                .clip(RoundedCornerShape(12.dp))
                                .clickable(onClick = onToggleTranslation),
                            color = if (isTranslationEnabled) AyerPrimary else AyerSurfaceElevated
                        ) {
                            Text(
                                text = if (isTranslationEnabled) stringResource(R.string.match_translation_on) else stringResource(R.string.match_translation_off),
                                fontSize = 10.sp,
                                color = Color.White,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 5.dp)
                            )
                        }
                        TranslationDisclosureLine()
                    }

                    IconButton(
                        onClick = onEnd,
                        modifier = Modifier
                            .size(34.dp)
                            .background(Color(0xFFD32F2F).copy(alpha = 0.8f), CircleShape)
                    ) {
                        Icon(
                            imageVector = Icons.Default.CallEnd,
                            contentDescription = stringResource(R.string.match_end),
                            tint = Color.White,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        // Chat Stream with Auto-Scroll and Jump to Bottom Button
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            LazyColumn(
                state = chatListState,
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("match_chat_messages_list")
            ) {
                items(chatMessages) { msg ->
                    val isMe = msg.senderName.contains(stringResource(R.string.match_you)) || msg.senderName.contains("You")
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp),
                        horizontalArrangement = if (isMe) Arrangement.End else Arrangement.Start
                    ) {
                        Surface(
                            shape = RoundedCornerShape(
                                topStart = 14.dp,
                                topEnd = 14.dp,
                                bottomStart = if (isMe) 14.dp else 2.dp,
                                bottomEnd = if (isMe) 2.dp else 14.dp
                            ),
                            color = if (isMe) AyerPrimary.copy(alpha = 0.9f) else Color(0xFF1E1338),
                            border = BorderStroke(
                                0.5.dp,
                                if (isMe) AyerCyan.copy(alpha = 0.5f) else Color.White.copy(alpha = 0.15f)
                            )
                        ) {
                            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                                Text(
                                    text = msg.originalText,
                                    fontSize = 13.sp,
                                    color = Color.White,
                                    fontWeight = FontWeight.Normal
                                )
                                if (isTranslationEnabled && msg.translatedText != null) {
                                    Spacer(modifier = Modifier.height(3.dp))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            imageVector = Icons.Default.Translate,
                                            contentDescription = null,
                                            tint = AyerGold,
                                            modifier = Modifier.size(11.dp)
                                        )
                                        Spacer(modifier = Modifier.width(3.dp))
                                        Text(
                                            text = msg.translatedText,
                                            fontSize = 11.sp,
                                            color = AyerGold,
                                            fontWeight = FontWeight.SemiBold
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 'Jump to bottom' button that appears when user scrolls up
            MatchChatJumpToBottomButton(
                visible = isChatScrolledUp,
                onClick = {
                    coroutineScope.launch {
                        if (chatMessages.isNotEmpty()) {
                            chatListState.animateScrollToItem(chatMessages.size - 1)
                        }
                    }
                },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 6.dp)
            )
        }

        // Quick Emoji Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceEvenly
        ) {
            quickEmojis.forEach { emoji ->
                Surface(
                    shape = CircleShape,
                    color = Color(0xFF1A1133),
                    border = BorderStroke(0.5.dp, Color.White.copy(alpha = 0.2f)),
                    modifier = Modifier
                        .size(36.dp)
                        .clickable { onSendMessage(emoji) }
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(text = emoji, fontSize = 16.sp)
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(6.dp))

        // Message Input Row
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedTextField(
                value = messageInput,
                onValueChange = { messageInput = it },
                placeholder = { Text(stringResource(R.string.match_type_instant_msg), fontSize = 12.sp, color = Color.Gray) },
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp),
                shape = RoundedCornerShape(24.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = Color(0xFF180E30),
                    unfocusedContainerColor = Color(0xFF180E30),
                    focusedBorderColor = AyerCyan,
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
                        val input = messageInput
                        messageInput = ""
                        onSendMessage(input)
                        coroutineScope.launch {
                            kotlinx.coroutines.delay(50)
                            if (chatMessages.isNotEmpty()) {
                                chatListState.animateScrollToItem(chatMessages.size - 1)
                            }
                        }
                    }
                },
                modifier = Modifier
                    .size(44.dp)
                    .background(AyerPrimary, CircleShape)
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Filled.Send,
                    contentDescription = stringResource(R.string.match_send),
                    tint = Color.White,
                    modifier = Modifier.size(18.dp)
                )
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        // Skip to Next Match Button
        Button(
            onClick = onSkip,
            colors = ButtonDefaults.buttonColors(containerColor = AyerSecondary),
            shape = RoundedCornerShape(24.dp),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .testTag("skip_match_button")
        ) {
            Text(
                text = stringResource(R.string.match_skip_new_partner),
                fontWeight = FontWeight.Bold,
                fontSize = 14.sp
            )
        }
    }
}

@Composable
private fun MatchChatJumpToBottomButton(
    visible: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    androidx.compose.animation.AnimatedVisibility(
        visible = visible,
        enter = fadeIn() + slideInVertically(initialOffsetY = { it }),
        exit = fadeOut() + slideOutVertically(targetOffsetY = { it }),
        modifier = modifier
    ) {
        Surface(
            onClick = onClick,
            modifier = Modifier.testTag("match_jump_to_bottom_button"),
            shape = RoundedCornerShape(20.dp),
            color = AyerSurfaceElevated.copy(alpha = 0.95f),
            border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.7f)),
            shadowElevation = 6.dp
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.KeyboardArrowDown,
                    contentDescription = stringResource(R.string.match_jump_latest),
                    tint = AyerCyan,
                    modifier = Modifier.size(16.dp)
                )
                Text(
                    text = stringResource(R.string.match_latest_messages),
                    color = Color.White,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        }
    }
}
