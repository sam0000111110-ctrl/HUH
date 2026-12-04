package com.example

import com.example.ui.screens.videoStageCost
import org.junit.Assert.assertEquals
import org.junit.Test

class PaidVideoStageCostTest {
    @Test
    fun stageSlicesAddUpToThePrice() {
        for (price in listOf(1, 7, 50, 333, 1000)) {
            val total = (1..4).sumOf { videoStageCost(price, it) }
            assertEquals(price, total)
        }
    }
}
