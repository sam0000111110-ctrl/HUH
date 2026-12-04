package com.example.ui.screens

import android.view.ViewGroup
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import com.example.data.model.PrivateChatMessage

/** Price of one stage, same rounding as the server and the image reveal. */
internal fun videoStageCost(price: Int, stage: Int): Int {
    val target = { s: Int -> Math.round(price * s / 4f) }
    return target(stage) - target(stage - 1)
}

/**
 * Paid video bubble. The video is bought by playback time in four steps (25/50/75/100%).
 * Each step charges that slice of the price and the server delivers a longer file, which
 * this bubble plays. Nothing is unlocked locally: the buyer only ever holds what the
 * server delivered after charging.
 */
@Composable
fun PaidVideoBubble(
    message: PrivateChatMessage,
    isMe: Boolean,
    paidMediaEnabled: Boolean,
    onUnlock: (Int) -> Unit,
    loadUnlockProgress: (suspend () -> Float?)?
) {
    val seconds = (message.mediaDurationMs / 1000L).toInt()
    var paidStages by remember { mutableStateOf(if (message.isUnlocked) 4 else 0) }
    if (!isMe && !message.isUnlocked) {
        LaunchedEffect(message.id, message.mediaUri) {
            loadUnlockProgress?.invoke()?.let { paid ->
                paidStages = maxOf(paidStages, (paid * 4).toInt())
            }
        }
    }
    if (message.isUnlocked) paidStages = 4

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color(0xFF2A2438))
            .padding(8.dp)
    ) {
        val playable = !isMe && !message.mediaUri.isNullOrBlank() && message.mediaUri!!.contains("delivered_paid")
        if (playable) {
            VideoPlayer(url = message.mediaUri!!)
        } else {
            Box(
                modifier = Modifier.fillMaxWidth().height(110.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = if (isMe) "🎬 فيديو مغلق بسعر ${message.mediaPriceCoins} نقطة" else "🎬 فيديو مغلق",
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 14.sp
                )
            }
        }
        if (!isMe && paidStages < 4) {
            Spacer(modifier = Modifier.height(6.dp))
            val next = paidStages + 1
            val percent = next * 25
            val cost = videoStageCost(message.mediaPriceCoins, next)
            Text(
                text = if (seconds > 0) "المشاهدة بالمراحل: ${paidStages * 25}% مدفوع من ${seconds} ثانية" else "المشاهدة بالمراحل: ${paidStages * 25}% مدفوع",
                color = Color.White.copy(alpha = 0.7f),
                fontSize = 11.sp
            )
            Spacer(modifier = Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Button(
                    onClick = { onUnlock(next) },
                    enabled = paidMediaEnabled,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFC107)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text(
                        text = if (paidMediaEnabled) "افتح حتى $percent% ($cost نقطة)" else "متوقف مؤقتاً",
                        color = Color.Black,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}

@Composable
private fun VideoPlayer(url: String) {
    val context = LocalContext.current
    val player = remember { ExoPlayer.Builder(context).build() }
    // A new stage delivers a new URL: swap the source but keep the buyer's place.
    LaunchedEffect(url) {
        val position = player.currentPosition
        player.setMediaItem(MediaItem.fromUri(url), position)
        player.prepare()
    }
    DisposableEffect(Unit) {
        onDispose { player.release() }
    }
    AndroidView(
        modifier = Modifier.fillMaxWidth().height(180.dp),
        factory = { ctx ->
            PlayerView(ctx).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                this.player = player
            }
        }
    )
}
