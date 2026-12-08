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
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerOutline
import com.example.ui.theme.AyerPrimary
import com.example.ui.coinPriceLabel
import com.example.ui.theme.AyerSecondary
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.AyerSurfaceVariant
import com.example.ui.theme.HuhTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
@Composable
fun MatchScreenBottomActionDeck(
    matchCost: Int?,
    // The voice card charges the VOICE price, not the selected type's, so it is told its own.
    voiceMatchCost: Int?,
    onStartMatch: () -> Unit,
    onVoiceMatch: () -> Unit,
    onVipMatch: () -> Unit,
    onOpenClipManager: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(bottom = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        // 1. Primary Luminous Match Action Pill with Animated Glow
        val buttonPulse = rememberInfiniteTransition(label = "pulse_btn")
        val btnScale by buttonPulse.animateFloat(
            initialValue = 0.99f,
            targetValue = 1.02f,
            animationSpec = infiniteRepeatable(
                animation = tween(900, easing = FastOutSlowInEasing),
                repeatMode = RepeatMode.Reverse
            ),
            label = "btn_scale"
        )

        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .height(58.dp)
                .scale(btnScale)
                .clip(RoundedCornerShape(29.dp))
                .clickable { onStartMatch() }
                .testTag("start_match_button"),
            shape = RoundedCornerShape(29.dp),
            color = Color.Transparent,
            border = BorderStroke(
                1.5.dp,
                Brush.horizontalGradient(
                    listOf(AyerCyan, Color(0xFFFF2A85), AyerGold)
                )
            ),
            shadowElevation = 12.dp
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.horizontalGradient(
                            listOf(
                                Color(0xFFFF1493),
                                AyerPrimary,
                                Color(0xFF6A0DAD)
                            )
                        )
                    )
                    .padding(horizontal = 18.dp),
                contentAlignment = Alignment.Center
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .background(Color.White.copy(alpha = 0.22f), CircleShape),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Videocam,
                                contentDescription = null,
                                tint = Color.White,
                                modifier = Modifier.size(22.dp)
                            )
                        }
                        Spacer(modifier = Modifier.width(10.dp))
                        Column {
                            Text(
                                text = stringResource(R.string.match_start_random),
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Black,
                                color = Color.White
                            )
                            Text(
                                text = stringResource(R.string.match_direct_real_people),
                                fontSize = 10.sp,
                                color = Color.White.copy(alpha = 0.85f)
                            )
                        }
                    }

                    // Gold Coins Badge
                    // The price badge shows the server's figure or nothing at all (H158).
                    coinPriceLabel(matchCost)?.let { label ->
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = Color.Black.copy(alpha = 0.45f),
                            border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.7f))
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = label,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = AyerGold
                                )
                            }
                        }
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        // 2. Secondary Sleek Horizontal Action Buttons Row
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            // Button 1: Audio Match (صوت فقط)
            ModernHorizontalActionCard(
                modifier = Modifier.weight(1f),
                icon = Icons.Default.Mic,
                title = stringResource(R.string.match_voice_only),
                subtitle = voiceMatchCost?.takeIf { it > 0 }
                    ?.let { stringResource(R.string.match_fast_1coin, it) }.orEmpty(),
                accentColor = AyerCyan,
                onClick = onVoiceMatch
            )

            // Button 2: VIP Priority Match (رادار VIP)
            ModernHorizontalActionCard(
                modifier = Modifier.weight(1f),
                icon = Icons.Default.Diamond,
                title = stringResource(R.string.match_vip_radar),
                // The VIP button runs the same priced match as the main one: it charges the
                // selected type's price, so it shows that price instead of nothing.
                subtitle = matchCost?.takeIf { it > 0 }
                    ?.let { stringResource(R.string.match_priority, it) }.orEmpty(),
                accentColor = AyerGold,
                onClick = onVipMatch
            )

            // Button 3: Agency 4s Clip Manager (مقطع 4ث)
            ModernHorizontalActionCard(
                modifier = Modifier.weight(1f),
                icon = Icons.Default.Movie,
                title = stringResource(R.string.match_clip_4s),
                subtitle = stringResource(R.string.match_agency_control),
                accentColor = AyerPrimary,
                onClick = onOpenClipManager
            )
        }
    }
}

@Composable
fun ModernHorizontalActionCard(
    icon: ImageVector,
    title: String,
    subtitle: String,
    accentColor: Color,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier
            .height(52.dp)
            .clip(RoundedCornerShape(14.dp))
            .clickable { onClick() },
        shape = RoundedCornerShape(14.dp),
        color = HuhTheme.colors.surfaceElevated,
        border = BorderStroke(1.dp, accentColor.copy(alpha = 0.35f))
    ) {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center
        ) {
            Box(
                modifier = Modifier
                    .size(28.dp)
                    .background(accentColor.copy(alpha = 0.18f), CircleShape),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = accentColor,
                    modifier = Modifier.size(16.dp)
                )
            }
            Spacer(modifier = Modifier.width(6.dp))
            Column {
                Text(
                    text = title,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    color = HuhTheme.colors.textPrimary
                )
                Text(
                    text = subtitle,
                    fontSize = 9.sp,
                    color = accentColor
                )
            }
        }
    }
}

