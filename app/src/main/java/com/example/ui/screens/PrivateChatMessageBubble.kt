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
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
import com.example.data.ChatMediaThumbnails
import com.example.data.model.FriendItem
import com.example.data.model.PrivateChatMessage
import com.example.ui.AyerViewModel
import com.example.ui.components.SmoothDropdownMenu
import com.example.ui.components.SmoothDropdownMenuItem
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerGold
import com.example.ui.theme.AyerPrimary
import com.example.ui.theme.HuhTheme
import com.example.util.PAID_MEDIA_STAGES
import com.example.util.PaidMediaStageGate
import com.example.util.MediaImageHelper
import com.example.util.VoiceAudioHelper
import com.example.util.recipientMayRenderMedia
import com.example.util.showsRevokedPaidMedia
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
@Composable
fun ChatMessageBubble(
    message: PrivateChatMessage,
    currentUserUid: String = "",
    isPlayingVoice: Boolean = false,
    onToggleVoicePlay: () -> Unit = {},
    onTranslate: (String) -> Unit = {},
    paidMediaEnabled: Boolean = false,
    // stage 1..4 unlocks one paid slice; null unlocks everything still locked. The callback
    // reports whether the charge actually succeeded, so the gesture never marks a slice as taken
    // that the buyer never paid for (H35).
    onUnlock: (Int?, (Boolean) -> Unit) -> Unit,
    loadUnlockProgress: (suspend () -> Float?)? = null,
    /** H33: the server's published stage schedule for this message, when it has one. */
    paidMediaStageContract: com.example.data.repository.AyerRepository.PaidMediaStageContract? = null,
    /** The server's own paid-stage count for this message, so the wipe jumps to it directly. */
    serverPaidStage: Int? = null,
    onReportMedia: (() -> Unit)? = null,
    // A buyer asking for their coins back; the server decides and sends the sentence.
    onRequestRefund: (() -> Unit)? = null,
    // True when the server charged this buyer and then failed to deliver the copy: the message is
    // still locked, so isUnlocked alone would hide the refund from the only person who needs it.
    buyerCharged: Boolean = false,
    // The server's price when the seller moved it after this bubble drew the old one.
    priceCoinsOverride: Int? = null,
    // The seller deleted this content: the server refuses every unlock with a 410 and never
    // changes the message, so the bubble shows it as gone instead of offering an unlock that
    // cannot succeed.
    mediaGone: Boolean = false,
    // The signed thumbnail for this image, asked for once per message. Null means "no thumbnail":
    // the bubble then renders the URI it already has, exactly as before the pipeline existed.
    loadMediaThumb: (suspend () -> String?)? = null
) {
    val isMe = message.senderId == "me" ||
        (currentUserUid.isNotBlank() && message.senderId == currentUserUid)
    val bubbleScope = rememberCoroutineScope()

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

                // A refunded unlock is revoked for the buyer: the uri is dropped here, before
                // anything reaches the image loader, so a refresh or a restart cannot serve the
                // pixels back out of the disk cache. The seller's own copy is untouched.
                val paidRevoked = showsRevokedPaidMedia(isMe = isMe, unlockRevoked = message.unlockRevoked)
                // The server's 512 px thumbnail, when it made one for this image. Asked once per
                // message and kept for the life of its signature; a paid image is excluded by
                // ChatMediaThumbnails.eligible, so the paid gate below stays the only thing that
                // decides what a buyer may see.
                var thumbUrl by remember(message.id) { mutableStateOf<String?>(null) }
                LaunchedEffect(message.id, message.mediaThumbPath) {
                    val load = loadMediaThumb ?: return@LaunchedEffect
                    thumbUrl = ChatMediaThumbnails.urlFor(
                        key = message.id,
                        thumbPath = message.mediaThumbPath,
                        mediaPriceCoins = message.mediaPriceCoins,
                        mediaKind = message.mediaKind
                    ) { load() }
                }
                val mediaModel: Any? =
                    if (paidRevoked) null else MediaImageHelper.toCoilModel(thumbUrl ?: message.mediaUri, message.mediaResId)
                // A paid image is withheld from the buyer until the server charges them:
                // the message carries only the price, so the bubble must still render.
                val paidLocked = !isMe && !message.isUnlocked && message.mediaPriceCoins > 0
                // Pixels this buyer may see. A locked image used to be loaded from whatever URI
                // the message carried and hidden behind Modifier.blur(22.dp) - a no-op below
                // API 31 while minSdk is 24, and never a gate on any API, because the bytes were
                // already on the device. Only what the server delivered after charging
                // (delivered_paid/, one tier per paid stage) is rendered now; with nothing
                // delivered there is no model at all, so there is nothing to hide.
                // One gate, in PaidMediaGate: the sender sees their own, a recipient sees only what
                // the server delivered after charging (or an older message they were charged for),
                // and a mediaUri with no delivery behind it - a free image written by a modified
                // client, a data URI - is no model at all.
                val paidImageModel: Any? = mediaModel?.takeIf {
                    recipientMayRenderMedia(isMe, message.isUnlocked, message.mediaUri)
                }
                if (paidRevoked) {
                    // The unlock was revoked after a refund. One neutral placeholder, and no
                    // unlock button and no refund button: there is nothing left to open and
                    // nothing left to ask for.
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
                            text = stringResource(R.string.chat_media_unlock_revoked),
                            color = Color.White.copy(alpha = 0.8f),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                } else if (message.mediaKind == "video" && !message.mediaRemovedByModeration && !mediaGone) {
                    Spacer(modifier = Modifier.height(6.dp))
                    PaidVideoBubble(
                        message = message,
                        isMe = isMe,
                        paidMediaEnabled = paidMediaEnabled,
                        onUnlock = { stage -> onUnlock(stage) { } },
                        loadUnlockProgress = loadUnlockProgress,
                        nextStagePriceCoins = paidMediaStageContract?.nextStagePriceCoins,
                        deliveredStage = paidMediaStageContract?.deliveredStage
                    )
                } else if (message.mediaRemovedByModeration || mediaGone) {
                    // Moderation took this image down, or the seller deleted it; nobody sees a dead
                    // image and nobody is offered an unlock that cannot succeed.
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
                            text = stringResource(
                                if (message.mediaRemovedByModeration) {
                                    R.string.chat_media_removed_by_moderation
                                } else {
                                    R.string.chat_media_removed_by_seller
                                }
                            ),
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
                        // Only a confirmed charge moves this forward: marking the stage on the
                        // gesture is what left a failed unlock unretryable (H35).
                        val stageGate = remember { PaidMediaStageGate() }
                        // The refusal body carries the server's paid stage, so the snap does not
                        // have to wait for a second read.
                        LaunchedEffect(serverPaidStage) {
                            val paid = serverPaidStage ?: return@LaunchedEffect
                            if (paid > stageGate.paidStage) {
                                stageGate.confirmPaidStage(paid)
                                scratchProgress = stageGate.revealedFraction()
                            }
                        }
                        if (!message.isUnlocked && !isMe) {
                            LaunchedEffect(message.id) {
                                if (loadUnlockProgress != null) {
                                    loadUnlockProgress()?.let { paid ->
                                        if (paid > scratchProgress) {
                                            scratchProgress = paid
                                            stageGate.confirmPaidStage((paid * PAID_MEDIA_STAGES).toInt())
                                        }
                                    }
                                }
                            }
                        }
                        if (message.isUnlocked || isMe) {
                            // A delivered link can still fail: expired signature, dead network, an
                            // object that is gone. The buyer paid for these pixels, so a failure
                            // says so and offers a retry instead of leaving an empty box. A retry
                            // that fails again on the same URL ends the loop: the object is not
                            // coming back, so the bubble says so plainly and stops offering a
                            // button that cannot work.
                            // The count belongs to the URL, not to the message: the server hands
                            // out a new signed URL for the same message on a tier upgrade or a
                            // re-sign, and a terminal state carried across that change would leave
                            // a paid buyer with a dead bubble for a URL that would have loaded.
                            val loadTracker = remember(message.id) { PaidMediaLoadTracker() }
                            SideEffect { loadTracker.onUrl(message.mediaUri) }
                            var mediaLoadFinished by remember(message.id, message.mediaUri) { mutableStateOf(false) }
                            var mediaLoadFailed by remember(message.id, message.mediaUri) { mutableStateOf(false) }
                            var mediaReloadKey by remember(message.id, message.mediaUri) { mutableIntStateOf(0) }
                            val deliveryState = paidMediaDeliveryState(
                                hasModel = mediaModel != null,
                                loadFinished = mediaLoadFinished,
                                loadFailed = mediaLoadFailed,
                                failedAttempts = loadTracker.failures
                            )
                            if (deliveryState == PaidMediaDeliveryState.UNAVAILABLE) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(Color(0xFF2A2438))
                                        .testTag("pchat_paid_image_unavailable"),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(
                                        text = stringResource(R.string.pchat_media_unavailable),
                                        color = Color.White,
                                        fontSize = 12.sp
                                    )
                                }
                            } else if (deliveryState == PaidMediaDeliveryState.FAILED) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(Color(0xFF2A2438))
                                        .testTag("pchat_paid_image_failed"),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        Text(
                                            text = stringResource(R.string.pchat_media_load_failed),
                                            color = Color.White,
                                            fontSize = 12.sp
                                        )
                                        Spacer(modifier = Modifier.height(6.dp))
                                        Button(onClick = {
                                            mediaLoadFinished = false
                                            mediaLoadFailed = false
                                            // With no model there is nothing to refetch, so the tap
                                            // itself is the attempt that counts.
                                            if (mediaModel == null) loadTracker.onRetryWithNoModel()
                                            mediaReloadKey += 1
                                        }) {
                                            Text(stringResource(R.string.pchat_media_retry))
                                        }
                                    }
                                }
                            } else {
                                // A new key gives the loader a fresh request; a failed load is not
                                // cached, so the retry actually refetches.
                                key(mediaReloadKey) {
                                    AsyncImage(
                                        model = mediaModel,
                                        contentDescription = if (isMe) stringResource(R.string.pchat_image_sent) else stringResource(R.string.pchat_image_revealed),
                                        modifier = Modifier.fillMaxSize(),
                                        contentScale = ContentScale.Crop,
                                        onSuccess = {
                                            mediaLoadFinished = true
                                            mediaLoadFailed = false
                                        },
                                        onError = {
                                            mediaLoadFinished = true
                                            mediaLoadFailed = true
                                            loadTracker.onFailure()
                                        }
                                    )
                                }
                            }
                        } else {
                            Box(modifier = Modifier.fillMaxSize()) {
                                if (paidImageModel != null) {
                                    AsyncImage(
                                        model = paidImageModel,
                                        contentDescription = stringResource(R.string.pchat_image_locked),
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .testTag("pchat_paid_image_tier"),
                                        contentScale = ContentScale.Crop
                                    )
                                } else {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .background(Color(0xFF2A2438))
                                            .testTag("pchat_paid_image_placeholder")
                                    )
                                }

                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(Color.Black.copy(alpha = 0.65f * (1f - scratchProgress * 0.75f)))
                                        .pointerInput(paidMediaEnabled) {
                                            if (paidMediaEnabled) {
                                                detectDragGestures(
                                                    onDragEnd = { stageGate.release() },
                                                    onDragCancel = { stageGate.release() }
                                                ) { change, _ ->
                                                    change.consume()
                                                    scratchProgress = (scratchProgress + 0.05f).coerceAtMost(1f)
                                                    val wanted = (scratchProgress * PAID_MEDIA_STAGES).toInt()
                                                        .coerceIn(1, PAID_MEDIA_STAGES)
                                                    if (scratchProgress >= wanted * (1f / PAID_MEDIA_STAGES) && !message.isUnlocked) {
                                                        val stage = stageGate.nextRequestableStage(wanted)
                                                        if (stageGate.shouldRequest(stage)) {
                                                            onUnlock(stage) { succeeded ->
                                                                stageGate.settle(stage, succeeded)
                                                                if (!succeeded) {
                                                                    // Not paid for: pull the reveal back to what was, so the wipe
                                                                    // cannot keep opening an unpaid quarter and the next gesture
                                                                    // retries that stage.
                                                                    scratchProgress = stageGate.revealedFraction()
                                                                    // A refusal can also mean this screen's idea of what is paid
                                                                    // is behind the server's - a stage paid from another device,
                                                                    // or a sequence refusal that charged nothing. Re-read the
                                                                    // server's count, or the next gesture asks for the same stage
                                                                    // and is refused again with nothing to show the buyer.
                                                                    bubbleScope.launch {
                                                                        loadUnlockProgress?.invoke()?.let { paid ->
                                                                            val paidStage = (paid * PAID_MEDIA_STAGES).toInt()
                                                                            if (paidStage > stageGate.paidStage) {
                                                                                stageGate.confirmPaidStage(paidStage)
                                                                                scratchProgress = stageGate.revealedFraction()
                                                                            }
                                                                        }
                                                                    }
                                                                }
                                                            }
                                                        }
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
                                            // Hole 4: the number on the veil is the charge the
                                            // button will actually make, from the server's
                                            // schedule - the unpaid remainder once stages are paid,
                                            // not the total the buyer already paid part of.
                                            text = if (paidMediaEnabled) stringResource(
                                                R.string.pchat_unlock_cost,
                                                com.example.data.repository.AyerRepository.paidMediaNextCharge(
                                                    priceCoinsOverride ?: message.mediaPriceCoins,
                                                    null,
                                                    paidMediaStageContract
                                                )
                                            ) else stringResource(R.string.pchat_paid_media_paused),
                                            color = AyerGold,
                                            fontWeight = FontWeight.SemiBold,
                                            fontSize = 12.sp
                                        )
                                        Spacer(modifier = Modifier.height(8.dp))
                                        Button(
                                            onClick = { onUnlock(null) { } },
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
                // Nothing to report once the content is gone: mediaGone means the seller deleted it, so
                // the server answers every unlock with 410 and there is no file to open. The refund line
                // below deliberately does NOT take this condition: a buyer who paid for content they can
                // no longer see still needs the path to their coins.
                if (!isMe && message.mediaPriceCoins > 0 && !message.mediaRemovedByModeration && !mediaGone && !paidRevoked && onReportMedia != null) {
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = "إبلاغ 🚩",
                        color = com.example.ui.theme.BubbleSecondaryText.onBubble(message.bgColorHex),
                        fontSize = 10.sp,
                        modifier = Modifier
                            .align(Alignment.End)
                            .testTag("pchat_report_media")
                            .clickable { onReportMedia() }
                    )
                }
                // Only a buyer who paid can ask, and only for content they can still see:
                // anything the platform removed is refunded without asking.
                if (!isMe && message.mediaPriceCoins > 0 && (message.isUnlocked || buyerCharged) &&
                    !message.mediaRemovedByModeration && !paidRevoked && onRequestRefund != null
                ) {
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = stringResource(R.string.pchat_request_refund),
                        color = com.example.ui.theme.BubbleSecondaryText.onBubble(message.bgColorHex),
                        fontSize = 10.sp,
                        modifier = Modifier
                            .align(Alignment.End)
                            .testTag("pchat_request_refund")
                            .clickable { onRequestRefund() }
                    )
                }
                // The seller's own paid listing, when the backend recorded that a delivery did not
                // arrive. The count lives on the protected document, which only the sender can read,
                // so this line exists in the seller's copy of the chat and nowhere else - a buyer's
                // bubble carries zero and never reaches here. It says what the file did not do, not
                // who failed to receive it: the count is per chat, a chat is one buyer, and naming
                // or counting buyers would be per-buyer detail on a surface that cannot answer for
                // it. No digits, no stage, no reason - the backend cannot tell a replaced object
                // from a transient storage failure. Nor when the content is gone: `mediaGone` puts
                // the removed box in place of the media, and a delivery line under a file that no
                // longer exists would be a second sentence about a thing that is not there.
                if (isMe && message.mediaPriceCoins > 0 && !message.mediaRemovedByModeration &&
                    !mediaGone && message.deliveryFailureCount > 0
                ) {
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = stringResource(R.string.pchat_delivery_failed),
                        color = com.example.ui.theme.BubbleSecondaryText.onBubble(message.bgColorHex),
                        fontSize = 10.sp,
                        modifier = Modifier
                            .align(Alignment.End)
                            .testTag("pchat_delivery_failed")
                    )
                }
            }
        }
    }
}
