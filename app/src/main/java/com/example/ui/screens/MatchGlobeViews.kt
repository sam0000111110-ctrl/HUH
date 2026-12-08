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
import com.example.ui.text.asString
import com.example.ui.text.titleText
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
import com.example.ui.MatchCharge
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
import com.example.ui.theme.AyerSecondary
import com.example.ui.theme.AyerSurfaceElevated
import com.example.ui.theme.AyerSurfaceVariant
import com.example.ui.theme.HuhTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
@Composable
fun SearchingReal3DGlobeView(
    selectedChatType: MatchChatType,
    selectedGender: String,
    selectedCountry: String,
    queueSize: Int = 1,
    waitSeconds: Int = 0,
    // The server's price for this type, or null when it has published none (H158).
    matchCost: Int? = null,
    onCancel: () -> Unit
) {
    val destinationCountry = remember(selectedCountry) {
        if (selectedCountry != "ANY") {
            AYER_AVAILABLE_COUNTRIES.find { it.code == selectedCountry }
                ?: AYER_AVAILABLE_COUNTRIES.first()
        } else {
            val realCountries = AYER_AVAILABLE_COUNTRIES.filter { it.code != "ANY" }
            realCountries.random()
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 20.dp, vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        // TOP CONNECTING STATUS BANNER WITH LIVE RIPPLE BEACON
        ConnectingStatusBanner(
            modifier = Modifier
                .fillMaxWidth(0.96f),
            destinationLabel = "${destinationCountry.flag} ${countryDisplayName(destinationCountry.code)}",
            chatTypeEmoji = selectedChatType.iconEmoji,
            chatTypeTitle = selectedChatType.titleText().asString()
        )

        Spacer(modifier = Modifier.height(20.dp))

        // CENTER: 3D Globe with Multi-Stage Concentric Expanding Ripples
        // Smooth continuous ripple waves radiate outward from the connecting globe
        Box(
            modifier = Modifier.size(310.dp),
            contentAlignment = Alignment.Center
        ) {
            // LAYER 1: Wide-stage concentric smooth ripples expanding across the screen
            ConnectingRippleAnimation(
                modifier = Modifier.fillMaxSize(),
                ringCount = 4,
                cycleDurationMillis = 2600,
                baseRadiusFraction = 0.36f,
                maxRadiusFraction = 0.98f,
                primaryColor = AyerCyan,
                accentColor = AyerGold,
                maxAlpha = 0.80f,
                showDashedAccents = true,
                showParticles = true
            )

            // LAYER 2: Pure 3D Planet rotating across longitude with internal glow
            Real3DGlobe(
                size = 215.dp,
                isSearching = true
            )
        }

        Spacer(modifier = Modifier.height(20.dp))

        // SEARCH & CONNECTING METRICS CARD
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = HuhTheme.colors.surfaceElevated,
            border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.5f)),
            modifier = Modifier.fillMaxWidth(0.94f)
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center
                ) {
                    ConnectingStatusBeacon(
                        size = 18.dp,
                        coreColor = AyerGold,
                        rippleColor = AyerCyan
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.match_searching),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                        color = AyerGold,
                        textAlign = TextAlign.Center
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))

                // Chat Type & Filter Details Row
                Row(
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = AyerPrimary.copy(alpha = 0.8f),
                        border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.5f))
                    ) {
                        // The price comes from the server's table, and the label drops it entirely
                        // when there is no published figure (H158).
                        val priceSuffix = com.example.ui.coinPriceLabel(matchCost)?.let { " ($it)" }.orEmpty()
                        Text(
                            text = "${selectedChatType.iconEmoji} ${selectedChatType.titleText().asString()}$priceSuffix",
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.match_destination, destinationCountry.flag, countryDisplayName(destinationCountry.code)),
                        fontSize = 12.sp,
                        color = Color.White
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.match_filter, selectedGender),
                        fontSize = 12.sp,
                        color = AyerCyan
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center
                ) {
                    ConnectingWaveformFeedback(
                        barCount = 5,
                        barColor = AyerCyan
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.match_queue, waitSeconds, queueSize.coerceAtLeast(1)),
                        fontSize = 11.sp,
                        color = Color.Gray,
                        textAlign = TextAlign.Center
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(20.dp))

        // CANCEL BUTTON
        Button(
            onClick = onCancel,
            colors = ButtonDefaults.buttonColors(containerColor = AyerSurfaceElevated),
            shape = RoundedCornerShape(20.dp),
            border = BorderStroke(1.dp, Color.White.copy(alpha = 0.2f))
        ) {
            Text(stringResource(R.string.match_cancel_search), color = Color.LightGray, fontSize = 13.sp)
        }
    }
}

/**
 * Partner Found Globe Zoom View.
 * Matches user's exact specification:
 * وعندما يجد الشريك يحدث زووم على مكانه في الكرة الأرضية ثم تفتح المحادثة بين الطرفين
 */
