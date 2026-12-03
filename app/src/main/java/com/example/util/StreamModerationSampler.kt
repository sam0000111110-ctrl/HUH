package com.example.util

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.util.Base64
import android.util.Log
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import livekit.org.webrtc.VideoFrame
import livekit.org.webrtc.VideoSink
import io.livekit.android.room.track.VideoTrack

/**
 * Samples the broadcaster's own video every [intervalMs] and hands the frame to the
 * backend moderation endpoint.
 *
 * Before this existed the app never sent a live frame anywhere, so automated moderation
 * only ever saw text and the provider was decorative. The sampler attaches a [VideoSink]
 * to the local LiveKit track, keeps the newest frame, and on each tick turns it into a
 * small JPEG (max [maxFrameWidth] px, quality [jpegQuality]) and passes the base64 payload
 * to [onFrameSample].
 *
 * The interval is deliberately coarse: a sample every 45 seconds is enough for a live
 * room, and every sample that reaches a paid provider costs money. Any failure (no frame
 * yet, a buffer that cannot be read) is swallowed and the loop keeps going, because a
 * moderation hiccup must never break someone's stream.
 */
class StreamModerationSampler(
    private val scope: CoroutineScope,
    private val intervalMs: Long = 45_000L,
    private val maxFrameWidth: Int = 480,
    private val jpegQuality: Int = 60
) {

    private val latestFrame = AtomicReference<VideoFrame?>(null)
    private val sink = VideoSink { frame -> latestFrame.set(frame) }
    private var attachedTrack: VideoTrack? = null
    private var loop: Job? = null

    fun isRunning(): Boolean = loop?.isActive == true

    fun start(track: VideoTrack, onFrameSample: suspend (base64Jpeg: String) -> Unit) {
        stop()
        attachedTrack = track
        runCatching { track.addRenderer(sink) }
            .onFailure { Log.w(TAG, "could not attach the moderation sink: ${it.message}") }
        loop = scope.launch {
            while (isActive) {
                delay(intervalMs)
                val frame = latestFrame.get() ?: continue
                val payload = runCatching { frameToBase64Jpeg(frame) }.getOrNull() ?: continue
                runCatching { onFrameSample(payload) }
                    .onFailure { Log.w(TAG, "moderation sample failed: ${it.message}") }
            }
        }
    }

    fun stop() {
        loop?.cancel()
        loop = null
        attachedTrack?.let { track -> runCatching { track.removeRenderer(sink) } }
        attachedTrack = null
        latestFrame.set(null)
    }

    /** I420 -> NV21 -> JPEG -> downscale -> base64 data URI. */
    private fun frameToBase64Jpeg(frame: VideoFrame): String? {
        val buffer = frame.buffer.toI420() ?: return null
        try {
            val width = buffer.width
            val height = buffer.height
            if (width <= 0 || height <= 0 || height % 2 != 0) return null

            val nv21 = ByteArray(width * height * 3 / 2)
            var pos = 0
            val y = buffer.dataY
            val yStride = buffer.strideY
            for (row in 0 until height) {
                System.arraycopy(y, row * yStride, nv21, pos, width)
                pos += width
            }
            val u = buffer.dataU
            val v = buffer.dataV
            val uStride = buffer.strideU
            val vStride = buffer.strideV
            var chromaPos = width * height
            for (row in 0 until height / 2) {
                val uRow = row * uStride
                val vRow = row * vStride
                for (col in 0 until width / 2) {
                    nv21[chromaPos++] = v[vRow + col]
                    nv21[chromaPos++] = u[uRow + col]
                }
            }

            val jpegOut = ByteArrayOutputStream()
            YuvImage(nv21, ImageFormat.NV21, width, height, null)
                .compressToJpeg(Rect(0, 0, width, height), jpegQuality, jpegOut)
            val raw = jpegOut.toByteArray()
            if (raw.isEmpty()) return null

            val decoded = BitmapFactory.decodeByteArray(raw, 0, raw.size) ?: return null
            val scaled: Bitmap = if (decoded.width > maxFrameWidth) {
                val ratio = maxFrameWidth.toFloat() / decoded.width.toFloat()
                val targetHeight = (decoded.height * ratio).toInt().coerceAtLeast(1)
                Bitmap.createScaledBitmap(decoded, maxFrameWidth, targetHeight, true).also {
                    if (it !== decoded) decoded.recycle()
                }
            } else {
                decoded
            }
            val finalOut = ByteArrayOutputStream()
            try {
                scaled.compress(Bitmap.CompressFormat.JPEG, jpegQuality, finalOut)
            } finally {
                scaled.recycle()
            }
            val bytes = finalOut.toByteArray()
            if (bytes.isEmpty()) return null
            return "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
        } finally {
            buffer.release()
        }
    }

    companion object {
        private const val TAG = "StreamModerationSampler"
    }
}
