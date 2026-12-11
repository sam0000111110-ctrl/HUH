package com.example.util

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.data.local.PaidMediaChargedLedger
import com.example.ui.locale.AppLanguage
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.appPrefsDataStore: DataStore<Preferences> by preferencesDataStore(name = "ayer_user_prefs")

class AppPreferencesStore(context: Context) {
    private val dataStore = context.applicationContext.appPrefsDataStore

    private object Keys {
        val THEME_OVERRIDE_DARK = booleanPreferencesKey("theme_override_dark")
        val THEME_FOLLOW_SYSTEM = booleanPreferencesKey("theme_follow_system")
        val APP_LANGUAGE_CODE = stringPreferencesKey("app_language_code")
        // Paid messages the server charged for and did not deliver. One id per line, oldest
        // first, so the cap in PaidMediaChargedLedger can drop the oldest.
        val PAID_MEDIA_CHARGED_IDS = stringPreferencesKey("paid_media_charged_message_ids")
    }

    val darkThemeFlow: Flow<Boolean?> = dataStore.data.map { prefs ->
        val followSystem = prefs[Keys.THEME_FOLLOW_SYSTEM] ?: true
        if (followSystem) null else prefs[Keys.THEME_OVERRIDE_DARK]
    }

    val appLanguageFlow: Flow<AppLanguage> = dataStore.data.map { prefs ->
        AppLanguage.fromCode(prefs[Keys.APP_LANGUAGE_CODE] ?: AppLanguage.ARABIC.code)
    }

    suspend fun setDarkTheme(enabled: Boolean?) {
        dataStore.edit { prefs ->
            if (enabled == null) {
                prefs[Keys.THEME_FOLLOW_SYSTEM] = true
                prefs.remove(Keys.THEME_OVERRIDE_DARK)
            } else {
                prefs[Keys.THEME_FOLLOW_SYSTEM] = false
                prefs[Keys.THEME_OVERRIDE_DARK] = enabled
            }
        }
    }

    suspend fun setAppLanguage(language: AppLanguage) {
        dataStore.edit { prefs ->
            prefs[Keys.APP_LANGUAGE_CODE] = language.code
        }
    }

    /**
     * The paid messages this buyer was charged for and did not receive.
     *
     * Durable on purpose: the refund affordance used to live in memory, so closing the app hid it
     * while the debt stayed on the unlock document. Empty is a valid answer and means no debt.
     */
    val paidMediaChargedMessageIdsFlow: Flow<List<PaidMediaChargedLedger.Entry>> = dataStore.data.map { prefs ->
        PaidMediaChargedLedger.decode(prefs[Keys.PAID_MEDIA_CHARGED_IDS].orEmpty())
    }

    suspend fun setPaidMediaChargedMessageIds(entries: List<PaidMediaChargedLedger.Entry>) {
        dataStore.edit { prefs ->
            prefs[Keys.PAID_MEDIA_CHARGED_IDS] = PaidMediaChargedLedger.encode(entries)
        }
    }
}
