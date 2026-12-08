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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import com.example.R
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalContext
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
import com.example.ui.paidMediaPriceBounds
import com.example.util.MediaImageHelper
import com.example.util.VoiceAudioHelper
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
// The price windows live in one place, com.example.ui.paidMediaPriceBounds: the chat-media window
// (1..1000, firestore.rules:233-236) and the paid-video window (50..600, the backend's own bounds).
// This file used to declare its own copy of the ceiling, and a video priced by it was accepted here
// and refused at unlock (H31).

/**
 * The price the buyer will be charged, or null when the field does not name one.
 *
 * This used to be `(priceStr.toIntOrNull() ?: 50).coerceAtLeast(1)` inline at the send button: an
 * empty field sold the image at 50 coins and an overflowing one did the same, so the seller got a
 * price nobody typed (H31). A field that names no price now names no price.
 */
/**
 * The window a paid video may sit in, and the same numbers the picker label promises the seller.
 * Nothing checked them before: the dialog accepted whatever clip the picker returned, so a buyer
 * could pay for four seconds and receive a minute (H32).
 */
internal const val MIN_PAID_VIDEO_MS = 4_000L
internal const val MAX_PAID_VIDEO_MS = 30_000L

/** True only for a clip whose length is known and inside the promised window. */
internal fun paidVideoDurationIsAcceptable(durationMs: Long?): Boolean =
    durationMs != null && durationMs in MIN_PAID_VIDEO_MS..MAX_PAID_VIDEO_MS

internal fun paidMediaPriceOrNull(
    input: String,
    bounds: IntRange = paidMediaPriceBounds(isVideo = false)
): Int? {
    val parsed = input.trim().toIntOrNull() ?: return null
    return if (parsed in bounds) parsed else null
}

@Composable
fun SendPaidMediaDialog(
    onDismiss: () -> Unit,
    onSend: (mediaUri: String, priceCoins: Int) -> Unit,
    videoEnabled: Boolean = false,
    onSendVideo: ((videoUri: android.net.Uri, priceCoins: Int) -> Unit)? = null
) {
    val context = LocalContext.current
    var selectedVideoUri by remember { mutableStateOf<android.net.Uri?>(null) }
    var videoDurationError by remember { mutableStateOf(false) }
    val videoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val durationMs = runCatching {
            val retriever = android.media.MediaMetadataRetriever()
            try {
                retriever.setDataSource(context, uri)
                retriever.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)
                    ?.toLongOrNull()
            } finally {
                retriever.release()
            }
        }.getOrNull()
        if (paidVideoDurationIsAcceptable(durationMs)) {
            selectedVideoUri = uri
            videoDurationError = false
        } else {
            // A clip whose length cannot be read is refused too: the promise is the window, and an
            // unknown length cannot be inside it.
            selectedVideoUri = null
            videoDurationError = true
        }
    }
    var priceStr by remember { mutableStateOf("50") }
    var selectedMediaUri by remember { mutableStateOf<String?>(null) }
    var mediaError by remember { mutableStateOf<String?>(null) }
    var priceError by remember { mutableStateOf(false) }
    // A video is priced by the video's own window, an image by the chat-media window (H31).
    val priceBounds = paidMediaPriceBounds(
        isVideo = videoEnabled && onSendVideo != null && selectedVideoUri != null && selectedMediaUri == null
    )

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

                if (videoDurationError) {
                    Text(
                        text = stringResource(
                            R.string.pchat_video_duration_invalid,
                            MIN_PAID_VIDEO_MS / 1000,
                            MAX_PAID_VIDEO_MS / 1000
                        ),
                        color = HuhTheme.colors.error,
                        fontSize = 12.sp,
                        modifier = Modifier.testTag("pchat_video_duration_error")
                    )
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
                    onValueChange = { priceStr = it.filter { ch -> ch.isDigit() }; priceError = false },
                    isError = priceError,
                    label = { Text(stringResource(R.string.pchat_coin_price), color = HuhTheme.colors.textSecondary) },
                    shape = RoundedCornerShape(12.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = HuhTheme.colors.gold,
                        unfocusedBorderColor = HuhTheme.colors.outline,
                        focusedTextColor = HuhTheme.colors.textPrimary,
                        unfocusedTextColor = HuhTheme.colors.textPrimary
                    )
                )
                if (priceError) {
                    Text(
                        text = stringResource(
                            R.string.pchat_price_out_of_range,
                            priceBounds.first,
                            priceBounds.last
                        ),
                        color = HuhTheme.colors.error,
                        fontSize = 12.sp,
                        modifier = Modifier.testTag("pchat_price_error")
                    )
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val p = paidMediaPriceOrNull(priceStr, priceBounds)
                    if (p == null) {
                        priceError = true
                        return@Button
                    }
                    val video = selectedVideoUri
                    if (video != null && selectedMediaUri == null && onSendVideo != null) {
                        onSendVideo(video, p)
                        return@Button
                    }
                    val uri = selectedMediaUri ?: return@Button
                    // The picker no longer base64-encodes the picture: the local uri goes to the
                    // view model, which uploads it to Storage and keeps the data URI only as the
                    // offline fallback. Encoding here was what forced the 175 KB ceiling onto the
                    // normal path.
                    onSend(uri, p)
                },
                enabled = selectedMediaUri != null || selectedVideoUri != null,
                colors = ButtonDefaults.buttonColors(containerColor = HuhTheme.colors.gold)
            ) {
                Text(stringResource(R.string.pchat_send_now), color = Color.Black, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.pchat_cancel), color = HuhTheme.colors.textSecondary)
            }
        },
        containerColor = HuhTheme.colors.surface
    )
}
