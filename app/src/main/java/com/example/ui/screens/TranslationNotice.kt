package com.example.ui.screens

import android.content.Context
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Translate
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.ui.theme.AyerCyan
import com.example.ui.theme.HuhTheme

/**
 * The translation settings that have to outlive the process.
 *
 * Auto-translation is on out of the box, and the notice tells people they can turn it off. A switch
 * that forgot its position on the next launch would make that sentence false, and a notice that came
 * back every time would be noise nobody reads, so both live here rather than in memory.
 */
object TranslationPrefs {
    private const val FILE = "ayer_translation_prefs"
    private const val KEY_NOTICE_DISMISSED = "notice_dismissed"
    private const val KEY_ENABLED = "auto_translation_enabled"

    fun isNoticeDismissed(context: Context): Boolean =
        prefs(context).getBoolean(KEY_NOTICE_DISMISSED, false)

    fun dismissNotice(context: Context) {
        prefs(context).edit().putBoolean(KEY_NOTICE_DISMISSED, true).apply()
    }

    fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, true)

    fun setEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
    }

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}

/**
 * What the translation switch does, said before anyone has to ask: the message text goes to an
 * outside AI service (Google Gemini), including the other person's messages, and translation runs by
 * default. It is shown without being asked for the first time a chat is opened, and once closed it
 * stays closed everywhere - the same flag covers every surface, so it is never asked twice.
 *
 * `compact` is for the match overlays, where the row sits under a small switch and must not take the
 * width of the screen.
 */
@Composable
fun TranslationNoticeRow(modifier: Modifier = Modifier, compact: Boolean = false) {
    val context = LocalContext.current
    var dismissed by remember { mutableStateOf(TranslationPrefs.isNoticeDismissed(context)) }
    if (dismissed) return
    Surface(
        color = HuhTheme.colors.surfaceElevated.copy(alpha = if (compact) 0.85f else 1f),
        shape = RoundedCornerShape(10.dp),
        modifier = modifier
            .then(if (compact) Modifier.widthIn(max = 230.dp) else Modifier.fillMaxWidth())
            .testTag("ai_translation_notice")
    ) {
        Row(
            modifier = Modifier.padding(start = 10.dp, top = 8.dp, end = 4.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Default.Translate,
                contentDescription = null,
                tint = AyerCyan,
                modifier = Modifier.size(if (compact) 12.dp else 14.dp)
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = stringResource(R.string.chat_ai_translation_notice),
                fontSize = if (compact) 9.sp else 11.sp,
                color = HuhTheme.colors.textSecondary,
                modifier = Modifier.weight(1f)
            )
            IconButton(
                onClick = {
                    dismissed = true
                    TranslationPrefs.dismissNotice(context)
                },
                modifier = Modifier.size(if (compact) 24.dp else 28.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Close,
                    contentDescription = stringResource(R.string.chat_ai_translation_notice_dismiss),
                    tint = HuhTheme.colors.textSecondary,
                    modifier = Modifier.size(if (compact) 12.dp else 14.dp)
                )
            }
        }
    }
}
