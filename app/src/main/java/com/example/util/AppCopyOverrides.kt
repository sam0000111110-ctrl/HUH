package com.example.util

import com.squareup.moshi.Moshi
import com.squareup.moshi.Types

/**
 * Server-served overrides for the copy that has to change without a release: announcements,
 * onboarding text, legal links.
 *
 * The app ships every string it needs, so nothing here is required for a screen to render.
 * The table only replaces a bundled string when the backend has a newer value for that key,
 * and any miss, empty cache or failed fetch falls back to the bundled string. That keeps the
 * offline path identical to today's behaviour.
 */
object AppCopyLanguages {
  const val DEFAULT = "ar"

  /** The languages the backend accepts; a request outside this list is a 400. */
  val supported: Set<String> = setOf("ar", "en", "es", "fr", "pt", "de", "ru", "tr", "hi", "in")

  /**
   * Turns a device locale into one the table understands. Android reports Indonesian as
   * "id-ID" while the backend stores it as "in", and a region qualifier never reaches the
   * table. Anything unknown falls back to the app's default language.
   */
  fun normalize(code: String?): String {
    val base = code.orEmpty().trim().lowercase().substringBefore('-').substringBefore('_')
    val mapped = if (base == "id") "in" else base
    return if (mapped in supported) mapped else DEFAULT
  }
}

/** One language's table, as it was last fetched. */
data class AppCopyTable(
  val lang: String,
  val version: String,
  val etag: String?,
  val entries: Map<String, String>
)

/** Where the last table lives between launches. */
interface AppCopyCache {
  fun read(): AppCopyTable?
  fun write(table: AppCopyTable)
  fun clear()
}

/** What one refresh attempt produced. */
sealed interface AppCopyFetch {
  data class Updated(val table: AppCopyTable) : AppCopyFetch

  /** The server said the cached table is still current. */
  data object NotModified : AppCopyFetch

  data object Failed : AppCopyFetch
}

/**
 * Keeps the current table in memory for reads and hands refreshes to the network layer.
 *
 * [text] is called from composition, so it never blocks and never throws: the table is read
 * once at construction and replaced whole after a successful refresh.
 */
class AppCopyOverrides(
  private val cache: AppCopyCache,
  private val fetch: suspend (lang: String, etag: String?) -> AppCopyFetch
) {
  @Volatile
  private var current: AppCopyTable? = cache.read()

  /** The override for [key], or [fallback] when the table has nothing usable for it. */
  fun text(key: String, fallback: String): String {
    val stored = current?.entries?.get(key)
    return if (stored.isNullOrBlank()) fallback else stored
  }

  /** The override for [key], or null when the table has nothing usable for it. */
  fun textOrNull(key: String): String? = current?.entries?.get(key)?.takeIf { it.isNotBlank() }

  fun currentLanguage(): String? = current?.lang

  /**
   * Fetches the table for [lang]. A failure of any kind keeps the previous table, and a
   * different language never reuses the cached ETag, because the validator is per language.
   */
  suspend fun refresh(lang: String): Boolean {
    val wanted = AppCopyLanguages.normalize(lang)
    val cachedForLang = current?.takeIf { it.lang == wanted }
    return when (val result = fetch(wanted, cachedForLang?.etag)) {
      is AppCopyFetch.Updated -> {
        current = result.table
        cache.write(result.table)
        true
      }
      AppCopyFetch.NotModified -> cachedForLang != null
      AppCopyFetch.Failed -> false
    }
  }
}

/** Stores the table as one JSON object; a corrupt value reads back as "no overrides". */
object AppCopyCodec {
  private val moshi = Moshi.Builder().build()
  private val adapter = moshi.adapter<Map<String, String>>(
    Types.newParameterizedType(Map::class.java, String::class.java, String::class.java)
  )

  fun encode(entries: Map<String, String>): String = adapter.toJson(entries)

  fun decode(json: String?): Map<String, String> {
    if (json.isNullOrBlank()) return emptyMap()
    return runCatching { adapter.fromJson(json) }.getOrNull().orEmpty()
  }
}
