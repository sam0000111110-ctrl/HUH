package com.example.ui.screens

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import com.example.data.model.PrivateChatMessage
import com.example.ui.theme.AyerTheme
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * The seller's line, at the bubble that draws it.
 *
 * The count it reads lives on the sender-only protected document, so it exists in the seller's copy
 * of the chat and nowhere else. Two things are worth pinning and this file pins both: the line
 * appears for the seller's own paid message when the backend recorded a failure, and it says only
 * what the file did not do - no buyer, no count, no stage, no reason - because the record is per chat
 * and a chat is one buyer.
 *
 * Each term of the condition has a case that fails if the term is deleted, including
 * `mediaPriceCoins > 0`, which every other fixture sets and so would otherwise be unpinned. The
 * assertions use JUnit's assertTrue/assertFalse rather than Kotlin's `assert`, which is a no-op
 * unless the JVM runs with assertions enabled - the teeth should not hang on a runner flag.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class SellerDeliveryLineTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private val tag = "pchat_delivery_failed"

    private fun message(
        senderId: String = "seller_uid",
        failures: Int = 1,
        price: Int = 50,
        removed: Boolean = false
    ) = PrivateChatMessage(
        id = "m1",
        senderId = senderId,
        mediaUri = "https://firebasestorage.googleapis.com/v0/b/huh/o/delivered_paid%2Fchat%2Fm1.jpg?alt=media&token=abc",
        mediaKind = "image",
        mediaPriceCoins = price,
        mediaRemovedByModeration = removed,
        deliveryFailureCount = failures
    )

    private fun render(msg: PrivateChatMessage, me: String, gone: Boolean = false) {
        composeTestRule.setContent {
            AyerTheme {
                ChatMessageBubble(
                    message = msg,
                    currentUserUid = me,
                    paidMediaEnabled = true,
                    mediaGone = gone,
                    onUnlock = { _, _ -> }
                )
            }
        }
        composeTestRule.waitForIdle()
    }

    private fun sentence(): String = RuntimeEnvironment.getApplication().getString(R.string.pchat_delivery_failed)

    @Test
    fun theSellersOwnFailedListingSaysSoInTheNeutralSentence() {
        render(message(senderId = "seller_uid", failures = 1), me = "seller_uid")
        composeTestRule.onNodeWithTag(tag).assertIsDisplayed().assertTextEquals(sentence())
    }

    @Test
    fun theLineNamesNoBuyerAndCarriesNoCount() {
        // The buyer's id is in the chat the seller is standing in, so a line that carried it would
        // look neutral and still say who. Digits are the same shape for a count or a stage.
        render(message(senderId = "seller_uid", failures = 3), me = "seller_uid")
        val text = sentence()
        composeTestRule.onNodeWithTag(tag).assertTextEquals(text)
        assertFalse("the sentence names a buyer: $text", text.contains("buyer"))
        assertFalse("the sentence names a buyer: $text", text.contains("مشتري"))
        assertFalse("the sentence carries a number: $text", text.any { it.isDigit() })
    }

    @Test
    fun aBuyersBubbleNeverShowsItEvenWithTheSameCount() {
        render(message(senderId = "seller_uid", failures = 1), me = "buyer_uid")
        composeTestRule.onNodeWithTag(tag).assertDoesNotExist()
    }

    @Test
    fun nothingIsSaidWhenNoDeliveryHasFailed() {
        render(message(senderId = "seller_uid", failures = 0), me = "seller_uid")
        composeTestRule.onNodeWithTag(tag).assertDoesNotExist()
    }

    @Test
    fun contentThePlatformRemovedIsNotReportedAsAFailedDelivery() {
        render(message(senderId = "seller_uid", failures = 1, removed = true), me = "seller_uid")
        composeTestRule.onNodeWithTag(tag).assertDoesNotExist()
    }

    @Test
    fun aListingTheSellerDeletedIsNotReportedAsAFailedDelivery() {
        // mediaGone swaps the media for the removed box, so a delivery line under it would be a
        // second sentence about a file that no longer exists.
        render(message(senderId = "seller_uid", failures = 1), me = "seller_uid", gone = true)
        composeTestRule.onNodeWithTag(tag).assertDoesNotExist()
    }

    @Test
    fun aFreeMessageIsNotAPaidListingAndSaysNothing() {
        // The only term in the condition no other case exercises: every other fixture prices the
        // message at 50, so deleting `mediaPriceCoins > 0` would leave the rest green.
        render(message(senderId = "seller_uid", failures = 1, price = 0), me = "seller_uid")
        composeTestRule.onNodeWithTag(tag).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "ar")
    fun theArabicResourceCarriesTheSameTeeth() {
        // Robolectric takes the host locale, so without this the test only ever resolves values-en
        // and a digit folded into values/ alone would go unnoticed. The exact sentence is asserted
        // here because the wording is the point of the row, not an implementation detail.
        render(message(senderId = "seller_uid", failures = 1), me = "seller_uid")
        val text = sentence()
        assertTrue("expected the Arabic default resource, got: $text", text == "تعذّر إيصال هذا الملف.")
        composeTestRule.onNodeWithTag(tag).assertIsDisplayed().assertTextEquals(text)
        assertFalse("the Arabic sentence carries a number: $text", text.any { it.isDigit() })
        assertFalse("the Arabic sentence names a buyer: $text", text.contains("مشتري"))
    }
}
