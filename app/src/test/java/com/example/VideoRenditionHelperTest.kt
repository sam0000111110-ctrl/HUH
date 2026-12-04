package com.example

import com.example.util.VideoRenditionHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoRenditionHelperTest {
    @Test
    fun stagesAreCumulativeQuartersOfThePlaybackTime() {
        assertEquals(7_500L, VideoRenditionHelper.clipEndMs(30_000L, 1))
        assertEquals(15_000L, VideoRenditionHelper.clipEndMs(30_000L, 2))
        assertEquals(22_500L, VideoRenditionHelper.clipEndMs(30_000L, 3))
        assertEquals(30_000L, VideoRenditionHelper.clipEndMs(30_000L, 4))
    }

    @Test
    fun stagePathsMatchWhatTheBackendExpects() {
        assertEquals(
            "paid_media/chat1/uid1/msg9_v3.mp4",
            VideoRenditionHelper.stageStoragePath("chat1", "uid1", "msg9", 3)
        )
    }

    @Test
    fun sellableRangeMatchesTheServerCap() {
        assertFalse(VideoRenditionHelper.isSellable(3_999L))
        assertTrue(VideoRenditionHelper.isSellable(4_000L))
        assertTrue(VideoRenditionHelper.isSellable(30_000L))
        assertFalse(VideoRenditionHelper.isSellable(30_001L))
    }
}
