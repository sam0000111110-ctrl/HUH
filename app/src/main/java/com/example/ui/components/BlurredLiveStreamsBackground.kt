package com.example.ui.components

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import com.example.data.model.LiveStreamRoom
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.AyerPrimary

/**
 * Ambient background for the login and registration screens.
 *
 * It used to render real live rooms behind the form: host display names, stream titles, country and
 * viewer counts, built from a caller-supplied list and duplicated twenty times per row with two
 * lazy lists scrolled every 16ms. Two problems with that, and the first is why the data path is
 * gone rather than hidden: a signed-out visitor has no account, has agreed to nothing, and has no
 * business being shown other people's names and what they are streaming. The second is that forty
 * live cards each running its own infinite animation is not a login screen.
 *
 * Nothing here is derived from a room. [popularStreams] is kept only so the existing call site
 * keeps compiling; it is not read. If a live lobby is ever wanted pre-auth, it comes back as a
 * documented public endpoint that returns only what the login screen needs - not by passing rooms
 * into this composable.
 */
@Composable
fun BlurredLiveStreamsBackground(
    @Suppress("UNUSED_PARAMETER") popularStreams: List<LiveStreamRoom>,
    modifier: Modifier = Modifier
) {
    val infiniteTransition = rememberInfiniteTransition(label = "login_ambient_lights")

    val driftTop by infiniteTransition.animateFloat(
        initialValue = -18f,
        targetValue = 22f,
        animationSpec = infiniteRepeatable(
            animation = tween(9000, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "ambient_drift_top"
    )

    val driftBottom by infiniteTransition.animateFloat(
        initialValue = 20f,
        targetValue = -20f,
        animationSpec = infiniteRepeatable(
            animation = tween(11000, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "ambient_drift_bottom"
    )

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    listOf(Color(0xFF060913), Color(0xFF0B1020), Color(0xFF060913))
                )
            )
    ) {
        // Two slow, soft glows. They are the whole backdrop: no names, no titles, no counts.
        Box(
            modifier = Modifier
                .align(Alignment.TopStart)
                .size(340.dp)
                .graphicsLayer {
                    translationX = (-90).dp.toPx()
                    translationY = driftTop.dp.toPx()
                }
                .background(
                    Brush.radialGradient(
                        listOf(AyerPrimary.copy(alpha = 0.30f), Color.Transparent)
                    )
                )
        )

        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .size(380.dp)
                .graphicsLayer {
                    translationX = 110.dp.toPx()
                    translationY = driftBottom.dp.toPx()
                }
                .background(
                    Brush.radialGradient(
                        listOf(AyerCyan.copy(alpha = 0.22f), Color.Transparent)
                    )
                )
        )
    }
}
