package com.example.ui.screens

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.PrivateChatMessage
import com.example.ui.theme.AyerTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H26, at the bubble that renders the image.
 *
 * A locked paid image was loaded from whatever URI the message carried and hidden behind
 * Modifier.blur(22.dp). Blur is ignored below API 31 (minSdk is 24) and is not a gate on any
 * API, because the bytes were already on the device. The bubble now renders only what the
 * server delivered after charging, so a locked message has no model to load at all.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class PaidMediaBubbleTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private val gatedUri =
        "https://firebasestorage.googleapis.com/v0/b/huh/o/paid_media%2Fimg.jpg?alt=media&token=abc"
    private val deliveredUri =
        "https://firebasestorage.googleapis.com/v0/b/huh/o/delivered_paid%2Fchat%2Fm1.jpg?alt=media&token=def"

    private fun message(uri: String?) = PrivateChatMessage(
        id = "m1",
        senderId = "seller_uid",
        mediaUri = uri,
        mediaKind = "image",
        mediaPriceCoins = 50,
        isUnlocked = false
    )

    private fun render(msg: PrivateChatMessage) {
        composeTestRule.setContent {
            AyerTheme {
                ChatMessageBubble(
                    message = msg,
                    currentUserUid = "buyer_uid",
                    paidMediaEnabled = true,
                    onUnlock = { _, _ -> }
                )
            }
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun aLockedImageIsNotLoadedFromTheSellersGatedUri() {
        render(message(gatedUri))
        composeTestRule.onNodeWithTag("pchat_paid_image_tier").assertDoesNotExist()
        composeTestRule.onNodeWithTag("pchat_paid_image_placeholder").assertIsDisplayed()
    }

    @Test
    fun aTierTheServerDeliveredIsShown() {
        render(message(deliveredUri))
        composeTestRule.onNodeWithTag("pchat_paid_image_tier").assertIsDisplayed()
        composeTestRule.onNodeWithTag("pchat_paid_image_placeholder").assertDoesNotExist()
    }

    @Test
    fun aLockedMessageWithNoUriAtAllStillRenders() {
        render(message(null))
        composeTestRule.onNodeWithTag("pchat_paid_image_placeholder").assertIsDisplayed()
    }

    // The seller deleted the paid file: the bubble shows the removed box, and what it offers under
    // that box is the question. Rendered through the real bubble with both callbacks supplied, so a
    // missing node means the bubble chose not to offer it, not that the test forgot to wire it.
    private fun unlockedMessage() = PrivateChatMessage(
        id = "m_gone",
        senderId = "seller_uid",
        mediaUri = deliveredUri,
        mediaKind = "image",
        mediaPriceCoins = 50,
        isUnlocked = true
    )

    private fun renderWithActions(msg: PrivateChatMessage, mediaGone: Boolean) {
        composeTestRule.setContent {
            AyerTheme {
                ChatMessageBubble(
                    message = msg,
                    currentUserUid = "buyer_uid",
                    paidMediaEnabled = true,
                    onUnlock = { _, _ -> },
                    onReportMedia = { },
                    onRequestRefund = { },
                    mediaGone = mediaGone
                )
            }
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun aDeletedFileOffersNoReportAffordance() {
        // Reporting is for something the buyer can see and that is still up. Under the removed box
        // there is nothing to report, so the line must not be there.
        renderWithActions(unlockedMessage(), mediaGone = true)
        composeTestRule.onNodeWithTag("pchat_report_media").assertDoesNotExist()
    }

    @Test
    fun aPresentFileStillOffersTheReportAffordance() {
        // The control: the same message with the file still there does offer it, which is what makes
        // the assertion above able to fail rather than trivially passing.
        renderWithActions(unlockedMessage(), mediaGone = false)
        composeTestRule.onNodeWithTag("pchat_report_media").assertIsDisplayed()
    }

    @Test
    fun aDeletedFileStillOffersTheRefund() {
        // The line that must stay: the buyer paid for content they can no longer see, and this is the
        // only path to their coins back.
        renderWithActions(unlockedMessage(), mediaGone = true)
        composeTestRule.onNodeWithTag("pchat_request_refund").assertIsDisplayed()
    }
}
