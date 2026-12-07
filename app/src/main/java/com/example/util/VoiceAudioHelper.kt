package com.example.util

import android.content.Context
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.util.Base64
import android.util.Log
import java.io.File
import kotlin.math.max

data class RecordedVoiceClip(
    val filePath: String,
    val durationSeconds: Int,
    val base64Audio: String?
)

/**
 * Hardware-backed AAC voice note recorder & player for 1-on-1 private chat.
 */
class VoiceAudioHelper(private val context: Context) {

    private var recorder: MediaRecorder? = null
    private var activeOutputFile: File? = null
    private var recordingStartMs: Long = 0L

    private var player: MediaPlayer? = null
    private var activePlaybackId: String? = null

    @Synchronized
    fun startRecording(): Result<Unit> {
        stopRecordingInternal(discardFile = true)
        return try {
            val outFile = File(context.cacheDir, "huh_voice_${System.currentTimeMillis()}.m4a")
            val mediaRecorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(context)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
            mediaRecorder.apply {
                setAudioSource(MediaRecorder.AudioSource.MIC)
                setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                setAudioSamplingRate(16000)
                setAudioEncodingBitRate(24000)
                setMaxDuration(50_000)
                setOutputFile(outFile.absolutePath)
                prepare()
                start()
            }
            recorder = mediaRecorder
            activeOutputFile = outFile
            recordingStartMs = System.currentTimeMillis()
            Result.success(Unit)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start AAC voice recording: ${e.message}", e)
            stopRecordingInternal(discardFile = true)
            Result.failure(e)
        }
    }

    @Synchronized
    fun stopRecordingAndSave(): Result<RecordedVoiceClip> {
        val currentRecorder = recorder ?: return Result.failure(IllegalStateException("لا يوجد تسجيل نشط حالياً."))
        val file = activeOutputFile
        val elapsedSec = max(1, ((System.currentTimeMillis() - recordingStartMs) / 1000L).toInt())
        return try {
            currentRecorder.stop()
            currentRecorder.release()
            recorder = null
            activeOutputFile = null
            if (file == null || !file.exists() || file.length() == 0L) {
                return Result.failure(IllegalStateException("لم يتم التقاط مقطع صوتي صالح."))
            }
            // Enforce inline payload limit (< 190 KB) so cross-device Firestore delivery never drops audio
            if (file.length() > 190_000L) {
                runCatching { file.delete() }
                return Result.failure(IllegalStateException("المقطع الصوتي طويل جداً؛ الحد الأقصى 50 ثانية."))
            }
            val base64 = Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
            Result.success(
                RecordedVoiceClip(
                    filePath = file.absolutePath,
                    durationSeconds = elapsedSec,
                    base64Audio = base64
                )
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop AAC voice recording: ${e.message}", e)
            runCatching { currentRecorder.release() }
            recorder = null
            runCatching { file?.delete() }
            activeOutputFile = null
            Result.failure(e)
        }
    }

    @Synchronized
    fun cancelRecording() {
        stopRecordingInternal(discardFile = true)
    }

    /**
     * Not @Synchronized on purpose: preparing a remote source performs the network fetch, and
     * holding this object's monitor for it blocked stopPlayback() and release() from every other
     * thread (and, on the main thread, threw NetworkOnMainThreadException or froze the UI). Only
     * the state handoff is synchronized now, and the fetch happens in prepareAsync().
     */
    fun togglePlayback(
        messageId: String,
        filePath: String?,
        base64Audio: String?,
        onPlaybackStarted: () -> Unit,
        onPlaybackStopped: () -> Unit,
        onError: (String) -> Unit
    ) {
        val alreadyPlaying = synchronized(this) {
            activePlaybackId == messageId && player != null
        }
        if (alreadyPlaying) {
            stopPlayback()
            onPlaybackStopped()
            return
        }
        stopPlayback()
        try {
            // Voice notes uploaded to Firebase Storage arrive as an https URL; the local
            // file path only exists on the recording device.
            val remoteUrl = filePath?.trim()?.takeIf { StorageMediaHelper.isHttpUrl(it) }
            val playableFile: File? = if (remoteUrl != null) null else when {
                !filePath.isNullOrBlank() && File(filePath).exists() -> File(filePath)
                !base64Audio.isNullOrBlank() -> {
                    val temp = File(context.cacheDir, "play_${messageId.hashCode()}.m4a")
                    if (!temp.exists()) {
                        temp.writeBytes(Base64.decode(base64Audio, Base64.DEFAULT))
                    }
                    temp
                }
                else -> null
            }

            if (remoteUrl == null && (playableFile == null || !playableFile.exists())) {
                onError("تعذر العثور على ملف الصوت للتشغيل.")
                return
            }

            val mediaPlayer = MediaPlayer()
            // Published before prepareAsync() so the prepared callback can tell whether this
            // player is still the one the UI asked for.
            synchronized(this) {
                player = mediaPlayer
                activePlaybackId = messageId
            }
            mediaPlayer.setOnCompletionListener {
                stopPlayback()
                onPlaybackStopped()
            }
            mediaPlayer.setOnErrorListener { _, _, _ ->
                stopPlayback()
                onPlaybackStopped()
                true
            }
            mediaPlayer.setOnPreparedListener { prepared ->
                val stillActive = synchronized(this) { player === prepared }
                if (stillActive && runCatching { prepared.start() }.isSuccess) {
                    onPlaybackStarted()
                }
            }
            if (remoteUrl != null) {
                mediaPlayer.setDataSource(remoteUrl)
            } else {
                mediaPlayer.setDataSource(playableFile!!.absolutePath)
            }
            // Returns immediately; the fetch happens on the media framework's own thread.
            mediaPlayer.prepareAsync()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to play voice note: ${e.message}", e)
            stopPlayback()
            onError("تعذر تشغيل الرسالة الصوتية.")
        }
    }

    @Synchronized
    fun stopPlayback() {
        runCatching {
            player?.stop()
        }
        runCatching {
            player?.release()
        }
        player = null
        activePlaybackId = null
    }

    @Synchronized
    fun release() {
        stopRecordingInternal(discardFile = true)
        stopPlayback()
    }

    private fun stopRecordingInternal(discardFile: Boolean) {
        runCatching { recorder?.stop() }
        runCatching { recorder?.release() }
        recorder = null
        if (discardFile) {
            runCatching { activeOutputFile?.delete() }
        }
        activeOutputFile = null
    }

    companion object {
        private const val TAG = "VoiceAudioHelper"
    }
}
