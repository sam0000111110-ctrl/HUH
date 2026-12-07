package com.example.ai

import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * H68: the translation service used to return whatever the model wrote, so a model that handed
 * back the input unchanged looked exactly like a successful translation. These cases pin the three
 * ways a translation can quietly not happen.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AiTranslationServiceTest {

    private fun service(json: String) = AiTranslationService(generateRaw = { json })

    private fun reason(result: Result<String>): TranslationFailure {
        val error = result.exceptionOrNull()
        assertTrue("expected a TranslationException, got $error", error is TranslationException)
        return (error as TranslationException).reason
    }

    @Test
    fun unchangedTextForAnotherLanguageIsNotTranslated() = runBlocking {
        val result = service("""{"translatedText":"hello","detectedSourceLang":"en"}""")
            .translateText("hello", "Arabic")

        assertTrue("expected a failure, got ${result.getOrNull()}", result.isFailure)
        assertEquals(TranslationFailure.UNCHANGED, reason(result))
    }

    @Test
    fun unchangedTextAlreadyInTheTargetLanguageIsATranslation() = runBlocking {
        val result = service("""{"translatedText":"hello","detectedSourceLang":"en"}""")
            .translateText("hello", "English")

        assertEquals("hello", result.getOrNull())
    }

    @Test
    fun emptyModelTextIsAFailure() = runBlocking {
        val result = service("""{"translatedText":"","detectedSourceLang":"en"}""")
            .translateText("hello", "Arabic")

        assertEquals(TranslationFailure.EMPTY_RESULT, reason(result))
    }

    @Test
    fun translatedTextIsReturned() = runBlocking {
        val result = service("""{"translatedText":"مرحبا","detectedSourceLang":"en"}""")
            .translateText("hello", "Arabic")

        assertEquals("مرحبا", result.getOrNull())
    }

    @Test
    fun blankInputIsAFailure() = runBlocking {
        val result = service("""{"translatedText":"x"}""").translateText("   ", "Arabic")

        assertEquals(TranslationFailure.EMPTY_INPUT, reason(result))
    }

    @Test
    fun aThrowingModelIsACallFailure() = runBlocking {
        val service = AiTranslationService(generateRaw = { throw IllegalStateException("model not found") })

        assertEquals(TranslationFailure.CALL_FAILED, reason(service.translateText("hello", "Arabic")))
    }
}
