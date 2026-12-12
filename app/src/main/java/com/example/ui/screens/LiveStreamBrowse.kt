package com.example.ui.screens

import android.Manifest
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
import androidx.compose.material3.Checkbox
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
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.res.stringResource
import com.example.R
import com.example.data.model.AdminRoleScopes
import com.example.data.model.GiftItem
import com.example.data.model.LiveStreamRoom
import com.example.data.model.StreamMessage
import com.example.data.model.effectiveAdminRole
import com.example.ui.AyerViewModel
import com.example.ui.components.AnimatedViewerCountBadge
import com.example.ui.components.CachedLiveStreamVideoCard
import com.example.ui.components.CoinBalanceBadge
import com.example.ui.components.FloatingReactionItem
import com.example.ui.components.FloatingReactionsOverlay
import com.example.ui.components.LiveGiftAnimationOverlay
import com.example.ui.components.LiveStreamGlobeBackground
import com.example.ui.components.LiveStreamEmojiPickerSheet
import com.example.ui.components.LiveStreamModerationSheet
import com.example.ui.components.LiveStreamReportDialog
import com.example.ui.components.LiveStreamShareSheet
import com.example.ui.components.QuickEmojiBar
import com.example.ui.components.StandardStreamCategories
import com.example.ui.components.StreamCardSkeleton
import com.example.ui.components.StreamCategory
import com.example.ui.components.StreamCategoryFilterBar
import com.example.ui.components.StreamCategoryMatcher
import com.example.ui.components.StreamLiveDurationBadge
import com.example.ui.components.GiftFeedStrip
import com.example.ui.components.StreamSkeletonGrid
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.AyerSecondary
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.AyerSurfaceVariant
import com.example.ui.theme.HuhTheme
import com.example.util.ModerationDisclosure
import com.example.util.openAppSettings
@Composable
fun LiveStreamBrowseList(
    viewModel: AyerViewModel,
    userBalance: Int,
    onSelectStream: (LiveStreamRoom) -> Unit,
    onNavigateToStore: () -> Unit,
    /** The query the top-bar search submitted, or null when nobody searched. */
    searchQuery: String? = null,
    onClearSearch: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    var selectedCategoryId by remember { mutableStateOf("ALL") }
    var isCategoryLoading by remember { mutableStateOf(false) }
    var sharingStream by remember { mutableStateOf<LiveStreamRoom?>(null) }
    var showStartBroadcastDialog by remember { mutableStateOf(false) }
    var broadcastTitle by remember { mutableStateOf(context.getString(R.string.live_my_stream)) }
    var broadcastCategory by remember { mutableStateOf("تعارف وسوالف") }

    var showPermissionRationaleDialog by remember { mutableStateOf(false) }
    var permissionDeniedExplanation by remember { mutableStateOf<String?>(null) }

    val broadcastPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions()
    ) { permissions ->
        val cameraGranted = permissions[Manifest.permission.CAMERA] == true
        val audioGranted = permissions[Manifest.permission.RECORD_AUDIO] == true
        if (cameraGranted && audioGranted) {
            showStartBroadcastDialog = true
        } else {
            permissionDeniedExplanation = when {
                !cameraGranted && !audioGranted -> context.getString(R.string.live_perm_rationale_all)
                !cameraGranted -> context.getString(R.string.live_perm_rationale_cam)
                else -> context.getString(R.string.live_perm_rationale_mic)
            }
            showPermissionRationaleDialog = true
        }
    }

    val onStartBroadcastClick = {
        val cameraGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val audioGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (cameraGranted && audioGranted) {
            showStartBroadcastDialog = true
        } else {
            broadcastPermissionLauncher.launch(
                arrayOf(
                    Manifest.permission.CAMERA,
                    Manifest.permission.RECORD_AUDIO
                )
            )
        }
    }

    LaunchedEffect(Unit) {
        viewModel.refreshLiveStreams()
    }

    val allStreams by viewModel.liveStreams.collectAsStateWithLifecycle()
    val liveStreamsLoading by viewModel.isBroadcastLoading.collectAsStateWithLifecycle()
    val liveStreamsLoadFailed by viewModel.liveStreamsLoadFailed.collectAsStateWithLifecycle()
    val filteredStreams = remember(allStreams, selectedCategoryId, searchQuery) {
        allStreams.filter { room ->
            StreamCategoryMatcher.matches(room.category, selectedCategoryId) &&
                matchesSearchQuery(room, searchQuery)
        }
    }

    LaunchedEffect(selectedCategoryId) {
        isCategoryLoading = true
        delay(180)
        isCategoryLoading = false
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(Color(0xFF030712))
    ) {
        // 1. Dynamic Auto-Rotating 3D Earth Globe & Celestial Starfield Background
        LiveStreamGlobeBackground(
            modifier = Modifier.fillMaxSize(),
            globeSize = 300.dp,
            autoRotate = true,
            rotationSpeedDurationMillis = 28000,
            backgroundStreams = filteredStreams.ifEmpty { allStreams },
            onSelectStream = onSelectStream
        )

        // 2. Foreground Live Stream Lobby Content
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 16.dp, vertical = 12.dp)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Text(
                        text = stringResource(R.string.live_title),
                        fontSize = 22.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                    Text(
                        text = stringResource(R.string.live_verified_hosts),
                        fontSize = 12.sp,
                        color = Color(0xFF94A3B8)
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    // Go Live / Start Stream Button with Camera & Mic Runtime Permission Request
                    Button(
                        onClick = onStartBroadcastClick,
                        colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.primary),
                        shape = RoundedCornerShape(20.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        modifier = Modifier.testTag("start_live_broadcast_button")
                    ) {
                        Icon(
                            imageVector = Icons.Default.Videocam,
                            contentDescription = null,
                            tint = Color.White,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = stringResource(R.string.live_start_yours),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White
                        )
                    }
                    Spacer(modifier = Modifier.width(8.dp))
                    CoinBalanceBadge(balance = userBalance, onClick = onNavigateToStore)
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Modern Category Filtering Bar (Gaming, Music, Just Chatting, etc.)
            StreamCategoryFilterBar(
                selectedCategoryId = selectedCategoryId,
                onCategorySelected = { category ->
                    selectedCategoryId = category.id
                },
                allStreams = allStreams,
                modifier = Modifier.fillMaxWidth()
            )

            if (!searchQuery.isNullOrBlank()) {
                // H50: the search used to be thrown away on submit, so the list it switched to
                // showed every room. The query is now a filter, and it says so, with a way out.
                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("live_search_banner"),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.live_search_results_for, searchQuery.trim()),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = AyerCyan,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(
                        onClick = onClearSearch,
                        modifier = Modifier.testTag("live_search_clear")
                    ) {
                        Text(
                            text = stringResource(R.string.live_search_clear),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Grid of Live Streams or Skeleton Screen Placeholders / Empty State
            if (isCategoryLoading) {
                StreamSkeletonGrid(
                    itemCount = 6,
                    modifier = Modifier.fillMaxSize()
                )
            } else if (liveStreamsLoading && allStreams.isEmpty()) {
                StreamSkeletonGrid(
                    itemCount = 6,
                    modifier = Modifier.fillMaxSize()
                )
            } else if (liveStreamsLoadFailed && allStreams.isEmpty()) {
                // Offline or a failed request is not the same thing as an empty server.
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = 40.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text(text = "📡", fontSize = 44.sp)
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = stringResource(R.string.live_load_failed),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White,
                        textAlign = TextAlign.Center
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Button(
                        onClick = { viewModel.refreshLiveStreams() },
                        colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.testTag("retry_live_streams_button")
                    ) {
                        Text(
                            text = stringResource(R.string.live_retry),
                            color = Color.White,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            } else if (allStreams.isEmpty()) {
                // Honest empty server state when no active broadcasts are running
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = 40.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text(text = "🎥", fontSize = 44.sp)
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = stringResource(R.string.live_empty_active),
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = stringResource(R.string.live_empty_cta),
                        fontSize = 12.sp,
                        color = Color(0xFF94A3B8)
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(
                            onClick = onStartBroadcastClick,
                            colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.testTag("empty_start_live_button")
                        ) {
                            Text(stringResource(R.string.live_start_now), color = Color.White, fontWeight = FontWeight.Bold)
                        }
                        TextButton(onClick = { viewModel.refreshLiveStreams() }) {
                            Text(stringResource(R.string.live_refresh), color = AyerCyan, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            } else if (filteredStreams.isEmpty()) {
                // Empty Category Fallback
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = 40.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text(
                        text = "📡",
                        fontSize = 42.sp
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = if (!searchQuery.isNullOrBlank()) {
                            stringResource(R.string.live_search_no_results, searchQuery.trim())
                        } else {
                            stringResource(R.string.live_empty_section)
                        },
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = stringResource(R.string.live_empty_section_hint),
                        fontSize = 12.sp,
                        color = Color(0xFF94A3B8)
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Button(
                        onClick = { selectedCategoryId = "ALL" },
                        colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.testTag("reset_category_filter_button")
                    ) {
                        Text(stringResource(R.string.live_show_all), color = Color.White, fontWeight = FontWeight.Bold)
                    }
                }
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(2),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxSize()
                ) {
                    items(filteredStreams, key = { it.id }) { stream ->
                        StreamCard(
                            stream = stream,
                            onClick = { onSelectStream(stream) },
                            onShareClick = { sharingStream = stream }
                        )
                    }
                }
            }
        }

        // Live Stream Social Share Sheet
        if (sharingStream != null) {
            LiveStreamShareSheet(
                stream = sharingStream!!,
                onDismiss = { sharingStream = null }
            )
        }

        // Camera & Microphone Permission Explanation Dialog
        if (showPermissionRationaleDialog) {
            AlertDialog(
                onDismissRequest = { showPermissionRationaleDialog = false },
                icon = {
                    Icon(
                        imageVector = Icons.Default.Videocam,
                        contentDescription = null,
                        tint = AyerPrimary,
                        modifier = Modifier.size(32.dp)
                    )
                },
                title = {
                    Text(
                        text = stringResource(R.string.live_permissions_title),
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                },
                text = {
                    Column {
                        Text(
                            text = permissionDeniedExplanation
                                ?: stringResource(R.string.live_permissions_body),
                            color = Color(0xFFCBD5E1),
                            fontSize = 14.sp
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        // Android stops asking after the second refusal, so the retry button alone
                        // is a dead end; this is the way out.
                        TextButton(
                            onClick = {
                                showPermissionRationaleDialog = false
                                openAppSettings(context)
                            },
                            modifier = Modifier.testTag("open_permission_settings_button")
                        ) {
                            Text(
                                text = stringResource(R.string.perm_open_settings),
                                color = AyerPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 13.sp
                            )
                        }
                    }
                },
                confirmButton = {
                    Button(
                        onClick = {
                            showPermissionRationaleDialog = false
                            broadcastPermissionLauncher.launch(
                                arrayOf(
                                    Manifest.permission.CAMERA,
                                    Manifest.permission.RECORD_AUDIO
                                )
                            )
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                        modifier = Modifier.testTag("grant_permissions_dialog_button")
                    ) {
                        Text(stringResource(R.string.live_grant_permissions), color = Color.White)
                    }
                },
                dismissButton = {
                    TextButton(
                        onClick = { showPermissionRationaleDialog = false },
                        modifier = Modifier.testTag("dismiss_permissions_dialog_button")
                    ) {
                        Text(stringResource(R.string.live_cancel), color = Color(0xFF94A3B8))
                    }
                },
                containerColor = AyerSurfaceElevated
            )
        }

        // Launch Broadcast Config Dialog
        if (showStartBroadcastDialog) {
            // The gate the sampler reads. Once accepted it stays accepted on this device, so the
            // sentence is shown without a box to tick again.
            val broadcastUid = viewModel.currentUserUid()
            val disclosureAlreadyAccepted = remember(broadcastUid) {
                ModerationDisclosure.hasAccepted(context, broadcastUid)
            }
            // Never pre-ticked: an answer given by whoever used this phone last must not start
            // someone else's camera.
            var disclosureChecked by remember(broadcastUid) { mutableStateOf(false) }
            AlertDialog(
                onDismissRequest = { showStartBroadcastDialog = false },
                title = {
                    Text(stringResource(R.string.live_setup_title), fontWeight = FontWeight.Bold, color = Color.White)
                },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedTextField(
                            value = broadcastTitle,
                            onValueChange = { broadcastTitle = it },
                            label = { Text(stringResource(R.string.live_stream_title_label)) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().testTag("broadcast_title_input")
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf(
                                "تعارف وسوالف" to R.string.category_just_chatting,
                                "موسيقى" to R.string.category_music,
                                "ألعاب" to R.string.category_gaming,
                                "تحديات" to R.string.category_challenges_pk
                            ).forEach { (categoryValue, categoryLabelRes) ->
                                FilterChip(
                                    selected = broadcastCategory == categoryValue,
                                    onClick = { broadcastCategory = categoryValue },
                                    label = { Text(stringResource(categoryLabelRes), fontSize = 10.sp) },
                                    colors = FilterChipDefaults.filterChipColors(
                                        selectedContainerColor = AyerPrimary,
                                        selectedLabelColor = Color.White
                                    )
                                )
                            }
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.testTag("moderation_disclosure_row")
                        ) {
                            if (!disclosureAlreadyAccepted) {
                                Checkbox(
                                    checked = disclosureChecked,
                                    onCheckedChange = { disclosureChecked = it },
                                    modifier = Modifier.testTag("moderation_disclosure_checkbox")
                                )
                            }
                            Text(
                                stringResource(R.string.live_moderation_disclosure),
                                fontSize = 11.sp,
                                color = Color(0xFFB0B0B0)
                            )
                        }
                    }
                },
                confirmButton = {
                    Button(
                        enabled = canStartBroadcast(disclosureChecked, disclosureAlreadyAccepted),
                        onClick = {
                            showStartBroadcastDialog = false
                            ModerationDisclosure.recordAccepted(context, broadcastUid)
                            viewModel.startUserLiveStream(
                                title = broadcastTitle.ifBlank { context.getString(R.string.live_my_stream) },
                                category = broadcastCategory
                            )
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = AyerPrimary),
                        modifier = Modifier.testTag("confirm_start_broadcast_button")
                    ) {
                        Text(stringResource(R.string.live_start_stream_now), color = Color.White, fontWeight = FontWeight.Bold)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showStartBroadcastDialog = false }) {
                        Text(stringResource(R.string.live_cancel), color = Color.Gray)
                    }
                },
                containerColor = AyerSurfaceElevated
            )
        }
    }
}

@Composable
fun StreamCard(
    stream: LiveStreamRoom,
    onClick: () -> Unit,
    onShareClick: (() -> Unit)? = null
) {
    CachedLiveStreamVideoCard(
        stream = stream,
        onClick = onClick,
        modifier = Modifier.testTag("stream_card_${stream.id}"),
        height = 230.dp,
        showMuteBadge = true,
        showDetails = true,
        onShareClick = onShareClick
    )
}

/**
 * Whether the start button may run, given the two ways the camera-frame notice can be satisfied.
 *
 * P6: the checkbox is hidden once the account has already answered the notice, and the button still
 * required the checkbox, so a host who had accepted once could never start a second broadcast - the
 * button stayed disabled for good with nothing on screen left to tick. The rule is the answer, not the
 * control that collects it: ticked now, or answered earlier by this account.
 */
internal fun canStartBroadcast(disclosureChecked: Boolean, alreadyAccepted: Boolean): Boolean =
    disclosureChecked || alreadyAccepted

/**
 * H50. The top-bar search submitted, switched to the Live tab and cleared itself: the query was
 * never passed to the stream list, so pressing enter on a host's name showed every room. A room
 * matches when the query appears in the host's name, the room title or the agency name, ignoring
 * case; a blank query matches everything, which is the no-search state.
 */
internal fun matchesSearchQuery(room: LiveStreamRoom, query: String?): Boolean {
    val needle = query?.trim().orEmpty()
    if (needle.isEmpty()) return true
    return room.hostName.contains(needle, ignoreCase = true) ||
        room.title.contains(needle, ignoreCase = true) ||
        room.agencyName?.contains(needle, ignoreCase = true) == true
}
