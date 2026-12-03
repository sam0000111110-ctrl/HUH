package com.example

import com.example.util.AppCopyCache
import com.example.util.AppCopyFetch
import com.example.util.AppCopyLanguages
import com.example.util.AppCopyOverrides
import com.example.util.AppCopyTable
import com.example.util.AppCopyCodec
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The copy table is optional by design: every case here is about the app still rendering the
 * string it ships when the server has nothing, says nothing, or cannot be reached.
 */
class AppCopyOverridesTest {

  private class FakeCache(var stored: AppCopyTable? = null) : AppCopyCache {
    var writes = 0
    override fun read(): AppCopyTable? = stored
    override fun write(table: AppCopyTable) {
      stored = table
      writes++
    }
    override fun clear() {
      stored = null
    }
  }

  private fun table(lang: String, vararg entries: Pair<String, String>, etag: String? = "\"$lang-1\"") =
    AppCopyTable(lang = lang, version = "v-$lang", etag = etag, entries = entries.toMap())

  @Test
  fun `a key with no override falls back to the bundled string`() {
    val overrides = AppCopyOverrides(FakeCache()) { _, _ -> AppCopyFetch.Failed }
    assertEquals("النص الأصلي", overrides.text("legal.privacy_body", "النص الأصلي"))
    assertNull(overrides.textOrNull("legal.privacy_body"))
  }

  @Test
  fun `an override replaces the bundled string`() = runBlocking {
    val cache = FakeCache()
    val overrides = AppCopyOverrides(cache) { _, _ ->
      AppCopyFetch.Updated(table("ar", "legal.privacy_body" to "نص محدث من الخادم"))
    }
    assertTrue(overrides.refresh("ar"))
    assertEquals("نص محدث من الخادم", overrides.text("legal.privacy_body", "النص الأصلي"))
    assertEquals(1, cache.writes)
    assertEquals("ar", overrides.currentLanguage())
  }

  @Test
  fun `a failed fetch keeps the table already on the device`() = runBlocking {
    val cached = table("ar", "legal.privacy_body" to "نص محفوظ")
    val overrides = AppCopyOverrides(FakeCache(cached)) { _, _ -> AppCopyFetch.Failed }
    assertEquals("نص محفوظ", overrides.text("legal.privacy_body", "النص الأصلي"))
    assertFalse(overrides.refresh("ar"))
    assertEquals("نص محفوظ", overrides.text("legal.privacy_body", "النص الأصلي"))
  }

  @Test
  fun `a 304 keeps the cached table and sends its etag`() = runBlocking {
    val cached = table("ar", "legal.privacy_body" to "نص محفوظ", etag = "\"ar-7\"")
    var sentEtag: String? = "not-called"
    val overrides = AppCopyOverrides(FakeCache(cached)) { _, etag ->
      sentEtag = etag
      AppCopyFetch.NotModified
    }
    assertTrue(overrides.refresh("ar"))
    assertEquals("\"ar-7\"", sentEtag)
    assertEquals("نص محفوظ", overrides.text("legal.privacy_body", "النص الأصلي"))
  }

  @Test
  fun `a different language never reuses the cached etag`() = runBlocking {
    val cached = table("ar", "legal.privacy_body" to "نص عربي", etag = "\"ar-7\"")
    var sentEtag: String? = "not-called"
    var sentLang: String? = null
    val overrides = AppCopyOverrides(FakeCache(cached)) { lang, etag ->
      sentLang = lang
      sentEtag = etag
      AppCopyFetch.Updated(table(lang, "legal.privacy_body" to "English copy", etag = "\"en-1\""))
    }
    overrides.refresh("en")
    assertEquals("en", sentLang)
    assertNull(sentEtag)
    assertEquals("English copy", overrides.text("legal.privacy_body", "النص الأصلي"))
  }

  @Test
  fun `a 304 for a language that was never cached leaves the bundled string`() = runBlocking {
    val overrides = AppCopyOverrides(FakeCache()) { _, _ -> AppCopyFetch.NotModified }
    assertFalse(overrides.refresh("ar"))
    assertEquals("النص الأصلي", overrides.text("legal.privacy_body", "النص الأصلي"))
  }

  @Test
  fun `device locales map to the languages the table stores`() {
    assertEquals("ar", AppCopyLanguages.normalize("ar-EG"))
    assertEquals("en", AppCopyLanguages.normalize("en-US"))
    assertEquals("in", AppCopyLanguages.normalize("id-ID"))
    assertEquals("pt", AppCopyLanguages.normalize("pt_BR"))
    assertEquals("ar", AppCopyLanguages.normalize("ja-JP"))
    assertEquals("ar", AppCopyLanguages.normalize(null))
    assertEquals("ar", AppCopyLanguages.normalize(""))
  }

  @Test
  fun `the codec round-trips a table and survives a corrupt value`() {
    val entries = mapOf("legal.privacy_body" to "نص", "app.announcement" to "خط \"مقتبس\"")
    assertEquals(entries, AppCopyCodec.decode(AppCopyCodec.encode(entries)))
    assertEquals(emptyMap<String, String>(), AppCopyCodec.decode("not json"))
    assertEquals(emptyMap<String, String>(), AppCopyCodec.decode(null))
  }
}
