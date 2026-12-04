package com.example.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.CallMissed
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.PersonRemove
import androidx.compose.material.icons.filled.PhoneCallback
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Report
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.Translate
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import com.example.R
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import com.example.data.model.FriendItem
import com.example.data.model.PrivateChatMessage
import com.example.ui.AyerViewModel
import com.example.ui.components.SmoothDropdownMenu
import com.example.ui.components.SmoothDropdownMenuItem
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.HuhTheme
import com.example.util.MediaImageHelper
import com.example.util.VoiceAudioHelper
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PrivateChatScreen(
    friend: FriendItem,
    viewModel: AyerViewModel,
    messages: List<PrivateChatMessage>,
    onBack: () -> Unit
) {
    BackHandler(onBack = onBack)

    val featureFlags by viewModel.featureFlags.collectAsStateWithLifecycle()
    val isDark = HuhTheme.colors.isDark
    var textInput by remember { mutableStateOf("") }
    var selectedTextColor by remember { mutableStateOf(if (isDark) "#FFFFFF" else "#0F172A") }
    var selectedBgColor by remember { mutableStateOf(if (isDark) "#1E1B2E" else "#F1F5F9") }
    var chatWallpaperColor by remember(isDark) {
        mutableStateOf(if (isDark) Color(0xFF07040E) else Color(0xFFF8FAFC))
    }
    var showWallpaperDialog by remember { mutableStateOf(false) }
    var showMediaSendDialog by remember { mutableStateOf(false) }
    var showOptionsMenu by remember { mutableStateOf(false) }
    var showReportBottomSheet by remember { mutableStateOf(false) }
    var isRecordingVoice by remember { mutableStateOf(false) }
    var recordingSeconds by remember { mutableIntStateOf(0) }
    var playingVoiceMsgId by remember { mutableStateOf<String?>(null) }

    val context = LocalContext.current
    val voiceHelper = remember(context) { VoiceAudioHelper(context) }

    val recordAudioLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            voiceHelper.startRecording()
                .onSuccess { isRecordingVoice = true }
                .onFailure { err ->
                    Toast.makeText(context, err.message ?: context.getString(R.string.pchat_record_start_failed), Toast.LENGTH_SHORT).show()
                }
        } else {
            Toast.makeText(context, context.getString(R.string.pchat_mic_permission_needed), Toast.LENGTH_SHORT).show()
        }
    }

    LaunchedEffect(isRecordingVoice) {
        if (isRecordingVoice) {
            recordingSeconds = 0
            while (isRecordingVoice) {
                delay(1000L)
                recordingSeconds += 1
            }
        }
    }

    DisposableEffect(Unit) {
        val activity = com.example.util.SecurityUtils.findActivity(context)
        com.example.util.SecurityUtils.setScreenCaptureProtection(activity, true)
        onDispose {
            com.example.util.SecurityUtils.setScreenCaptureProtection(activity, false)
            voiceHelper.release()
        }
    }
    val listState = rememberLazyListState()
    val coroutineScope = rememberCoroutineScope()
    val currentUserUid = remember(viewModel) { viewModel.currentUserUid() }

    // Derived state: tracks whether the user has scrolled up away from the bottom
    val isScrolledUp by remember {
        derivedStateOf {
            val totalItems = listState.layoutInfo.totalItemsCount
            if (totalItems <= 1) {
                false
            } else {
                val lastVisibleIndex = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                lastVisibleIndex < totalItems - 1
            }
        }
    }

    // Auto-scroll feature: keeps the latest messages in view
    var isFirstLoad by remember { mutableStateOf(true) }
    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            if (isFirstLoad) {
                listState.scrollToItem(messages.size - 1)
                isFirstLoad = false
            } else if (!isScrolledUp) {
                listState.animateScrollToItem(messages.size - 1)
            }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Row(
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(CircleShape)
                                .background(Brush.linearGradient(listOf(HuhTheme.colors.primary, HuhTheme.colors.secondary))),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = friend.name.take(1),
                                color = Color.White,
                                fontWeight = FontWeight.Bold,
                                fontSize = 16.sp
                            )
                        }
                        Spacer(modifier = Modifier.width(10.dp))
                        Column {
                            Text(
                                text = friend.name,
                                color = HuhTheme.colors.textPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 15.sp
                            )
                            Text(
                                text = if (friend.isOnline) stringResource(R.string.pchat_online_encrypted) else stringResource(R.string.pchat_offline),
                                color = HuhTheme.colors.tertiary,
                                fontSize = 11.sp
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.pchat_back),
                            tint = HuhTheme.colors.textPrimary
                        )
                    }
                },
                actions = {
                    // Voice Call Button
                    IconButton(onClick = { viewModel.startCallWithFriend(friend, isVideo = false) }) {
                        Icon(
                            imageVector = Icons.Default.Call,
                            contentDescription = stringResource(R.string.pchat_voice_call),
                            tint = HuhTheme.colors.primary
                        )
                    }

                    // Video Call Button
                    IconButton(onClick = { viewModel.startCallWithFriend(friend, isVideo = true) }) {
                        Icon(
                            imageVector = Icons.Default.Videocam,
                            contentDescription = stringResource(R.string.pchat_video_call),
                            tint = HuhTheme.colors.gold
                        )
                    }

                    // Options Menu
                    IconButton(onClick = { showOptionsMenu = true }) {
                        Icon(
                            imageVector = Icons.Default.MoreVert,
                            contentDescription = stringResource(R.string.pchat_friendship_settings),
                            tint = HuhTheme.colors.textPrimary
                        )
                    }

                    SmoothDropdownMenu(
                        expanded = showOptionsMenu,
                        onDismissRequest = { showOptionsMenu = false },
                        containerColor = HuhTheme.colors.surfaceElevated,
                        borderColor = HuhTheme.colors.outline.copy(alpha = 0.5f),
                        minWidth = 200.dp
                    ) {
                        SmoothDropdownMenuItem(
                            text = { Text(stringResource(R.string.pchat_customize_background), color = HuhTheme.colors.textPrimary, fontSize = 13.sp) },
                            leadingIcon = { Icon(Icons.Default.Palette, null, tint = HuhTheme.colors.primary, modifier = Modifier.size(18.dp)) },
                            onClick = {
                                showOptionsMenu = false
                                showWallpaperDialog = true
                            }
                        )
                        SmoothDropdownMenuItem(
                            text = { Text(stringResource(R.string.pchat_clear_history), color = HuhTheme.colors.textPrimary, fontSize = 13.sp) },
                            leadingIcon = { Icon(Icons.Default.DeleteSweep, null, tint = HuhTheme.colors.gold, modifier = Modifier.size(18.dp)) },
                            onClick = {
                                showOptionsMenu = false
                                viewModel.clearChatHistory(friend.id)
                            }
                        )
                        SmoothDropdownMenuItem(
                            text = { Text(stringResource(R.string.pchat_report_user), color = Color(0xFFFACC15), fontSize = 13.sp) },
                            leadingIcon = { Icon(Icons.Default.Report, null, tint = Color(0xFFFACC15), modifier = Modifier.size(18.dp)) },
                            onClick = {
                                showOptionsMenu = false
                                showReportBottomSheet = true
                            }
                        )
                        SmoothDropdownMenuItem(
                            text = { Text(stringResource(R.string.pchat_unfriend), color = HuhTheme.colors.textPrimary, fontSize = 13.sp) },
                            leadingIcon = { Icon(Icons.Default.PersonRemove, null, tint = HuhTheme.colors.textSecondary, modifier = Modifier.size(18.dp)) },
                            onClick = {
                                showOptionsMenu = false
                                viewModel.unfriend(friend.id)
                                onBack()
                            }
                        )
                        SmoothDropdownMenuItem(
                            text = { Text(stringResource(R.string.pchat_block_user), color = HuhTheme.colors.error, fontSize = 13.sp, fontWeight = FontWeight.Bold) },
                            leadingIcon = { Icon(Icons.Default.Block, null, tint = HuhTheme.colors.error, modifier = Modifier.size(18.dp)) },
                            onClick = {
                                showOptionsMenu = false
                                viewModel.blockFriend(friend.id)
                                onBack()
                            }
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = HuhTheme.colors.surface
                )
            )
        },
        containerColor = chatWallpaperColor
    ) { paddingVals ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingVals)
        ) {
            // Chat Messages List with Auto-Scroll & Jump to Bottom feature
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) {
                LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 14.dp)
                        .testTag("chat_messages_list"),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    items(messages, key = { it.id }) { msg ->
                        if (msg.callLogRecordId != null) {
                            PrivateChatCallLogCard(
                                message = msg,
                                onCallBack = {
                                    viewModel.startCallWithFriend(friend, isVideo = msg.callLogIsVideo)
                                }
                            )
                        } else {
                            ChatMessageBubble(
                                message = msg,
                                currentUserUid = currentUserUid,
                                isPlayingVoice = playingVoiceMsgId == msg.id,
                                onToggleVoicePlay = {
                                    voiceHelper.togglePlayback(
                                        messageId = msg.id,
                                        filePath = msg.voiceFilePath,
                                        base64Audio = msg.voiceAudioBase64,
                                        onPlaybackStarted = { playingVoiceMsgId = msg.id },
                                        onPlaybackStopped = {
                                            if (playingVoiceMsgId == msg.id) {
                                                playingVoiceMsgId = null
                                            }
                                        },
                                        onError = { errMsg ->
                                            Toast.makeText(context, errMsg, Toast.LENGTH_SHORT).show()
                                        }
                                    )
                                },
                                onTranslate = { textToTranslate ->
                                    viewModel.translatePrivateMessage(friend.id, msg.id, textToTranslate)
                                },
                                paidMediaEnabled = featureFlags.paidMediaEnabled,
                                onUnlock = { stage ->
                                    viewModel.unlockMediaMessage(friend.id, msg.id, msg.mediaPriceCoins, stage)
                                },
                                loadUnlockProgress = {
                                    viewModel.paidMediaUnlockProgress(friend.id, msg.id)
                                },
                                // The bubble itself shows this only to the recipient.
                                onReportMedia = { viewModel.reportPaidMediaMessage(friend.id, friend.name, msg.id) }
                            )
                        }
                    }
                }

                // 'Jump to bottom' button that appears when the user scrolls up
                PrivateChatJumpToBottomButton(
                    visible = isScrolledUp,
                    onClick = {
                        coroutineScope.launch {
                            if (messages.isNotEmpty()) {
                                listState.animateScrollToItem(messages.size - 1)
                            }
                        }
                    },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 12.dp)
                )
            }

            // Hardware Voice Recording indicator if active
            if (isRecordingVoice) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    color = HuhTheme.colors.surfaceVariant
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.Mic, null, tint = HuhTheme.colors.error)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = stringResource(R.string.pchat_recording_timer, recordingSeconds / 60, recordingSeconds % 60),
                                color = HuhTheme.colors.textPrimary,
                                fontWeight = FontWeight.Bold
                            )
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(
                                onClick = {
                                    voiceHelper.cancelRecording()
                                    isRecordingVoice = false
                                }
                            ) {
                                Text(stringResource(R.string.pchat_cancel), color = HuhTheme.colors.error)
                            }
                            Button(
                                onClick = {
                                    isRecordingVoice = false
                                    voiceHelper.stopRecordingAndSave()
                                        .onSuccess { clip ->
                                            viewModel.sendVoiceMessage(
                                                friendId = friend.id,
                                                durationSec = clip.durationSeconds,
                                                voiceFilePath = clip.filePath,
                                                voiceAudioBase64 = clip.base64Audio
                                            )
                                        }
                                        .onFailure { err ->
                                            Toast.makeText(context, err.message ?: context.getString(R.string.pchat_voice_save_failed), Toast.LENGTH_SHORT).show()
                                        }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.success)
                            ) {
                                Text(stringResource(R.string.pchat_send), color = Color.White)
                            }
                        }
                    }
                }
            }

            // Message Customization & Input Bar
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = HuhTheme.colors.surface,
                shadowElevation = 8.dp
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(8.dp)
                ) {
                    // Bubble Color Customizer Row
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(stringResource(R.string.pchat_font_label), color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                        listOf("#FFFFFF", "#FACC15", "#38BDF8", "#F43F5E", "#10B981").forEach { hex ->
                            Box(
                                modifier = Modifier
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(Color(android.graphics.Color.parseColor(hex)))
                                    .clickable { selectedTextColor = hex }
                                    .border(
                                        width = if (selectedTextColor == hex) 2.dp else 0.dp,
                                        color = HuhTheme.colors.primary,
                                        shape = CircleShape
                                    )
                            )
                        }

                        Spacer(modifier = Modifier.width(6.dp))

                        Text(stringResource(R.string.pchat_bubble_label), color = HuhTheme.colors.textSecondary, fontSize = 11.sp)
                        listOf("#1E1B2E", "#3B82F6", "#4C1D95", "#065F46", "#831843").forEach { hex ->
                            Box(
                                modifier = Modifier
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(Color(android.graphics.Color.parseColor(hex)))
                                    .clickable { selectedBgColor = hex }
                                    .border(
                                        width = if (selectedBgColor == hex) 2.dp else 0.dp,
                                        color = HuhTheme.colors.primary,
                                        shape = CircleShape
                                    )
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(6.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        // Media Locked Button (enabled only when paidMediaEnabled feature flag is active)
                        if (featureFlags.paidMediaEnabled) {
                            IconButton(
                                onClick = { showMediaSendDialog = true },
                                modifier = Modifier
                                    .size(40.dp)
                                    .background(HuhTheme.colors.gold.copy(alpha = 0.15f), CircleShape)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Image,
                                    contentDescription = stringResource(R.string.pchat_send_locked_image),
                                    tint = HuhTheme.colors.gold,
                                    modifier = Modifier.size(20.dp)
                                )
                            }

                            Spacer(modifier = Modifier.width(4.dp))
                        }

                        // Voice Message Button (Hardware Microphone)
                        IconButton(
                            onClick = {
                                if (!isRecordingVoice) {
                                    val granted = ContextCompat.checkSelfPermission(
                                        context,
                                        Manifest.permission.RECORD_AUDIO
                                    ) == PackageManager.PERMISSION_GRANTED
                                    if (granted) {
                                        voiceHelper.startRecording()
                                            .onSuccess { isRecordingVoice = true }
                                            .onFailure { err ->
                                                Toast.makeText(context, err.message ?: context.getString(R.string.pchat_record_start_failed), Toast.LENGTH_SHORT).show()
                                            }
                                    } else {
                                        recordAudioLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                    }
                                }
                            },
                            modifier = Modifier
                                .size(40.dp)
                                .background(HuhTheme.colors.tertiary.copy(alpha = 0.15f), CircleShape)
                        ) {
                            Icon(
                                imageVector = Icons.Default.Mic,
                                contentDescription = stringResource(R.string.pchat_voice_note),
                                tint = HuhTheme.colors.tertiary,
                                modifier = Modifier.size(20.dp)
                            )
                        }

                        Spacer(modifier = Modifier.width(6.dp))

                        OutlinedTextField(
                            value = textInput,
                            onValueChange = { textInput = it },
                            placeholder = { Text(stringResource(R.string.pchat_type_message), color = HuhTheme.colors.textSecondary) },
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(24.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = HuhTheme.colors.primary,
                                unfocusedBorderColor = HuhTheme.colors.outline,
                                focusedTextColor = HuhTheme.colors.textPrimary,
                                unfocusedTextColor = HuhTheme.colors.textPrimary
                            ),
                            maxLines = 3
                        )

                        Spacer(modifier = Modifier.width(8.dp))

                        IconButton(
                            onClick = {
                                if (textInput.isNotBlank()) {
                                    val currentText = textInput
                                    textInput = ""
                                    viewModel.sendPrivateTextMessage(
                                        friendId = friend.id,
                                        text = currentText,
                                        textColor = selectedTextColor,
                                        bgColor = selectedBgColor
                                    )
                                    coroutineScope.launch {
                                        delay(60)
                                        if (messages.isNotEmpty()) {
                                            listState.animateScrollToItem(messages.size - 1)
                                        }
                                    }
                                }
                            },
                            modifier = Modifier
                                .size(46.dp)
                                .background(
                                    Brush.linearGradient(listOf(HuhTheme.colors.primary, HuhTheme.colors.secondary)),
                                    CircleShape
                                )
                        ) {
                            Icon(
                                imageVector = Icons.Default.Send,
                                contentDescription = stringResource(R.string.pchat_send),
                                tint = Color.White,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                    }
                }
            }
        }
    }

    if (showMediaSendDialog) {
        SendPaidMediaDialog(
            onDismiss = { showMediaSendDialog = false },
            onSend = { mediaUri, price ->
                viewModel.sendPrivateMediaMessage(
                    friendId = friend.id,
                    mediaUri = mediaUri,
                    priceCoins = price
                )
                showMediaSendDialog = false
            },
            videoEnabled = featureFlags.paidVideoEnabled,
            onSendVideo = { videoUri, price ->
                viewModel.sendPrivateVideoMessage(friend.id, videoUri, price)
                showMediaSendDialog = false
            }
        )
    }

    if (showReportBottomSheet) {
        ReportUserBottomSheet(
            targetUserId = friend.id,
            targetUserName = friend.name,
            onDismiss = { showReportBottomSheet = false },
            onSubmitReport = { reason, details ->
                showReportBottomSheet = false
                viewModel.submitUserReport(
                    targetUserId = friend.id,
                    targetUserName = friend.name,
                    reason = reason,
                    details = details
                )
            }
        )
    }

    if (showWallpaperDialog) {
        AlertDialog(
            onDismissRequest = { showWallpaperDialog = false },
            title = { Text(stringResource(R.string.pchat_customize_background), color = Color.White) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.pchat_background_pick), color = Color.Gray, fontSize = 13.sp)
                    Spacer(modifier = Modifier.height(4.dp))

                    listOf(
                        stringResource(R.string.pchat_theme_obsidian) to Color(0xFF07040E),
                        stringResource(R.string.pchat_theme_royal_navy) to Color(0xFF0D1B2A),
                        stringResource(R.string.pchat_theme_velvet_night) to Color(0xFF180D2B),
                        stringResource(R.string.pchat_theme_emerald_dark) to Color(0xFF051A14)
                    ).forEach { (name, color) ->
                        Button(
                            onClick = {
                                chatWallpaperColor = color
                                showWallpaperDialog = false
                            },
                            modifier = Modifier.fillMaxWidth(),
                            colors = ButtonDefaults.buttonColors(containerColor = color),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.5f))
                        ) {
                            Text(name, color = Color.White, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showWallpaperDialog = false }) {
                    Text(stringResource(R.string.pchat_close), color = AyerCyan)
                }
            },
            containerColor = Color(0xFF160F2C)
        )
    }
}

