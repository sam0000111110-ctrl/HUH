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
