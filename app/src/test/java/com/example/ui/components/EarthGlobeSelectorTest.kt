package com.example.ui.components

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import kotlin.math.abs

/**
 * H89: country selection ran inside an awaitPointerEventScope loop that recomputed a country for
 * every pointer event while the finger was down, so dragging across the globe fired
 * onCountrySelected dozens of times with a different country each time; and the marker was drawn at
 * a fixed offset from the centre, so it never marked the selection.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class EarthGlobeSelectorTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun aDragAcrossTheGlobeDoesNotFireSelectionOverAndOver() {
        var calls = 0
        composeTestRule.mainClock.autoAdvance = false
        composeTestRule.setContent {
            EarthGlobeSelector(size = 240.dp, onCountrySelected = { calls++ })
        }
        composeTestRule.mainClock.advanceTimeBy(64)

        composeTestRule.onNodeWithTag("earth_globe_selector").performTouchInput {
            swipe(
                start = center + Offset(-70f, 0f),
                end = center + Offset(70f, 0f),
                durationMillis = 240
            )
        }
        composeTestRule.mainClock.advanceTimeBy(600)

        assertTrue("a drag fired selection $calls times", calls <= 1)
    }

    @Test
    fun theTapPointDecidesTheCountry() {
        assertEquals("SA", countryForLatLon(24f, 45f))
        // The boxes overlap: 30-35E at 15-35N is inside both the Saudi and the Egyptian box, and
        // the Saudi branch is checked first. 27E is unambiguously Egypt.
        assertEquals("EG", countryForLatLon(26f, 27f))
        assertEquals("AE", countryForLatLon(24f, 54f))
        assertEquals("EU", countryForLatLon(50f, 10f))
        assertEquals("US", countryForLatLon(39f, -98f))
        assertEquals("GLOBAL", countryForLatLon(0f, 0f))
    }

    @Test
    fun aPointOutsideTheGlobeSelectsNothing() {
        assertNull(globePointToLatLon(x = 10f, y = 10f, radius = 100f, rotationX = 0f, rotationY = 0f))
        val centre = globePointToLatLon(x = 100f, y = 100f, radius = 100f, rotationX = 0f, rotationY = 0f)
        assertTrue(centre != null && abs(centre.first) < 0.01f && abs(centre.second) < 0.01f)
    }

    @Test
    fun theMarkerSitsOnTheCountryAndIsHiddenWhenItFacesAway() {
        val centre = projectToGlobe(lat = 0f, lon = 0f, radius = 100f, rotationX = 0f, rotationY = 0f)
        assertTrue(centre != null && abs(centre.x - 100f) < 0.01f && abs(centre.y - 100f) < 0.01f)
        assertNull(projectToGlobe(lat = 0f, lon = 180f, radius = 100f, rotationX = 0f, rotationY = 0f))
        val saudi = projectToGlobe(lat = 24f, lon = 45f, radius = 100f, rotationX = 0f, rotationY = 0f)
        assertTrue("the marker has to land somewhere other than the centre", saudi != null && saudi.x > 100f)
    }
}