// =========================================================================
// Agency & Admin 4-Second Animated Clip Manager Dialog
// =========================================================================

@Composable
fun AgencyClipManagerDialog(
    liveStreams: List<LiveStreamRoom>,
    onSaveClip: (streamId: String, title: String, agency: String, seconds: Int) -> Unit,
    onAddNewAgencyStream: ((LiveStreamRoom) -> Unit)? = null,
    onDismiss: () -> Unit
) {
    // The dialog outlives the list it was opened with: a stream can start, end or be removed while
    // it is up. Holding the stream object meant the dialog kept whatever it opened with, even after
    // that room was gone. The choice is held as an id and resolved against the current list, so it
    // survives while the room exists and falls back to the first room when it does not.
    var selectedStreamId by remember { mutableStateOf(liveStreams.firstOrNull()?.id) }
    val selectedStream = resolveSelectedStream(liveStreams, selectedStreamId)
    val fallbackClipTitle = stringResource(R.string.match_featured_clip)
    val fallbackAgencyName = stringResource(R.string.match_agency_name_sample)
    var clipTitle by remember(selectedStream) {
        mutableStateOf(selectedStream?.previewClipTitle ?: fallbackClipTitle)
    }
    var agencyName by remember(selectedStream) {
        mutableStateOf(selectedStream?.agencyName ?: fallbackAgencyName)
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(imageVector = Icons.Default.Movie, contentDescription = null, tint = AyerGold)
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = stringResource(R.string.match_manage_4s_clip),
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = AyerGold
                )
            }
        },
        text = {
            Column(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = stringResource(R.string.match_clip_description),
                    fontSize = 11.sp,
                    color = Color.LightGray
                )
                Spacer(modifier = Modifier.height(8.dp))

                Text(text = stringResource(R.string.match_pick_stream), fontSize = 11.sp, color = AyerCyan)
                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 4.dp)
                ) {
                    items(liveStreams) { stream ->
                        val isSel = selectedStream?.id == stream.id
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = if (isSel) AyerPrimary else Color.White.copy(alpha = 0.08f),
                            border = if (isSel) BorderStroke(1.dp, AyerGold) else null,
                            modifier = Modifier.clickable { selectedStreamId = stream.id }
                        ) {
                            Text(
                                text = stream.hostName,
                                fontSize = 11.sp,
                                color = Color.White,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp)
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(8.dp))

                OutlinedTextField(
                    value = clipTitle,
                    onValueChange = { clipTitle = it },
                    label = { Text(stringResource(R.string.match_clip_title_label)) },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = AyerPrimary,
                        unfocusedBorderColor = Color.White.copy(alpha = 0.2f),
                        focusedTextColor = Color.White,
                        unfocusedTextColor = Color.White
                    )
                )

                Spacer(modifier = Modifier.height(8.dp))

                OutlinedTextField(
                    value = agencyName,
                    onValueChange = { agencyName = it },
                    label = { Text(stringResource(R.string.match_agency_sponsor_name)) },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = AyerGold,
                        unfocusedBorderColor = Color.White.copy(alpha = 0.2f),
                        focusedTextColor = Color.White,
                        unfocusedTextColor = Color.White
                    )
                )

                Spacer(modifier = Modifier.height(10.dp))

                // Live 4-second preview inside dialog
                Text(text = stringResource(R.string.match_clip_live_preview), fontSize = 11.sp, color = AyerGold)
                Spacer(modifier = Modifier.height(4.dp))
                selectedStream?.let { stream ->
                    Box(
                        modifier = Modifier.fillMaxWidth(),
                        contentAlignment = Alignment.Center
                    ) {
                        AgencyStreamMotionCard(
                            stream = stream.copy(previewClipTitle = clipTitle, agencyName = agencyName),
                            onClick = { /* Preview only */ }
                        )
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    selectedStream?.let {
                        onSaveClip(it.id, clipTitle, agencyName, 4)
                    }
                    onDismiss()
                },
                colors = ButtonDefaults.buttonColors(containerColor = AyerGold)
            ) {
                Text(stringResource(R.string.match_save_pin_radar), color = Color.Black, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.match_cancel), color = Color.Gray)
            }
        },
        containerColor = AyerSurfaceElevated
    )
}

/**
 * H40. The clip manager holds the stream the admin picked as an id, so the pick can be resolved
 * against the list as it is now: the chosen room while it still exists, the first room when it is
 * gone, and nothing when there are no rooms. Holding the object instead kept a room the list no
 * longer contained, and the dialog kept offering to save a clip to it.
 */
internal fun resolveSelectedStream(
    streams: List<LiveStreamRoom>,
    selectedId: String?
): LiveStreamRoom? = streams.firstOrNull { it.id == selectedId } ?: streams.firstOrNull()
