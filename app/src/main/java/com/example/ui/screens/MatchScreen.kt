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
import com.example.ui.MatchingStatus
import com.example.ui.coinPriceLabel
import com.example.ui.coinSurchargeLabel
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
fun MatchScreen(
    viewModel: AyerViewModel,
    userBalance: Int,
    matchingStatus: MatchingStatus,
    selectedGender: String,
    selectedCountry: String,
    selectedChatType: MatchChatType = MatchChatType.VIDEO,
    chatMessages: List<StreamMessage>,
    isTranslationEnabled: Boolean,
    onNavigateToStore: () -> Unit,
    onNavigateToLiveStream: ((LiveStreamRoom) -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    // Collect real-time messages from Firebase Firestore
    val firestoreMessages by viewModel.firestoreMatchMessages.collectAsStateWithLifecycle()
    val queueSize by viewModel.matchQueueSize.collectAsStateWithLifecycle()
    val waitSeconds by viewModel.matchWaitSeconds.collectAsStateWithLifecycle()
    val livekitLocalTrack by viewModel.livekitLocalVideoTrack.collectAsStateWithLifecycle()
    val livekitRemoteTrack by viewModel.livekitRemoteVideoTrack.collectAsStateWithLifecycle()
    val matchCharge by viewModel.matchCharge.collectAsStateWithLifecycle()
    val effectiveChatMessages = remember(firestoreMessages, chatMessages) {
        if (firestoreMessages.isNotEmpty()) {
            firestoreMessages.map { fMsg ->
                StreamMessage(
                    id = fMsg.id,
                    senderName = fMsg.senderName,
                    originalText = fMsg.text,
                    translatedText = fMsg.translatedText
                )
            }
        } else {
            chatMessages
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(HuhTheme.colors.background)
    ) {
        when (matchingStatus) {
            is MatchingStatus.Idle -> {
                IdleMatchingView(
                    viewModel = viewModel,
                    userBalance = userBalance,
                    selectedChatType = selectedChatType,
                    selectedGender = selectedGender,
                    selectedCountry = selectedCountry,
                    onNavigateToStore = onNavigateToStore,
                    onNavigateToLiveStream = onNavigateToLiveStream
                )
            }
            is MatchingStatus.Searching -> {
                SearchingReal3DGlobeView(
                    selectedChatType = selectedChatType,
                    selectedGender = selectedGender,
                    selectedCountry = selectedCountry,
                    queueSize = queueSize,
                    waitSeconds = waitSeconds,
                    matchCost = viewModel.calculateMatchCost(),
                    onCancel = { viewModel.endCurrentMatch() }
                )
            }
            is MatchingStatus.Found -> {
                PartnerFoundGlobeZoomView(
                    candidate = matchingStatus.candidate,
                    chatType = selectedChatType,
                    charge = matchCharge
                )
            }
            is MatchingStatus.Connected -> {
                ActiveMatchSessionView(
                    candidate = matchingStatus.candidate,
                    chatType = matchingStatus.chatType,
                    chatMessages = effectiveChatMessages,
                    isTranslationEnabled = isTranslationEnabled,
                    localVideoTrack = livekitLocalTrack,
                    remoteVideoTrack = livekitRemoteTrack,
                    liveKitEngine = viewModel.callLiveKitEngine,
                    onToggleMute = { muted -> viewModel.setBroadcastMuted(muted) },
                    onSwitchCamera = { front -> viewModel.switchBroadcastCamera(front) },
                    onReportPartner = { reason ->
                        viewModel.submitUserReport(
                            targetUserId = matchingStatus.candidate.id,
                            targetUserName = matchingStatus.candidate.name,
                            reason = reason,
                            details = "Reported from active random match"
                        )
                        viewModel.blockUser(matchingStatus.candidate.id)
                        viewModel.skipCurrentMatch()
                    },
                    onToggleTranslation = { viewModel.toggleTranslation() },
                    onSkip = { viewModel.skipCurrentMatch() },
                    onEnd = { viewModel.endCurrentMatch() },
                    onSendMessage = { text -> viewModel.sendMatchChatMessage(text) },
                    onStartPrivateCall = {
                        viewModel.startCallSession(
                            candidate = matchingStatus.candidate,
                            isVideo = (matchingStatus.chatType == MatchChatType.VIDEO)
                        )
                    }
                )
            }
        }
    }
}

/**
 * A country the user can filter matches by. [code] is the value the backend knows and the only
 * identity of the row; the display name always comes from resources through [countryDisplayName],
 * so no Arabic copy lives in this list.
 */
data class CountryFilterItem(
    val code: String,
    val flag: String
)

// The country surcharge used to be a literal 2 on every row here. It is the server's published
// figure now, shown from the price list rather than repeated per country (H158).
val AYER_AVAILABLE_COUNTRIES = listOf(
    CountryFilterItem("ANY", "🌐"),
    CountryFilterItem("SA", "🇸🇦"),
    CountryFilterItem("EG", "🇪🇬"),
    CountryFilterItem("AE", "🇦🇪"),
    CountryFilterItem("KW", "🇰🇼"),
    CountryFilterItem("QA", "🇶🇦"),
    CountryFilterItem("BH", "🇧🇭"),
    CountryFilterItem("OM", "🇴🇲"),
    CountryFilterItem("JO", "🇯🇴"),
    CountryFilterItem("MA", "🇲🇦")
)

@Composable
fun countryDisplayName(code: String): String = stringResource(
    when (code) {
        "SA" -> R.string.country_sa
        "EG" -> R.string.country_eg
        "AE" -> R.string.country_ae
        "KW" -> R.string.country_kw
        "QA" -> R.string.country_qa
        "BH" -> R.string.country_bh
        "OM" -> R.string.country_om
        "JO" -> R.string.country_jo
        "MA" -> R.string.country_ma
        else -> R.string.country_any
    }
)

@Composable
fun CompactTransparentFilterBar(
    selectedChatType: MatchChatType,
    onSelectChatType: (MatchChatType) -> Unit,
    selectedGender: String,
    onSelectGender: (String) -> Unit,
    selectedCountry: String,
    onSelectCountry: (String) -> Unit,
    matchCost: Int?,
    filterSurcharge: Int?,
    priceFor: (MatchChatType) -> Int?,
    modifier: Modifier = Modifier
) {
    var isChatTypeDropdownExpanded by remember { mutableStateOf(false) }
    var isGenderDropdownExpanded by remember { mutableStateOf(false) }
    var isCountryDropdownExpanded by remember { mutableStateOf(false) }

    // Smooth rotation transitions for dropdown arrows
    val chatTypeArrowRotation by animateFloatAsState(
        targetValue = if (isChatTypeDropdownExpanded) 180f else 0f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioLowBouncy, stiffness = Spring.StiffnessMediumLow),
        label = "chat_type_arrow_anim"
    )
    val genderArrowRotation by animateFloatAsState(
        targetValue = if (isGenderDropdownExpanded) 180f else 0f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioLowBouncy, stiffness = Spring.StiffnessMediumLow),
        label = "gender_arrow_anim"
    )
    val countryArrowRotation by animateFloatAsState(
        targetValue = if (isCountryDropdownExpanded) 180f else 0f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioLowBouncy, stiffness = Spring.StiffnessMediumLow),
        label = "country_arrow_anim"
    )

    // Tactile press scale animations
    val chatTypeScale by animateFloatAsState(
        targetValue = if (isChatTypeDropdownExpanded) 0.96f else 1.0f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium),
        label = "chat_type_scale"
    )
    val genderScale by animateFloatAsState(
        targetValue = if (isGenderDropdownExpanded) 0.96f else 1.0f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium),
        label = "gender_scale"
    )
    val countryScale by animateFloatAsState(
        targetValue = if (isCountryDropdownExpanded) 0.96f else 1.0f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium),
        label = "country_scale"
    )

    val currentCountryItem = AYER_AVAILABLE_COUNTRIES.find { it.code == selectedCountry }
        ?: AYER_AVAILABLE_COUNTRIES.first()

    val currentGenderTitle = when (selectedGender) {
        "FEMALE" -> stringResource(R.string.match_gender_female)
        "MALE" -> stringResource(R.string.match_gender_male)
        else -> stringResource(R.string.match_gender_all)
    }

    // Transparent Background, Single Horizontal Row with 3 dropdown menus (Chat Type, Gender, Country) + Cost Badge
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(Color.Transparent)
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        // 1. Chat Type Dropdown (فيديو / صوت / كتابة مع السعر)
        Box(modifier = Modifier.weight(1.05f)) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(36.dp)
                    .scale(chatTypeScale)
                    .clip(RoundedCornerShape(18.dp))
                    .clickable { isChatTypeDropdownExpanded = !isChatTypeDropdownExpanded }
                    .testTag("chat_type_filter_dropdown"),
                color = AyerPrimary.copy(alpha = 0.85f),
                shape = RoundedCornerShape(18.dp),
                border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.7f))
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 7.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "${selectedChatType.iconEmoji} ${selectedChatType.titleText().asString()}",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Icon(
                        imageVector = Icons.Default.ArrowDropDown,
                        contentDescription = stringResource(R.string.match_gender_menu_cd),
                        tint = AyerCyan,
                        modifier = Modifier
                            .size(17.dp)
                            .rotate(chatTypeArrowRotation)
                    )
                }
            }

            SmoothDropdownMenu(
                expanded = isChatTypeDropdownExpanded,
                onDismissRequest = { isChatTypeDropdownExpanded = false },
                containerColor = HuhTheme.colors.surfaceElevated,
                borderColor = AyerCyan.copy(alpha = 0.5f),
                minWidth = 160.dp
            ) {
                MatchChatType.entries.forEach { type ->
                    val isSelected = selectedChatType == type
                    SmoothDropdownMenuItem(
                        text = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(text = type.iconEmoji, fontSize = 16.sp)
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = type.title,
                                    fontSize = 12.sp,
                                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                    color = if (isSelected) AyerGold else HuhTheme.colors.textPrimary
                                )
                            }
                        },
                        trailingContent = {
                            // The server's price for this type, or nothing when it published none (H158).
                            coinPriceLabel(priceFor(type))?.let { label ->
                                Text(
                                    text = label,
                                    fontSize = 11.sp,
                                    color = AyerGold,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        },
                        isSelected = isSelected,
                        onClick = {
                            onSelectChatType(type)
                            isChatTypeDropdownExpanded = false
                        },
                        modifier = Modifier.testTag("chat_type_option_${type.code.lowercase()}")
                    )
                }
            }
        }

        // 2. Gender Dropdown (الكل / بنات / شباب مع السعر)
        Box(modifier = Modifier.weight(0.95f)) {
            val isGenderFiltered = selectedGender != "ANY"
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(36.dp)
                    .scale(genderScale)
                    .clip(RoundedCornerShape(18.dp))
                    .clickable { isGenderDropdownExpanded = !isGenderDropdownExpanded }
                    .testTag("gender_filter_dropdown"),
                color = if (isGenderFiltered) AyerSecondary.copy(alpha = 0.85f) else HuhTheme.colors.surfaceElevated.copy(alpha = 0.7f),
                shape = RoundedCornerShape(18.dp),
                border = if (isGenderFiltered) {
                    BorderStroke(1.dp, AyerGold.copy(alpha = 0.8f))
                } else {
                    BorderStroke(0.5.dp, HuhTheme.colors.outline.copy(alpha = 0.35f))
                }
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 7.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = currentGenderTitle,
                        fontSize = 11.sp,
                        fontWeight = if (isGenderFiltered) FontWeight.Bold else FontWeight.Medium,
                        color = HuhTheme.colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Icon(
                        imageVector = Icons.Default.ArrowDropDown,
                        contentDescription = stringResource(R.string.match_type_menu_cd),
                        tint = if (isGenderFiltered) AyerGold else AyerCyan,
                        modifier = Modifier
                            .size(17.dp)
                            .rotate(genderArrowRotation)
                    )
                }
            }

            SmoothDropdownMenu(
                expanded = isGenderDropdownExpanded,
                onDismissRequest = { isGenderDropdownExpanded = false },
                containerColor = HuhTheme.colors.surfaceElevated,
                borderColor = AyerCyan.copy(alpha = 0.5f),
                minWidth = 145.dp
            ) {
                // The surcharge is the figure the server published, and nothing when it published
                // none. "ANY" costs nothing extra, so it carries no figure (H158).
                val surcharge = coinSurchargeLabel(filterSurcharge)
                val genderOptions = listOf(
                    Triple("ANY", stringResource(R.string.match_gender_all), null as String?),
                    Triple("FEMALE", stringResource(R.string.match_gender_female), surcharge),
                    Triple("MALE", stringResource(R.string.match_gender_male), surcharge)
                )
                genderOptions.forEach { (code, title, costStr) ->
                    val isSelected = selectedGender == code
                    SmoothDropdownMenuItem(
                        text = {
                            Text(
                                text = title,
                                fontSize = 12.sp,
                                fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                color = if (isSelected) AyerGold else HuhTheme.colors.textPrimary
                            )
                        },
                        trailingContent = {
                            costStr?.let { label ->
                                Text(
                                    text = label,
                                    fontSize = 11.sp,
                                    color = AyerGold,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        },
                        isSelected = isSelected,
                        onClick = {
                            onSelectGender(code)
                            isGenderDropdownExpanded = false
                        },
                        modifier = Modifier.testTag("gender_option_${code.lowercase()}")
                    )
                }
            }
        }

        // 3. Country Dropdown (الدول مع السعر)
        Box(modifier = Modifier.weight(1.15f)) {
            val isCountryFiltered = selectedCountry != "ANY"
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(36.dp)
                    .scale(countryScale)
                    .clip(RoundedCornerShape(18.dp))
                    .clickable { isCountryDropdownExpanded = !isCountryDropdownExpanded }
                    .testTag("country_filter_dropdown"),
                color = if (isCountryFiltered) AyerSecondary.copy(alpha = 0.85f) else HuhTheme.colors.surfaceElevated.copy(alpha = 0.7f),
                shape = RoundedCornerShape(18.dp),
                border = if (isCountryFiltered) {
                    BorderStroke(1.dp, AyerGold.copy(alpha = 0.8f))
                } else {
                    BorderStroke(0.5.dp, HuhTheme.colors.outline.copy(alpha = 0.35f))
                }
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 7.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.match_country_chip, currentCountryItem.flag, countryDisplayName(currentCountryItem.code)),
                        fontSize = 11.sp,
                        fontWeight = if (isCountryFiltered) FontWeight.Bold else FontWeight.Medium,
                        color = HuhTheme.colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Icon(
                        imageVector = Icons.Default.ArrowDropDown,
                        contentDescription = stringResource(R.string.match_country_menu_cd),
                        tint = if (isCountryFiltered) AyerGold else AyerCyan,
                        modifier = Modifier
                            .size(17.dp)
                            .rotate(countryArrowRotation)
                    )
                }
            }

            SmoothDropdownMenu(
                expanded = isCountryDropdownExpanded,
                onDismissRequest = { isCountryDropdownExpanded = false },
                containerColor = HuhTheme.colors.surfaceElevated,
                borderColor = AyerCyan.copy(alpha = 0.5f),
                minWidth = 175.dp
            ) {
                AYER_AVAILABLE_COUNTRIES.forEach { country ->
                    val isPicked = selectedCountry == country.code
                    SmoothDropdownMenuItem(
                        text = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(text = country.flag, fontSize = 16.sp)
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = countryDisplayName(country.code),
                                    fontSize = 12.sp,
                                    fontWeight = if (isPicked) FontWeight.Bold else FontWeight.Normal,
                                    color = if (isPicked) AyerGold else HuhTheme.colors.textPrimary
                                )
                            }
                        },
                        trailingContent = {
                            // The same published surcharge as the gender rows; the per-country literal
                            // is gone (H158).
                            val countrySurcharge = if (country.code == "ANY") null else filterSurcharge
                            coinSurchargeLabel(countrySurcharge)?.let { label ->
                                Text(
                                    text = label,
                                    fontSize = 11.sp,
                                    color = AyerGold,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        },
                        isSelected = isPicked,
                        onClick = {
                            onSelectCountry(country.code)
                            isCountryDropdownExpanded = false
                        },
                        modifier = Modifier.testTag("country_option_${country.code.lowercase()}")
                    )
                }
            }
        }

        // 4. Total Match Cost Tag in same row
        // The total, only when the server has published a price for it: an unknown price shows no
        // badge rather than a zero or a dash (H158).
        coinPriceLabel(matchCost)?.let { label ->
            Surface(
                modifier = Modifier
                    .height(36.dp)
                    .testTag("total_match_cost_badge"),
                color = HuhTheme.colors.surfaceElevated,
                shape = RoundedCornerShape(18.dp),
                border = BorderStroke(1.dp, AyerGold.copy(alpha = 0.6f))
            ) {
                Box(
                    modifier = Modifier
                        .padding(horizontal = 9.dp)
                        .fillMaxHeight(),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = label,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = AyerGold
                    )
                }
            }
        }
    }
}