@Composable
fun ChatMessageBubble(
    message: PrivateChatMessage,
    currentUserUid: String = "",
    isPlayingVoice: Boolean = false,
    onToggleVoicePlay: () -> Unit = {},
    onTranslate: (String) -> Unit = {},
    paidMediaEnabled: Boolean = false,
    // stage 1..4 unlocks one paid slice; null unlocks everything still locked
    onUnlock: (Int?) -> Unit,
    loadUnlockProgress: (suspend () -> Float?)? = null,
    onReportMedia: (() -> Unit)? = null
) {
    val isMe = message.senderId == "me" ||
        (currentUserUid.isNotBlank() && message.senderId == currentUserUid)

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isMe) Arrangement.End else Arrangement.Start
    ) {
        Card(
            modifier = Modifier.width(275.dp),
            shape = RoundedCornerShape(16.dp),
            colors = CardDefaults.cardColors(
                containerColor = try {
                    Color(android.graphics.Color.parseColor(message.bgColorHex))
                } catch (_: Exception) {
                    Color(0xFF1E1B2E)
                }
            )
        ) {
            Column(
                modifier = Modifier.padding(12.dp)
            ) {
                if (message.isVoiceMessage) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        IconButton(
                            onClick = onToggleVoicePlay,
                            modifier = Modifier
                                .size(38.dp)
                                .background(AyerCyan, CircleShape)
                        ) {
                            Icon(
                                imageVector = if (isPlayingVoice) Icons.Default.Stop else Icons.Default.PlayArrow,
                                contentDescription = if (isPlayingVoice) stringResource(R.string.pchat_stop) else stringResource(R.string.pchat_play),
                                tint = Color.Black
                            )
                        }
                        Column {
                            Text(
                                text = stringResource(R.string.pchat_voice_message_aac),
                                color = Color.White,
                                fontWeight = FontWeight.Bold,
                                fontSize = 13.sp
                            )
                            Text(
                                text = if (isPlayingVoice) stringResource(R.string.pchat_playing) else stringResource(R.string.pchat_voice_duration, message.voiceDurationSeconds),
                                color = AyerCyan,
                                fontSize = 11.sp
                            )
                        }
                    }
                } else if (message.text != null) {
                    Text(
                        text = message.text,
                        color = try {
                            Color(android.graphics.Color.parseColor(message.textColorHex))
                        } catch (_: Exception) {
                            Color.White
                        },
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Medium
                    )

                    if (!message.translatedText.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = Color.Black.copy(alpha = 0.28f),
                            border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.4f))
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Translate,
                                    contentDescription = null,
                                    tint = AyerCyan,
                                    modifier = Modifier.size(13.dp)
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = message.translatedText,
                                    color = Color(0xFFE0F7FA),
                                    fontSize = 12.sp
                                )
                            }
                        }
                    } else {
                        Spacer(modifier = Modifier.height(4.dp))
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { onTranslate(message.text) }
                                .padding(horizontal = 4.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = Icons.Default.Translate,
                                contentDescription = stringResource(R.string.pchat_ai_translate),
                                tint = AyerCyan.copy(alpha = 0.85f),
                                modifier = Modifier.size(13.dp)
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(
                                text = stringResource(R.string.pchat_live_translation),
                                color = AyerCyan.copy(alpha = 0.85f),
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }
                }

                val mediaModel: Any? = MediaImageHelper.toCoilModel(message.mediaUri, message.mediaResId)
                // A paid image is withheld from the buyer until the server charges them:
                // the message carries only the price, so the bubble must still render.
                val paidLocked = !isMe && !message.isUnlocked && message.mediaPriceCoins > 0
                if (message.mediaKind == "video" && !message.mediaRemovedByModeration) {
                    Spacer(modifier = Modifier.height(6.dp))
                    PaidVideoBubble(
                        message = message,
                        isMe = isMe,
                        paidMediaEnabled = paidMediaEnabled,
                        onUnlock = { stage -> onUnlock(stage) },
                        loadUnlockProgress = loadUnlockProgress
                    )
                } else if (message.mediaRemovedByModeration) {
                    // Moderation took this image down; nobody sees a dead image.
                    Spacer(modifier = Modifier.height(6.dp))
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(60.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(Color(0xFF2A2438)),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = "تم حذف هذا المحتوى بواسطة الإشراف 🛡️",
                            color = Color.White.copy(alpha = 0.8f),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                } else if (mediaModel != null || paidLocked) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(180.dp)
                            .clip(RoundedCornerShape(12.dp))
                    ) {
                        // Wiping reveals the image in four paid stages: every quarter of
                        // the wipe charges that slice of the price and the server delivers
                        // a sharper tier. A partial reveal stays paid for and resumes.
                        var scratchProgress by remember { mutableStateOf(0f) }
                        var lastRequestedStage by remember { mutableStateOf(0) }
                        if (!message.isUnlocked && !isMe) {
                            LaunchedEffect(message.id) {
                                if (loadUnlockProgress != null) {
                                    loadUnlockProgress()?.let { paid ->
                                        if (paid > scratchProgress) {
                                            scratchProgress = paid
                                            lastRequestedStage = (paid * 4).toInt()
                                        }
                                    }
                                }
                            }
                        }
                        if (message.isUnlocked || isMe) {
                            AsyncImage(
                                model = mediaModel,
                                contentDescription = if (isMe) stringResource(R.string.pchat_image_sent) else stringResource(R.string.pchat_image_revealed),
                                modifier = Modifier.fillMaxSize(),
                                contentScale = ContentScale.Crop
                            )
                        } else {
                            Box(modifier = Modifier.fillMaxSize()) {
                                if (mediaModel != null) {
                                    AsyncImage(
                                        model = mediaModel,
                                        contentDescription = stringResource(R.string.pchat_image_locked),
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .blur((22 * (1f - scratchProgress)).coerceAtLeast(1f).dp),
                                        contentScale = ContentScale.Crop
                                    )
                                } else {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .background(Color(0xFF2A2438))
                                    )
                                }

                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(Color.Black.copy(alpha = 0.65f * (1f - scratchProgress * 0.75f)))
                                        .pointerInput(paidMediaEnabled) {
                                            if (paidMediaEnabled) {
                                                detectDragGestures { change, _ ->
                                                    change.consume()
                                                    scratchProgress = (scratchProgress + 0.05f).coerceAtMost(1f)
                                                    val stage = (scratchProgress * 4).toInt().coerceIn(1, 4)
                                                    if (scratchProgress >= stage * 0.25f && stage > lastRequestedStage && !message.isUnlocked) {
                                                        lastRequestedStage = stage
                                                        onUnlock(stage)
                                                    }
                                                }
                                            }
                                        },
                                    contentAlignment = Alignment.Center
                                ) {
                                    Column(
                                        horizontalAlignment = Alignment.CenterHorizontally
                                    ) {
                                        Text(
                                            text = stringResource(R.string.pchat_private_image_locked),
                                            color = Color.White,
                                            fontWeight = FontWeight.Bold,
                                            fontSize = 14.sp
                                        )
                                        Spacer(modifier = Modifier.height(4.dp))
                                        Text(
                                            text = if (paidMediaEnabled) stringResource(R.string.pchat_unlock_cost, message.mediaPriceCoins)
                                            else stringResource(R.string.pchat_paid_media_paused),
                                            color = AyerGold,
                                            fontWeight = FontWeight.SemiBold,
                                            fontSize = 12.sp
                                        )
                                        Spacer(modifier = Modifier.height(8.dp))
                                        Button(
                                            onClick = { onUnlock(null) },
                                            enabled = paidMediaEnabled,
                                            colors = ButtonDefaults.buttonColors(containerColor = AyerGold),
                                            shape = RoundedCornerShape(12.dp)
                                        ) {
                                            Text(
                                                text = if (paidMediaEnabled) stringResource(R.string.pchat_swipe_to_open) else stringResource(R.string.pchat_paused),
                                                color = Color.Black,
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Bold
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if (!isMe && message.mediaPriceCoins > 0 && !message.mediaRemovedByModeration && onReportMedia != null) {
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = "إبلاغ 🚩",
                        color = Color.White.copy(alpha = 0.45f),
                        fontSize = 10.sp,
                        modifier = Modifier
                            .align(Alignment.End)
                            .clickable { onReportMedia() }
                    )
                }
            }
        }
    }
}

@Composable
fun SendPaidMediaDialog(
    onDismiss: () -> Unit,
    onSend: (mediaUri: String, priceCoins: Int) -> Unit,
    videoEnabled: Boolean = false,
    onSendVideo: ((videoUri: android.net.Uri, priceCoins: Int) -> Unit)? = null
) {
    var selectedVideoUri by remember { mutableStateOf<android.net.Uri?>(null) }
    val videoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri -> selectedVideoUri = uri }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var priceStr by remember { mutableStateOf("50") }
    var selectedMediaUri by remember { mutableStateOf<String?>(null) }
    var isEncoding by remember { mutableStateOf(false) }
    var mediaError by remember { mutableStateOf<String?>(null) }

    val photoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        selectedMediaUri = uri?.toString()
        mediaError = null
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.pchat_send_private_image), color = HuhTheme.colors.textPrimary) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    stringResource(R.string.pchat_pick_image_hint),
                    color = HuhTheme.colors.textSecondary,
                    fontSize = 13.sp
                )
                OutlinedButton(
                    onClick = {
                        photoPickerLauncher.launch(
                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                        )
                    },
                    enabled = !isEncoding,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.6f))
                ) {
                    Icon(Icons.Default.Image, contentDescription = null, tint = HuhTheme.colors.primary)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = if (selectedMediaUri == null) stringResource(R.string.pchat_pick_from_gallery) else stringResource(R.string.pchat_change_image),
                        color = HuhTheme.colors.primary,
                        fontWeight = FontWeight.Bold
                    )
                }

                if (videoEnabled && onSendVideo != null) {
                    OutlinedButton(
                        onClick = {
                            videoPickerLauncher.launch(
                                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.6f))
                    ) {
                        Text(
                            text = if (selectedVideoUri == null) "اختر فيديو (4 إلى 30 ثانية)" else "تم اختيار فيديو، غيّره",
                            color = HuhTheme.colors.primary,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }

                if (selectedMediaUri != null) {
                    AsyncImage(
                        model = MediaImageHelper.toCoilModel(selectedMediaUri, null),
                        contentDescription = stringResource(R.string.pchat_image_preview),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(120.dp)
                            .clip(RoundedCornerShape(12.dp)),
                        contentScale = ContentScale.Crop
                    )
                }

                if (!mediaError.isNullOrBlank()) {
                    Text(
                        text = mediaError.orEmpty(),
                        color = HuhTheme.colors.error,
                        fontSize = 12.sp
                    )
                }

                OutlinedTextField(
                    value = priceStr,
                    onValueChange = { priceStr = it.filter { ch -> ch.isDigit() } },
                    label = { Text(stringResource(R.string.pchat_coin_price), color = HuhTheme.colors.textSecondary) },
                    shape = RoundedCornerShape(12.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = HuhTheme.colors.gold,
                        unfocusedBorderColor = HuhTheme.colors.outline,
                        focusedTextColor = HuhTheme.colors.textPrimary,
                        unfocusedTextColor = HuhTheme.colors.textPrimary
                    )
                )
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val p = (priceStr.toIntOrNull() ?: 50).coerceAtLeast(1)
                    val video = selectedVideoUri
                    if (video != null && selectedMediaUri == null && onSendVideo != null) {
                        onSendVideo(video, p)
                        return@Button
                    }
                    val uri = selectedMediaUri ?: return@Button
                    if (uri.startsWith("data:image", ignoreCase = true) || uri.startsWith("https://", ignoreCase = true)) {
                        onSend(uri, p)
                    } else {
                        isEncoding = true
                        mediaError = null
                        scope.launch {
                            val encoded = MediaImageHelper.encodeUriToDataUri(context, uri)
                            isEncoding = false
                            encoded.onSuccess { dataUri ->
                                onSend(dataUri, p)
                            }.onFailure { err ->
                                mediaError = err.message ?: context.getString(R.string.pchat_image_process_failed)
                            }
                        }
                    }
                },
                enabled = (selectedMediaUri != null || selectedVideoUri != null) && !isEncoding,
                colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.gold)
            ) {
                Text(if (isEncoding) stringResource(R.string.pchat_preparing) else stringResource(R.string.pchat_send_now), color = Color.Black, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isEncoding) {
                Text(stringResource(R.string.pchat_cancel), color = HuhTheme.colors.textSecondary)
            }
        },
        containerColor = HuhTheme.colors.surface
    )
}