@Composable
fun PartnerFoundGlobeZoomView(
    candidate: MatchCandidate,
    chatType: MatchChatType = MatchChatType.VIDEO,
    charge: MatchCharge? = null
) {
    // Zoom Scale Animates rapidly and smoothly from 1.0f to 2.8f
    val zoomAnim = remember { Animatable(1.0f) }
    val reticleAlpha = remember { Animatable(0f) }
    val cardSlideAnim = remember { Animatable(0.85f) }

    LaunchedEffect(Unit) {
        zoomAnim.animateTo(
            targetValue = 2.8f,
            animationSpec = tween(durationMillis = 1400, easing = FastOutSlowInEasing)
        )
    }

    LaunchedEffect(Unit) {
        reticleAlpha.animateTo(
            targetValue = 1f,
            animationSpec = tween(durationMillis = 600, delayMillis = 300, easing = LinearEasing)
        )
    }

    LaunchedEffect(Unit) {
        cardSlideAnim.animateTo(
            targetValue = 1f,
            animationSpec = tween(durationMillis = 800, delayMillis = 400, easing = FastOutSlowInEasing)
        )
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF06030E)),
        contentAlignment = Alignment.Center
    ) {
        // 1. Zooming 3D Globe focused on coordinates
        Real3DGlobe(
            size = 230.dp,
            isSearching = false,
            zoomScale = zoomAnim.value
        )

        // 2. High-Tech Target Lock-On Reticle & Pulsing Beacon at Focal Point
        Canvas(modifier = Modifier.size(240.dp)) {
            val center = Offset(size.width / 2f, size.height / 2f)
            val alpha = reticleAlpha.value

            if (alpha > 0f) {
                // Expanding target rings
                drawCircle(
                    color = AyerGold.copy(alpha = 0.8f * alpha),
                    radius = 35.dp.toPx(),
                    style = Stroke(
                        width = 2.dp.toPx(),
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(12f, 8f), 0f)
                    )
                )
                drawCircle(
                    color = AyerCyan.copy(alpha = 0.5f * alpha),
                    radius = 55.dp.toPx(),
                    style = Stroke(
                        width = 1.5.dp.toPx(),
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 12f), 0f)
                    )
                )
                // Crosshairs
                drawLine(
                    color = AyerGold.copy(alpha = 0.9f * alpha),
                    start = Offset(center.x - 45.dp.toPx(), center.y),
                    end = Offset(center.x - 12.dp.toPx(), center.y),
                    strokeWidth = 2.dp.toPx()
                )
                drawLine(
                    color = AyerGold.copy(alpha = 0.9f * alpha),
                    start = Offset(center.x + 12.dp.toPx(), center.y),
                    end = Offset(center.x + 45.dp.toPx(), center.y),
                    strokeWidth = 2.dp.toPx()
                )
                drawLine(
                    color = AyerGold.copy(alpha = 0.9f * alpha),
                    start = Offset(center.x, center.y - 45.dp.toPx()),
                    end = Offset(center.x, center.y - 12.dp.toPx()),
                    strokeWidth = 2.dp.toPx()
                )
                drawLine(
                    color = AyerGold.copy(alpha = 0.9f * alpha),
                    start = Offset(center.x, center.y + 12.dp.toPx()),
                    end = Offset(center.x, center.y + 45.dp.toPx()),
                    strokeWidth = 2.dp.toPx()
                )
                // Center pinpoint
                drawCircle(
                    color = AyerCyan.copy(alpha = alpha),
                    radius = 5.dp.toPx()
                )
            }
        }

        // 3. Floating Holographic Partner Card
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(bottom = 36.dp),
            contentAlignment = Alignment.BottomCenter
        ) {
            Surface(
                shape = RoundedCornerShape(24.dp),
                color = Color(0xF2140B2C),
                border = BorderStroke(
                    1.5.dp,
                    Brush.horizontalGradient(
                        listOf(AyerGold, AyerCyan, AyerPrimary)
                    )
                ),
                modifier = Modifier
                    .fillMaxWidth(0.92f)
                    .scale(cardSlideAnim.value)
                    .graphicsLayer { this.alpha = reticleAlpha.value }
            ) {
                Column(
                    modifier = Modifier.padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    // Lock-On Status Tag
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .background(Color(0x33FFB300))
                            .border(1.dp, AyerGold.copy(alpha = 0.6f), RoundedCornerShape(12.dp))
                            .padding(horizontal = 12.dp, vertical = 4.dp)
                    ) {
                        Text(
                            text = stringResource(R.string.match_partner_found),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = AyerGold
                        )
                    }

                    Spacer(modifier = Modifier.height(14.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        // Candidate Avatar with glowing cyan & gold border
                        UserInitialAvatar(
                            name = candidate.name,
                            avatarResId = candidate.imageResId,
                            size = 64.dp,
                            borderWidth = 2.dp,
                            borderColor = AyerCyan,
                            fontSize = 22.sp
                        )

                        Spacer(modifier = Modifier.width(14.dp))

                        Column(modifier = Modifier.weight(1f)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    text = candidate.name,
                                    fontSize = 17.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = Color.White
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                candidate.age?.let { age ->
                                    Text(
                                        text = stringResource(R.string.match_years, age),
                                        fontSize = 13.sp,
                                        color = Color.LightGray
                                    )
                                }
                                Spacer(modifier = Modifier.width(6.dp))
                                Surface(
                                    color = Color(0x3300E676),
                                    shape = RoundedCornerShape(6.dp)
                                ) {
                                    Text(
                                        text = stringResource(R.string.match_verified),
                                        fontSize = 10.sp,
                                        color = Color(0xFF00E676),
                                        modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp)
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(4.dp))

                            Text(
                                text = candidate.country,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = AyerGold
                            )

                            Spacer(modifier = Modifier.height(2.dp))

                            Text(
                                text = stringResource(
                                    R.string.match_opening_chat,
                                    chatType.titleText().asString(),
                                    chatType.iconEmoji
                                ),
                                fontSize = 11.sp,
                                color = AyerCyan
                            )

                            // H146: what the server charged, and any part of it that came back
                            // because the gender filter could not be applied. Both figures are the
                            // server's own; when it says nothing, nothing is shown.
                            charge?.chargedCoins?.let { charged ->
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = stringResource(R.string.match_charged_coins, charged),
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Color.White.copy(alpha = 0.85f),
                                    modifier = Modifier.testTag("match_charged_coins")
                                )
                            }

                            charge?.refundedLineCoins?.let { refunded ->
                                Spacer(modifier = Modifier.height(2.dp))
                                Text(
                                    text = stringResource(R.string.match_filter_refund_reason, refunded),
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Color(0xFF00E676),
                                    modifier = Modifier.testTag("match_filter_refund")
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun AgencyStreamsMovingBehindGlobe(
    agencyStreams: List<LiveStreamRoom>,
    onStreamClick: (LiveStreamRoom) -> Unit,
    modifier: Modifier = Modifier
) {
    if (agencyStreams.isEmpty()) return

    // Create continuous looping list
    val repeatedStreams = remember(agencyStreams) {
        List(120) { index -> agencyStreams[index % agencyStreams.size] }
    }
    val listState = rememberLazyListState(initialFirstVisibleItemIndex = 25)

    // Smooth continuous auto-scroll moving Right to Left
    LaunchedEffect(listState) {
        while (isActive) {
            try {
                listState.scrollBy(2f)
            } catch (e: Exception) {
                // Ignore cancellation gracefully
            }
            delay(16)
        }
    }

    LazyRow(
        state = listState,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = modifier
            .fillMaxWidth()
            .height(235.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        items(repeatedStreams) { stream ->
            AgencyStreamMotionCard(
                stream = stream,
                onClick = { onStreamClick(stream) }
            )
        }
    }
}

@Composable
fun AgencyStreamMotionCard(
    stream: LiveStreamRoom,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier
            .width(135.dp)
            .height(185.dp)
            .clip(RoundedCornerShape(18.dp))
            .clickable { onClick() },
        shape = RoundedCornerShape(18.dp),
        color = Color(0xFF140D26),
        border = BorderStroke(
            1.5.dp,
            Brush.verticalGradient(
                listOf(
                    AyerGold.copy(alpha = 0.8f),
                    AyerPrimary.copy(alpha = 0.6f),
                    AyerCyan.copy(alpha = 0.6f)
                )
            )
        ),
        shadowElevation = 8.dp
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            StreamRoomAmbientBackdrop(
                hostName = stream.hostName,
                imageResId = stream.imageResId,
                modifier = Modifier.fillMaxSize()
            )

            // Top Badges Row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(6.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = Color.Red.copy(alpha = 0.88f)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(5.dp)
                                .background(Color.White, CircleShape)
                        )
                        Spacer(modifier = Modifier.width(3.dp))
                        Text(text = stringResource(R.string.match_broadcast), fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color.White)
                    }
                }

                // Agency Badge
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = Color.Black.copy(alpha = 0.65f),
                    border = BorderStroke(0.5.dp, AyerGold.copy(alpha = 0.7f))
                ) {
                    Text(
                        text = "💎 ${stream.agencyName?.take(9) ?: stringResource(R.string.match_agency)}",
                        fontSize = 8.sp,
                        color = AyerGold,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp)
                    )
                }
            }

            // Bottom Info Overlay
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.BottomCenter)
                    .background(
                        Brush.verticalGradient(
                            listOf(Color.Transparent, Color.Black.copy(alpha = 0.92f))
                        )
                    )
                    .padding(horizontal = 8.dp, vertical = 6.dp)
            ) {
                Text(
                    text = stream.hostName,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                    maxLines = 1
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "👁️ ${stream.viewersCount}",
                        fontSize = 9.sp,
                        color = AyerCyan
                    )
                    Text(
                        text = stream.hostCountry,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        color = AyerGold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

// =========================================================================
// Modern Bottom Action Buttons Deck (High-End Beautiful UI)
// =========================================================================