@Composable
fun IdleMatchingView(
    viewModel: AyerViewModel,
    userBalance: Int,
    selectedChatType: MatchChatType,
    selectedGender: String,
    selectedCountry: String,
    onNavigateToStore: () -> Unit,
    onNavigateToLiveStream: ((LiveStreamRoom) -> Unit)? = null
) {
    val matchCost = viewModel.calculateMatchCost()
    val liveStreams by viewModel.liveStreams.collectAsStateWithLifecycle()
    var showAgencyClipManager by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        viewModel.refreshLiveStreams()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        // Compact Transparent Single-Row Filter Bar with 3 Dropdown Menus
        CompactTransparentFilterBar(
            selectedChatType = selectedChatType,
            onSelectChatType = { viewModel.setChatTypeFilter(it) },
            selectedGender = selectedGender,
            onSelectGender = { viewModel.setGenderFilter(it) },
            selectedCountry = selectedCountry,
            onSelectCountry = { viewModel.setCountryFilter(it) },
            matchCost = matchCost,
            filterSurcharge = viewModel.matchFilterSurcharge(),
            priceFor = { viewModel.matchCostFor(it) }
        )

        Spacer(modifier = Modifier.weight(1f))

        // CENTER STAGE: Agency Streams Moving Behind the Realistic 3D Globe
        // Clean, immaculate 3D globe with ZERO text overlays on its surface!
        // Stays stationary when idle; spins ONLY when clicked or searching!
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(290.dp),
            contentAlignment = Alignment.Center
        ) {
            // LAYER 1 (BEHIND GLOBE): Moving Agency Streams Carousel elevated slightly higher
            AgencyStreamsMovingBehindGlobe(
                agencyStreams = liveStreams.ifEmpty { viewModel.getLiveStreams() },
                onStreamClick = { stream ->
                    onNavigateToLiveStream?.invoke(stream) ?: viewModel.openLiveStream(stream)
                },
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .offset(y = (-14).dp)
            )

            // LAYER 2 (FOREGROUND): Realistic 3D Globe lowered down slightly
            // Clean holographic sphere: No text/clutter on top. Spins only on user interaction!
            Real3DGlobe(
                size = 195.dp,
                isSearching = false,
                onClick = { viewModel.startRandomMatch() },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .offset(y = 26.dp)
            )
        }

        Spacer(modifier = Modifier.height(14.dp))

        // Interactive Pulse Cue: Clicking the globe starts matching!
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = HuhTheme.colors.surfaceElevated.copy(alpha = 0.85f),
            border = BorderStroke(1.dp, AyerCyan.copy(alpha = 0.45f)),
            modifier = Modifier
                .clickable { viewModel.startRandomMatch() }
                .padding(vertical = 2.dp)
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = stringResource(R.string.match_tap_globe_hint),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    color = AyerCyan
                )
                Spacer(modifier = Modifier.width(6.dp))
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .background(AyerGold, CircleShape)
                )
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        // Agency Streams Interactive Indicator & 4s Clip Ticker
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(16.dp))
                .background(HuhTheme.colors.surfaceElevated)
                .border(1.dp, AyerGold.copy(alpha = 0.35f), RoundedCornerShape(16.dp))
                .clickable { showAgencyClipManager = true }
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.match_agency_stream_legend),
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                color = AyerGold
            )
            Spacer(modifier = Modifier.width(6.dp))
            Icon(
                imageVector = Icons.Default.Movie,
                contentDescription = stringResource(R.string.match_customize_4s),
                tint = AyerCyan,
                modifier = Modifier.size(14.dp)
            )
        }

        Spacer(modifier = Modifier.height(8.dp))

        Text(
            text = stringResource(R.string.match_random_humans),
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            color = HuhTheme.colors.textPrimary,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(3.dp))
        Text(
            text = stringResource(R.string.match_quality_line),
            fontSize = 11.sp,
            color = HuhTheme.colors.textTertiary,
            textAlign = TextAlign.Center
        )

        Spacer(modifier = Modifier.weight(1f))

        // MODERN HORIZONTAL ACTION BUTTONS SUITE (BEAUTIFUL UI)
        MatchScreenBottomActionDeck(
            matchCost = matchCost,
            voiceMatchCost = viewModel.matchCostFor(MatchChatType.VOICE),
            onStartMatch = { viewModel.startRandomMatch() },
            onVoiceMatch = { viewModel.startVoiceMatch() },
            onVipMatch = { viewModel.startVipMatch() },
            onOpenClipManager = { showAgencyClipManager = true }
        )

        Spacer(modifier = Modifier.height(8.dp))
    }

    if (showAgencyClipManager) {
        AgencyClipManagerDialog(
            liveStreams = liveStreams.ifEmpty { viewModel.getLiveStreams() },
            onSaveClip = { streamId, title, agency, seconds ->
                viewModel.updateStreamPreviewClip(streamId, title, agency, seconds)
            },
            onDismiss = { showAgencyClipManager = false }
        )
    }
}

