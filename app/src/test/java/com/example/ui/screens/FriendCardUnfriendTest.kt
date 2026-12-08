package com.example.ui.screens

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.FriendItem
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H59: the friends list could not end a friendship. `FriendCard` took an `onUnfriend` and rendered
 * no control for it, so the action existed in the ViewModel and nothing could reach it.
 *
 * The guard here is the confirmation, not the button. A delete control that removes a friend on the
 * first tap is worse than no control at all: this list is the only place the action exists, and
 * nothing on this screen undoes it.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class FriendCardUnfriendTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private fun card(onUnfriend: () -> Unit) {
        composeTestRule.setContent {
            FriendCard(
                friend = FriendItem(id = "friend-1", name = "Sam", country = "EG"),
                onClickChat = {},
                onUnfriend = onUnfriend
            )
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `the delete control asks before it removes the friend`() {
        var unfriended = false
        card { unfriended = true }

        composeTestRule.onNodeWithTag("friend_unfriend_button").performClick()
        composeTestRule.waitForIdle()
        assertFalse("tapping the delete control must not remove the friend", unfriended)

        composeTestRule.onNodeWithTag("friend_unfriend_confirm").performClick()
        composeTestRule.waitForIdle()
        assertTrue("confirming must call onUnfriend", unfriended)
    }

    @Test
    fun `cancelling leaves the friendship alone`() {
        var unfriended = false
        card { unfriended = true }

        composeTestRule.onNodeWithTag("friend_unfriend_button").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("friend_unfriend_cancel").performClick()
        composeTestRule.waitForIdle()

        assertFalse("cancelling must not remove the friend", unfriended)
        composeTestRule.onNodeWithTag("friend_unfriend_confirm").assertDoesNotExist()
    }
}
