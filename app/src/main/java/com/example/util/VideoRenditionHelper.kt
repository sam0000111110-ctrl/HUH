package com.example.util

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.media3.common.MediaItem
import androidx.annotation.OptIn
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import java.io.File
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/**
 * Staged reveal renditions for paid videos.
 *
 * Same idea as [MediaRenditionHelper] for images: the buyer pays in four steps and the
 * backend delivers one longer file per step. The seller's device cuts four cumulative mp4
 * files: the first 25%, 50%, 75% and 100% of the playback time. File k+1 never leaves the
 * gated storage prefix until stage k+1 is paid, so a buyer cannot hold more video than
 * they paid for.
 *
 * The server has no video tooling, so these files are made here. A modified client could
 * upload wrong ones; reports, takedown and the refund cover that.
 */
@OptIn(UnstableApi::class)
object VideoRenditionHelper {

    const val STAGE_COUNT = 4

    /** Keep equal to PAID_VIDEO_MAX_SECONDS on the server. */
    const val MAX_SECONDS = 30

    private val STAGE_PERCENTS = intArrayOf(25, 50, 75, 100)

    fun stageStoragePath(chatId: String, uid: String, messageId: String, stage: Int): String {
        return StorageMediaHelper.paidStoragePath(chatId, uid, "${messageId}_v$stage", "mp4")
    }

    /** End of the clip for [stage] (1..4) in milliseconds. The last stage is the whole video. */
    fun clipEndMs(durationMs: Long, stage: Int): Long {
        val percent = STAGE_PERCENTS[(stage - 1).coerceIn(0, STAGE_COUNT - 1)]
        return durationMs * percent / 100L
    }

    /** True when the video is short enough to sell and long enough to cut into four parts. */
    fun isSellable(durationMs: Long): Boolean {
        return durationMs >= 4_000L && durationMs <= MAX_SECONDS * 1000L
    }

    fun readDurationMs(context: Context, uri: Uri): Long? {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
        } catch (t: Throwable) {
            null
        } finally {
            runCatching { retriever.release() }
        }
    }

    /**
     * Cuts the four stage files into [outDir]. Returns the files in stage order, or null
     * when any cut fails. Files are strictly growing in length by construction.
     */
    suspend fun renderStages(context: Context, source: Uri, durationMs: Long, outDir: File): List<File>? {
        if (!isSellable(durationMs)) return null
        outDir.mkdirs()
        val files = mutableListOf<File>()
        for (stage in 1..STAGE_COUNT) {
            val out = File(outDir, "stage_$stage.mp4")
            if (out.exists()) out.delete()
            val ok = exportClip(context, source, if (stage == STAGE_COUNT) null else clipEndMs(durationMs, stage), out)
            if (!ok) {
                files.forEach { runCatching { it.delete() } }
                return null
            }
            files.add(out)
        }
        return files
    }

    /** Transformer must be started and listened to on a thread with a Looper. */
    private suspend fun exportClip(context: Context, source: Uri, endMs: Long?, out: File): Boolean {
        return withContext(Dispatchers.Main) {
            suspendCancellableCoroutine { cont ->
                val item = MediaItem.Builder().setUri(source).apply {
                    if (endMs != null) {
                        setClippingConfiguration(
                            MediaItem.ClippingConfiguration.Builder().setEndPositionMs(endMs).build()
                        )
                    }
                }.build()
                val transformer = Transformer.Builder(context)
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                            if (cont.isActive) cont.resume(true)
                        }

                        override fun onError(
                            composition: Composition,
                            exportResult: ExportResult,
                            exportException: ExportException
                        ) {
                            if (cont.isActive) cont.resume(false)
                        }
                    })
                    .build()
                try {
                    transformer.start(EditedMediaItem.Builder(item).build(), out.absolutePath)
                } catch (t: Throwable) {
                    if (cont.isActive) cont.resume(false)
                }
                cont.invokeOnCancellation { runCatching { transformer.cancel() } }
            }
        }
    }
}