@Composable
fun ActiveMatchSessionView(
    candidate: MatchCandidate,
    chatType: MatchChatType,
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
    when (chatType) {
        MatchChatType.VIDEO -> {
            ActiveMatchVideoContent(
                candidate = candidate,
                chatMessages = chatMessages,
                isTranslationEnabled = isTranslationEnabled,
                localVideoTrack = localVideoTrack,
                remoteVideoTrack = remoteVideoTrack,
                liveKitEngine = liveKitEngine,
                onToggleMute = onToggleMute,
                onSwitchCamera = onSwitchCamera,
                onReportPartner = onReportPartner,
                onToggleTranslation = onToggleTranslation,
                onSkip = onSkip,
                onEnd = onEnd,
                onSendMessage = onSendMessage,
                onStartPrivateCall = onStartPrivateCall
            )
        }
        MatchChatType.VOICE -> {
            ActiveMatchVoiceContent(
                candidate = candidate,
                chatMessages = chatMessages,
                isTranslationEnabled = isTranslationEnabled,
                onToggleTranslation = onToggleTranslation,
                onSkip = onSkip,
                onEnd = onEnd,
                onSendMessage = onSendMessage
            )
        }
        MatchChatType.TEXT -> {
            ActiveMatchTextContent(
                candidate = candidate,
                chatMessages = chatMessages,
                isTranslationEnabled = isTranslationEnabled,
                onToggleTranslation = onToggleTranslation,
                onSkip = onSkip,
                onEnd = onEnd,
                onSendMessage = onSendMessage
            )
        }
    }
}

/**
 * Backward compatibility wrapper for ActiveMatchVideoView.
 */
@Composable
fun ActiveMatchVideoView(
    candidate: MatchCandidate,
    chatMessages: List<StreamMessage>,
    isTranslationEnabled: Boolean,
    onToggleTranslation: () -> Unit,
    onSkip: () -> Unit,
    onEnd: () -> Unit,
    onSendMessage: (String) -> Unit
) {
    ActiveMatchSessionView(
        candidate = candidate,
        chatType = MatchChatType.VIDEO,
        chatMessages = chatMessages,
        isTranslationEnabled = isTranslationEnabled,
        onToggleTranslation = onToggleTranslation,
        onSkip = onSkip,
        onEnd = onEnd,
        onSendMessage = onSendMessage
    )
}

// =========================================================================
// Agency Streams Behind Globe Carousel with 4-Second Animated Motion Loops
// =========================================================================
