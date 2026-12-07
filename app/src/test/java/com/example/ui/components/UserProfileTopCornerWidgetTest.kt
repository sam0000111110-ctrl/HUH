package com.example.ui.components

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.UserProfile
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H84: the corner widget drew a bundled stock photo as the user's own avatar, whatever picture the
 * account actually had.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class UserProfileTopCornerWidgetTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    @Test
    fun theBundledStockPhotoIsNotShownAsTheUsersOwnAvatar() {
        // UserProfile's own default for avatarResId is the stock drawable, so this is the state of
        // an account that has never set a picture.
        val profile = UserProfile(uid = "u1", name = "سام", pointsBalance = 120)
        composeTestRule.setContent {
            UserProfileTopCornerWidget(userProfile = profile, onClick = {})
        }
        composeTestRule.waitForIdle()

        // The stock photo is gone, and the user sees their own initials instead.
        composeTestRule.onNodeWithContentDescription("الصورة الشخصية للمستخدم").assertDoesNotExist()
        composeTestRule.onNodeWithText("س").assertExists()
        // The rest of the widget still renders.
        composeTestRule.onNodeWithText("سام").assertExists()
    }
}
