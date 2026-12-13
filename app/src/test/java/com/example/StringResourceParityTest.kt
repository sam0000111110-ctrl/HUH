package com.example

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Every key in the default resource set is in every shipped locale, and no locale invents one.
 *
 * `docs/LOCALIZATION.md` puts a key and its nine translations in the same commit, and the failure it
 * warns about is silent: a key missing from a locale falls back to Arabic at runtime, so a German
 * phone shows Arabic where the app meant to show German. Lint's MissingTranslation check is the only
 * thing that would have said so, and one `tools:ignore="MissingTranslation"` on the string switches
 * it off for that string for good - which is how `pchat_delivery_failed` shipped in two resource
 * sets for a while with nothing failing.
 *
 * The locale list is read from `res/xml/locales_config.xml`, the file the Android 13 per-app
 * language picker reads, so a language added there is covered here without anyone remembering to add
 * it twice. Arabic is the default set (`values/`), not a `values-ar` directory, so it is the
 * baseline and the others are compared against it.
 *
 * What this cannot do is judge the translation. A key present with the wrong words passes here and
 * always will; that review is `docs/STRINGS_NEEDING_NATIVE_REVIEW.md`.
 */
class StringResourceParityTest {

  private fun resDir(): File {
    val candidates = listOf(
      File("src/main/res"),
      File("app/src/main/res"),
      File("../app/src/main/res")
    )
    return candidates.firstOrNull { it.isDirectory }
      ?: throw AssertionError(
        "could not find app/src/main/res from ${File(".").absolutePath}; " +
          "this test reads the resources it guards, so it fails rather than passes when it cannot"
      )
  }

  /** `string:name` and `plurals:name`, because both are translated and both fall back silently. */
  private fun keysOf(file: File): Set<String> {
    val xml = file.readText()
    val strings = Regex("<string\\s+name=\"([^\"]+)\"").findAll(xml).map { "string:${it.groupValues[1]}" }
    val plurals = Regex("<plurals\\s+name=\"([^\"]+)\"").findAll(xml).map { "plurals:${it.groupValues[1]}" }
    return (strings + plurals).toSet()
  }

  private fun shippedLocales(res: File): List<String> {
    val config = File(res, "xml/locales_config.xml")
    assertTrue("${config.path} is missing, so the shipped locales cannot be read", config.isFile)
    return Regex("<locale\\s+android:name=\"([^\"]+)\"").findAll(config.readText())
      .map { it.groupValues[1] }
      .toList()
  }

  private fun localeFiles(res: File): List<Pair<String, File>> {
    val locales = shippedLocales(res)
    assertTrue("locales_config.xml lists no locales", locales.isNotEmpty())
    assertTrue("Arabic is the default resource set, so locales_config.xml must list ar", "ar" in locales)
    return locales.filter { it != "ar" }.map { locale ->
      val file = File(res, "values-$locale/strings.xml")
      assertTrue(
        "locales_config.xml ships $locale but values-$locale/strings.xml does not exist, " +
          "so every key falls back to Arabic on a $locale device",
        file.isFile
      )
      locale to file
    }
  }

  @Test
  fun `every key in the default resource set is in every shipped locale`() {
    val res = resDir()
    val baseline = keysOf(File(res, "values/strings.xml"))
    assertTrue(
      "values/strings.xml has no keys, so this test would pass without checking anything",
      baseline.isNotEmpty()
    )

    val missing = linkedMapOf<String, List<String>>()
    for ((locale, file) in localeFiles(res)) {
      val absent = (baseline - keysOf(file)).sorted()
      if (absent.isNotEmpty()) missing[locale] = absent
    }

    assertTrue(
      "these keys are in values/strings.xml but not in every shipped locale, so those phones fall " +
        "back to Arabic: $missing",
      missing.isEmpty()
    )
  }

  @Test
  fun `no locale carries a key the default resource set does not`() {
    val res = resDir()
    val baseline = keysOf(File(res, "values/strings.xml"))

    val extra = linkedMapOf<String, List<String>>()
    for ((locale, file) in localeFiles(res)) {
      val beyond = (keysOf(file) - baseline).sorted()
      if (beyond.isNotEmpty()) extra[locale] = beyond
    }

    assertTrue(
      "these keys exist in a locale but not in values/strings.xml, so no device ever shows them " +
        "and the translation is dead: $extra",
      extra.isEmpty()
    )
  }
}
