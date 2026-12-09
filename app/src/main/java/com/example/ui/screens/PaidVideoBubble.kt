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
import androidx.compose.runtime.mutableIntStateOf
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
import com.example.util.isDeliveredPaidUri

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
    loadUnlockProgress: (suspend () -> Float?)?,
    /**
     * H33. The server's own schedule for this message, from the last unlock response. The price of
     * the next stage is `nextStagePriceCoins` and the stage already delivered is `deliveredStage`;
     * both are null when the server did not publish them, and then the bubble shows no price and
     * no stage. Nothing here recomputes either number.
     */
    nextStagePriceCoins: Int? = null,
    deliveredStage: Int? = null
) {
    val seconds = (message.mediaDurationMs / 1000L).toInt()
    // The paid-stage count belongs to the message, not to the slot this bubble happens to sit in:
    // a keyless `remember` survives a change of message in the same position, so this bubble
    // could show another video's paid stages - offering a stage the buyer already paid for, or
    // claiming one they did not. Keyed on the id alone on purpose: `mediaUri` changes for the
    // same message when the server re-signs it or delivers a sharper tier, and clearing the count
    // there would drop a buyer from 75% to 0% whenever the progress read then came back empty.
    var paidStagesState by remember(message.id) { mutableIntStateOf(0) }
    if (!isMe && !message.isUnlocked) {
        LaunchedEffect(message.id, message.mediaUri) {
            loadUnlockProgress?.invoke()?.let { paid ->
                paidStagesState = maxOf(paidStagesState, (paid * 4).toInt())
            }
        }
    }
    // The server's count wins when it has one: it is what was actually delivered.
    val paidStages = deliveredStage?.coerceIn(0, 4)
        ?: if (message.isUnlocked) 4 else paidStagesState

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color(0xFF2A2438))
            .padding(8.dp)
    ) {
        val playable = !isMe && isDeliveredPaidUri(message.mediaUri)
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
            // No local arithmetic: the price is the server's, or it is not shown (H33).
            val cost = nextStagePriceCoins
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
                        text = when {
                            !paidMediaEnabled -> "متوقف مؤقتاً"
                            cost != null -> "افتح حتى $percent% ($cost نقطة)"
                            else -> "افتح حتى $percent%"
                        },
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
    val exo = remember { ExoPlayer.Builder(context).build() }
    // A new stage delivers a new URL: swap the source but keep the buyer's place.
    LaunchedEffect(url) {
        val position = exo.currentPosition
        exo.setMediaItem(MediaItem.fromUri(url), position)
        exo.prepare()
    }
    DisposableEffect(Unit) {
        onDispose { exo.release() }
    }
    AndroidView(
        modifier = Modifier.fillMaxWidth().height(180.dp),
        factory = { ctx ->
            PlayerView(ctx).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                player = exo
            }
        }
    )
}
