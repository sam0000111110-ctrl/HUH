package com.example.util

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.io.File

/**
 * H107: a remote voice note was played with `setDataSource(url)` followed by a synchronous
 * `prepare()` inside an `@Synchronized` method, so the network fetch happened on the caller's
 * thread (main thread: NetworkOnMainThreadException or an ANR) while holding the object's
 * monitor, which blocked stopPlayback() and release().
 *
 * A JVM test cannot tell `prepare()` from `prepareAsync()` at runtime: the media framework is
 * not there, Robolectric's MediaPlayer shadow needs a registered media source, and Android's
 * main-thread network check (StrictMode) is not enforced in Robolectric. So the two structural
 * assertions below read the source, and the third test covers the behaviour that does run.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class VoiceAudioHelperPlaybackTest {

    private fun source(): String {
        val file = listOf(
            File("src/main/java/com/example/util/VoiceAudioHelper.kt"),
            File("app/src/main/java/com/example/util/VoiceAudioHelper.kt")
        ).firstOrNull { it.exists() }
        assertNotNull("VoiceAudioHelper source not found from the test working directory", file)
        return file!!.readText()
    }

    @Test
    fun playbackPreparesAsynchronously() {
        val text = source()
        // Only the playback function: startRecording() legitimately calls MediaRecorder.prepare().
        val start = text.indexOf("fun togglePlayback(")
        assertTrue("togglePlayback not found in the source", start > 0)
        val end = text.indexOf("fun stopPlayback(", start)
        val playback = text.substring(start, if (end > start) end else text.length)

        assertTrue("expected prepareAsync() in togglePlayback", playback.contains("prepareAsync()"))
        assertFalse("synchronous prepare() must be gone from togglePlayback", playback.contains("prepare()"))
    }

    @Test
    fun playbackDoesNotHoldTheMonitorAcrossTheFetch() {
        val text = source()
        assertFalse(
            "togglePlayback must not be @Synchronized: the fetch happens inside it",
            text.contains("@Synchronized\n    fun togglePlayback(")
        )
    }

    @Test
    fun unplayableSourceReportsAnErrorAndDoesNotThrow() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val helper = VoiceAudioHelper(context)
        var error: String? = null
        var started = false

        helper.togglePlayback(
            messageId = "msg-1",
            filePath = null,
            base64Audio = null,
            onPlaybackStarted = { started = true },
            onPlaybackStopped = {},
            onError = { error = it }
        )

        assertNotNull("a missing source must be reported, not silently ignored", error)
        assertFalse("nothing was playable, so playback must not report started", started)
    }
}
