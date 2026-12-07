package com.example.ai

import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.generationConfig
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

/**
 * Why a translation did not happen. Each value is a different thing the caller can tell the user,
 * and none of them is "here is the original text as if it were translated".
 */
enum class TranslationFailure {
    /** There was nothing to translate. */
    EMPTY_INPUT,

    /** The model call threw. */
    CALL_FAILED,

    /** The model did not answer within [AiTranslationService.TIMEOUT_MS]. */
    TIMED_OUT,

    /** The model answered with no usable text. */
    EMPTY_RESULT,

    /**
     * The model answered with the input unchanged for a language pair it should have changed.
     * This is the quiet one: it used to be returned as a successful translation.
     */
    UNCHANGED
}

/** A translation that did not happen, carrying which kind of failure it was. */
class TranslationException(
    val reason: TranslationFailure,
    message: String,
    cause: Throwable? = null
) : Exception(message, cause)

/** What the model's answer amounts to, before anything is cached or shown. */
sealed interface TranslationOutcome {
    data class Translated(val text: String) : TranslationOutcome
    data class NotTranslated(val reason: TranslationFailure) : TranslationOutcome
}

/**
 * Real-time translation service powered by Firebase AI Logic.
 *
 * Tapping translate sends the message text to Google's generative model. That is a disclosure the
 * privacy policy and the button itself still owe the user; H68 in docs/KNOWN-ISSUES.md records
 * what is missing and who owns each half.
 *
 * @param modelName the model this app calls. It is a client constant because the client has no
 *   way to read server configuration today; see [DEFAULT_MODEL_NAME].
 * @param generateRaw test seam: returns the model's raw JSON for a prompt. Null means "call the
 *   real model". Production never passes it.
 */
class AiTranslationService(
    private val modelName: String = DEFAULT_MODEL_NAME,
    private val generateRaw: (suspend (prompt: String) -> String?)? = null
) {

    private val translationCache = ConcurrentHashMap<String, String>()

    private val translationSchema = Schema.obj(
        properties = mapOf(
            "translatedText" to Schema.string(description = "The natural translated text in the requested target language"),
            "detectedSourceLang" to Schema.string(description = "Detected ISO 639-1 source language code, e.g. en, ar, fr")
        )
    )

    private val model by lazy {
        Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = modelName,
            generationConfig = generationConfig {
                responseMimeType = "application/json"
                responseSchema = translationSchema
                temperature = 0.2f
            }
        )
    }

    /**
     * Translates [text] into [targetLanguageName] (e.g. "Arabic" or "English") via Firebase AI Logic.
     *
     * A success means the text really was translated. Every other case is a failure whose
     * [TranslationException.reason] says what went wrong, including the case where the model
     * hands back the input unchanged.
     */
    suspend fun translateText(
        text: String,
        targetLanguageName: String = "Arabic"
    ): Result<String> {
        val clean = text.trim()
        if (clean.isEmpty()) {
            return Result.failure(
                TranslationException(TranslationFailure.EMPTY_INPUT, "النص فارغ")
            )
        }
        val cacheKey = "${targetLanguageName.lowercase()}::$clean"
        translationCache[cacheKey]?.let { return Result.success(it) }

        return try {
            val prompt = buildString {
                append("Translate the following live chat/call message accurately and naturally into ")
                append(targetLanguageName)
                append(". Preserve tone and emojis. Return JSON with translatedText and detectedSourceLang.\n\n")
                append("Message: ")
                append(clean)
            }
            val rawJson = withTimeout(TIMEOUT_MS) {
                generateRaw?.invoke(prompt) ?: model.generateContent(prompt).text
            }?.trim()

            if (rawJson.isNullOrEmpty()) {
                Log.w(TAG, "the translation model returned no JSON")
                return Result.failure(
                    TranslationException(TranslationFailure.EMPTY_RESULT, "لم يُرجع نموذج الترجمة نصاً.")
                )
            }

            val json = JSONObject(rawJson)
            val translated = json.optString("translatedText", "").trim()
            val detected = json.optString("detectedSourceLang", "")

            when (val outcome = classifyTranslation(clean, translated, detected, targetLanguageName)) {
                is TranslationOutcome.Translated -> {
                    if (translationCache.size > CACHE_LIMIT) translationCache.clear()
                    translationCache[cacheKey] = outcome.text
                    Result.success(outcome.text)
                }
                is TranslationOutcome.NotTranslated -> {
                    Log.w(TAG, "no translation: ${outcome.reason}")
                    Result.failure(
                        TranslationException(
                            outcome.reason,
                            when (outcome.reason) {
                                TranslationFailure.EMPTY_RESULT -> "النص المترجم فارغ."
                                TranslationFailure.UNCHANGED -> "لم تُترجم الرسالة."
                                else -> "تعذرت الترجمة."
                            }
                        )
                    )
                }
            }
        } catch (e: TimeoutCancellationException) {
            Log.e(TAG, "Firebase AI translation timed out", e)
            Result.failure(
                TranslationException(TranslationFailure.TIMED_OUT, "انتهت مهلة الترجمة الفورية.", e)
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Firebase AI translation failed: ${e.message}", e)
            Result.failure(
                TranslationException(TranslationFailure.CALL_FAILED, "تعذرت الترجمة.", e)
            )
        }
    }

    companion object {
        private const val TAG = "AiTranslationService"

        /**
         * The one place the translation model is named.
         *
         * Change it here, in a release, when the model in the Firebase project changes. There is
         * deliberately no fallback chain: a model that silently switched to another one would make
         * a translation nobody can explain later. The client cannot read this from the server yet;
         * when `GET /api/config/flags` carries an `aiTranslationModel` key and the app reads it,
         * this constant becomes that value's default (see H68 in docs/KNOWN-ISSUES.md).
         */
        const val DEFAULT_MODEL_NAME = "gemini-3.8-flash"

        /** How long a single translation may take before it counts as failed. */
        const val TIMEOUT_MS = 30_000L

        private const val CACHE_LIMIT = 200

        private val TARGET_CODES = mapOf(
            "arabic" to "ar",
            "english" to "en",
            "french" to "fr",
            "spanish" to "es",
            "german" to "de",
            "portuguese" to "pt",
            "russian" to "ru",
            "turkish" to "tr",
            "hindi" to "hi",
            "indonesian" to "in"
        )

        /**
         * Decides what the model's answer means. Kept pure so the three ways a translation can
         * quietly not happen are testable without a network call.
         */
        fun classifyTranslation(
            input: String,
            translated: String,
            detectedSourceLang: String,
            targetLanguageName: String
        ): TranslationOutcome {
            val output = translated.trim()
            if (output.isEmpty()) return TranslationOutcome.NotTranslated(TranslationFailure.EMPTY_RESULT)
            if (normalize(output) != normalize(input)) return TranslationOutcome.Translated(output)

            // The model handed back what it was given. That is only correct when the message was
            // already in the target language; otherwise the user was shown nothing.
            val target = TARGET_CODES[targetLanguageName.trim().lowercase()]
            val detected = detectedSourceLang.trim().lowercase().take(2)
            return if (target != null && target == detected) {
                TranslationOutcome.Translated(output)
            } else {
                TranslationOutcome.NotTranslated(TranslationFailure.UNCHANGED)
            }
        }

        private fun normalize(text: String): String =
            text.trim().lowercase().replace(Regex("\\s+"), " ")
    }
}