@Composable
private fun PrivateChatJumpToBottomButton(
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
            modifier = Modifier.testTag("jump_to_bottom_button"),
            shape = RoundedCornerShape(24.dp),
            color = HuhTheme.colors.surfaceElevated.copy(alpha = 0.95f),
            border = BorderStroke(1.dp, HuhTheme.colors.primary.copy(alpha = 0.7f)),
            shadowElevation = 8.dp
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Box(
                    modifier = Modifier
                        .size(22.dp)
                        .clip(CircleShape)
                        .background(HuhTheme.colors.primary),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.KeyboardArrowDown,
                        contentDescription = stringResource(R.string.pchat_jump_latest),
                        tint = Color.White,
                        modifier = Modifier.size(16.dp)
                    )
                }
                Text(
                    text = stringResource(R.string.pchat_latest_messages),
                    style = androidx.compose.material3.MaterialTheme.typography.labelMedium.copy(
                        fontWeight = FontWeight.Bold
                    ),
                    color = HuhTheme.colors.textPrimary,
                    fontSize = 12.sp
                )
            }
        }
    }
}

@Composable
private fun PrivateChatCallLogCard(
    message: PrivateChatMessage,
    onCallBack: () -> Unit
) {
    val status = message.callLogStatus ?: "ENDED"
    val isMissedOrBlocked = status == "MISSED" || status == "CANCELLED" || status == "REJECTED" || status == "FAILED" || status == "BLOCKED_BUDGET"
    val accentColor = when {
        status == "BLOCKED_BUDGET" -> Color(0xFFFFB300)
        isMissedOrBlocked -> Color(0xFFFF5252)
        else -> AyerCyan
    }
    val statusText = when (status) {
        "ENDED" -> if (message.callLogIsVideo) stringResource(R.string.pchat_call_log_video_ended) else stringResource(R.string.pchat_call_log_voice_ended)
        "REJECTED" -> stringResource(R.string.pchat_call_log_rejected)
        "MISSED", "CANCELLED" -> stringResource(R.string.pchat_call_log_missed)
        "BLOCKED_BUDGET" -> stringResource(R.string.pchat_call_log_blocked_budget)
        else -> stringResource(R.string.pchat_call_log_incomplete)
    }
    val dur = message.callLogDurationSeconds
    val durFormatted = String.format("%02d:%02d", dur / 60, dur % 60)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp),
        horizontalArrangement = Arrangement.Center
    ) {
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = HuhTheme.colors.surfaceElevated,
            border = BorderStroke(1.dp, accentColor.copy(alpha = 0.45f)),
            modifier = Modifier
                .fillMaxWidth(0.86f)
                .testTag("chat_call_log_card")
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(accentColor.copy(alpha = 0.16f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = when {
                                isMissedOrBlocked -> Icons.Default.CallMissed
                                message.callLogIsVideo -> Icons.Default.Videocam
                                else -> Icons.Default.Call
                            },
                            contentDescription = statusText,
                            tint = accentColor,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = statusText,
                            color = HuhTheme.colors.textPrimary,
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp
                        )
                        Text(
                            text = if (dur > 0) stringResource(R.string.pchat_actual_duration, durFormatted) else stringResource(R.string.pchat_duration_zero),
                            color = HuhTheme.colors.textSecondary,
                            fontSize = 11.sp
                        )
                    }
                }

                IconButton(
                    onClick = onCallBack,
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(AyerPrimary.copy(alpha = 0.18f))
                ) {
                    Icon(
                        imageVector = Icons.Default.PhoneCallback,
                        contentDescription = stringResource(R.string.pchat_call_back),
                        tint = AyerGold,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        }
    }
}
